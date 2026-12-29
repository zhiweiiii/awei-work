import { type GitRepoHead, type GitStatusSnapshot, native } from "@/lib/native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LOCAL_WORKSPACE, workspaceScopeKey } from "@/modules/workspace";
import {
  recallStatus,
  rememberStatus,
  repoFromStatus,
  settleStatus,
} from "./statusCache";

export type RepoStatusEntry = {
  repoRoot: string;
  name: string;
  status: GitStatusSnapshot;
};
export function repoDisplayName(repoRoot: string): string {
  const parts = repoRoot.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : repoRoot;
}
// The recursive watch reports each repo; this sweep only covers missed events.
const SECONDARY_REFRESH_THROTTLE_MS = 15_000;
const SWEEP_CONCURRENCY = 4;
type Snapshot = { scope: string; values: Record<string, GitStatusSnapshot> };

async function readStatus(
  root: string,
): Promise<GitStatusSnapshot | undefined> {
  try {
    const status = await native.gitStatus(root);
    rememberStatus(root, { repo: repoFromStatus(status), status });
    return status;
  } catch {
    rememberStatus(root, null);
    return undefined;
  }
}

export function useRepoStatuses(
  repos: GitRepoHead[],
  enabled: boolean,
  activeRepoRoot: string | null,
  activeStatus: GitStatusSnapshot | null,
): {
  heads: GitRepoHead[];
  entries: RepoStatusEntry[];
  applyStatus: (
    repoRoot: string,
    updater: (status: GitStatusSnapshot) => GitStatusSnapshot,
  ) => void;
  refreshRepo: (repoRoot: string) => Promise<void>;
  refreshAll: () => Promise<void>;
} {
  const env = LOCAL_WORKSPACE;
  const scope = workspaceScopeKey(env);
  const roots = useMemo(
    () => repos.map((r) => r.repoRoot).filter((r) => r !== activeRepoRoot),
    [repos, activeRepoRoot],
  );
  const rootKey = roots.join("\u0000");
  const key = `${scope}\u0000${enabled}\u0000${rootKey}`;
  const requestsRef = useRef(new Map<string, number>());
  const contextRef = useRef({ key, roots, enabled, scope });
  if (contextRef.current.key !== key) {
    requestsRef.current.clear();
    contextRef.current = { key, roots, enabled, scope };
  }
  const [others, setOthers] = useState<Snapshot>({ scope, values: {} });
  const mountedRef = useRef(true);
  const batchRef = useRef(0);
  const lastAutoRef = useRef({ key: "", at: 0 });
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      batchRef.current++;
      contextRef.current = { ...contextRef.current };
      requestsRef.current.clear();
      lastAutoRef.current = { key: "", at: 0 };
    };
  }, []);
  const nextRequest = useCallback((root: string) => {
    const request = (requestsRef.current.get(root) ?? 0) + 1;
    requestsRef.current.set(root, request);
    return request;
  }, []);
  const refreshRepo = useCallback(
    async (repoRoot: string) => {
      const context = contextRef.current;
      if (
        !mountedRef.current ||
        !context.enabled ||
        !context.roots.includes(repoRoot)
      )
        return;
      const request = nextRequest(repoRoot);
      const status = await readStatus(repoRoot);
      if (
        !mountedRef.current ||
        contextRef.current !== context ||
        requestsRef.current.get(repoRoot) !== request
      )
        return;
      setOthers((current) => {
        const known = current.scope === context.scope ? current.values : {};
        const settled = settleStatus(known[repoRoot], status);
        if (current.scope === context.scope && known[repoRoot] === settled)
          return current;
        const values = { ...known };
        if (settled) values[repoRoot] = settled;
        else delete values[repoRoot];
        return { scope: context.scope, values };
      });
    },
    [nextRequest],
  );
  const refreshAll = useCallback(async () => {
    const context = contextRef.current;
    if (!mountedRef.current || !context.enabled) return;
    const batch = ++batchRef.current;
    const collected = new Map<
      string,
      { request: number; status?: GitStatusSnapshot }
    >();
    const queue = [...context.roots];
    const worker = async () => {
      for (let root = queue.shift(); root; root = queue.shift()) {
        if (
          !mountedRef.current ||
          contextRef.current !== context ||
          batchRef.current !== batch
        )
          return;
        const request = nextRequest(root);
        collected.set(root, { request, status: await readStatus(root) });
      }
    };
    await Promise.all(Array.from({ length: SWEEP_CONCURRENCY }, worker));
    if (
      !mountedRef.current ||
      contextRef.current !== context ||
      batchRef.current !== batch
    )
      return;
    setOthers((current) => {
      const known = current.scope === context.scope ? current.values : {};
      const values: Record<string, GitStatusSnapshot> = {};
      for (const root of context.roots) {
        const result = collected.get(root);
        const status =
          result && requestsRef.current.get(root) === result.request
            ? settleStatus(known[root], result.status)
            : known[root];
        if (status) values[root] = status;
      }
      if (
        current.scope === context.scope &&
        Object.keys(known).length === Object.keys(values).length &&
        Object.keys(values).every((root) => values[root] === known[root])
      )
        return current;
      return { scope: context.scope, values };
    });
  }, [nextRequest]);
  useEffect(() => {
    if (!enabled || rootKey === "") {
      batchRef.current++;
      setOthers({ scope, values: {} });
      return;
    }
    const now = Date.now();
    const previous = lastAutoRef.current;
    if (
      previous.key === key &&
      now - previous.at < SECONDARY_REFRESH_THROTTLE_MS
    )
      return;
    lastAutoRef.current = { key, at: now };
    if (previous.key !== key)
      setOthers((current) => {
        const values: Record<string, GitStatusSnapshot> = {};
        for (const root of rootKey.split("\u0000")) {
          const status =
            (current.scope === scope ? current.values[root] : undefined) ??
            recallStatus(root)?.status;
          if (status) values[root] = status;
        }
        return { scope, values };
      });
    void refreshAll();
  }, [enabled, rootKey, scope, key, refreshAll]);
  useEffect(() => {
    if (!enabled || rootKey === "") return;
    const sweep = () => {
      const now = Date.now();
      if (now - lastAutoRef.current.at < SECONDARY_REFRESH_THROTTLE_MS) return;
      lastAutoRef.current = { key, at: now };
      void refreshAll();
    };
    window.addEventListener("focus", sweep);
    return () => window.removeEventListener("focus", sweep);
  }, [enabled, rootKey, key, refreshAll]);
  const applyStatus = useCallback(
    (
      repoRoot: string,
      updater: (status: GitStatusSnapshot) => GitStatusSnapshot,
    ) => {
      const context = contextRef.current;
      if (!context.enabled || !context.roots.includes(repoRoot)) return;
      setOthers((current) => {
        if (current.scope !== context.scope || !current.values[repoRoot])
          return current;
        const existing = current.values[repoRoot];
        const next = updater(existing);
        return next === existing
          ? current
          : {
              scope: context.scope,
              values: { ...current.values, [repoRoot]: next },
            };
      });
    },
    [],
  );
  const { heads, entries } = useMemo(() => {
    const heads: GitRepoHead[] = [];
    const out: RepoStatusEntry[] = [];
    for (const repo of repos) {
      const status = !enabled
        ? null
        : repo.repoRoot === activeRepoRoot
          ? activeStatus
          : others.scope === scope
            ? others.values[repo.repoRoot]
            : null;
      const current = status?.repoRoot === repo.repoRoot ? status : null;
      heads.push(
        current &&
          (current.branch !== repo.branch ||
            current.isDetached !== repo.isDetached)
          ? { ...repo, branch: current.branch, isDetached: current.isDetached }
          : repo,
      );
      if (current?.changedFiles.length)
        out.push({
          repoRoot: repo.repoRoot,
          name: repoDisplayName(repo.repoRoot),
          status: current,
        });
    }
    return { heads, entries: out };
  }, [repos, activeRepoRoot, activeStatus, others, scope, enabled]);
  return { heads, entries, applyStatus, refreshRepo, refreshAll };
}
