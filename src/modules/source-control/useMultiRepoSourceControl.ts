import { errorMessage } from "@/lib/errorMessage";
import {
  type GitRepoHead,
  type GitStatusSnapshot,
  native as nativeCommands,
} from "@/lib/native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  currentWorkspaceScopeKey,
  LOCAL_WORKSPACE,
  workspaceScopeKey,
} from "@/modules/workspace";
import { pathIdentity } from "@/lib/pathIdentity";
import { assertGitIdle, useGitStage } from "./backgroundGit";
import { cancellable } from "./cancellable";
import { useRepoList } from "./useRepoList";
import {
  repoDisplayName,
  type RepoStatusEntry,
  useRepoStatuses,
} from "./useRepoStatuses";
import {
  canFastForward,
  type SourceControlRemoteAction,
  type SourceControlSummary,
  useSourceControl,
} from "./useSourceControl";

/** Per-repo phase while a Sync is walking the workspace. */
type RepoSyncPhase =
  | { kind: "pending" }
  | { kind: "fetching" }
  | { kind: "pulling"; commits: number }
  | { kind: "pulled"; commits: number }
  | { kind: "up-to-date" }
  | { kind: "no-upstream" }
  | { kind: "diverged" }
  | { kind: "cancelled" }
  | { kind: "failed"; error: string };

export type RepoSyncItem = {
  repoRoot: string;
  name: string;
  phase: RepoSyncPhase;
};

export type SyncProgress = {
  running: boolean;
  items: RepoSyncItem[];
};

type PullStrategy = "merge" | "rebase" | "ff-only" | "squash" | "no-commit";

export type CloneOptions = {
  shallow?: boolean;
  recurseSubmodules?: boolean;
};

type MultiRepoSourceControl = {
  /** All discovered repos in the workspace. */
  repos: GitRepoHead[];
  /** Currently selected repo root (name). */
  activeRepo: string | null;
  /** Switch to a different repo by its root path. */
  setActiveRepo: (root: string) => void;
  /** The source-control summary for the active repo (single-repo compatible). */
  summary: SourceControlSummary;
  /** Sum of changed files across all repos (aggregate badge number). */
  aggregatedChanges: number;
  /** Every repo with changes, ready for grouped listing and decorations. */
  repoStatusEntries: RepoStatusEntry[];
  /** Optimistically update one repo's snapshot. */
  applyRepoStatus: (
    repoRoot: string,
    updater: (status: GitStatusSnapshot) => GitStatusSnapshot,
  ) => void;
  /** Re-read a single repo's snapshot. */
  refreshRepoStatus: (repoRoot: string) => Promise<void>;
  /** Re-read every non-active repo's snapshot. */
  refreshAllRepoStatuses: () => Promise<void>;
  /** Live per-repo state of the running (or last) sync; null before the first. */
  syncProgress: SyncProgress | null;
  /** Dismiss the progress list. */
  clearSyncProgress: () => void;
  /** Register a new remote. */
  addRemote: (repoRoot: string, name: string, url: string) => Promise<void>;
  /** Remove a remote. */
  removeRemote: (repoRoot: string, name: string) => Promise<void>;
  /** Point a remote at a different URL. */
  setRemoteUrl: (repoRoot: string, name: string, url: string) => Promise<void>;
  /** Clone a repository into a directory. */
  cloneRepository: (
    url: string,
    targetDir: string,
    options?: CloneOptions,
  ) => Promise<void>;
  /** Manually trigger a repo scan. */
  scanRepos: () => Promise<void>;
  /** Whether a scan or batch operation is in progress. */
  isLoading: boolean;
};

/**
 * Orchestrates multi-repo git state for the Source Control panel.
 *
 * Builds on `useRepoList` (discovery) and `useSourceControl` (per-repo
 * operations). When repos.length <= 1 degrades to single-repo behavior.
 */
export function useMultiRepoSourceControl(
  contextPath: string | null,
  scanRoot: string | null,
): MultiRepoSourceControl {
  const workspaceKey = workspaceScopeKey(LOCAL_WORKSPACE);
  const contextKey = `${workspaceKey}\0${scanRoot ?? ""}`;
  const contextRef = useRef({ key: contextKey });
  if (contextRef.current.key !== contextKey)
    contextRef.current = { key: contextKey };
  const context = contextRef.current;
  const mountedRef = useRef(false);
  const batchBusyRef = useRef(false);
  const summaryBusyRef = useRef<SourceControlSummary["busyAction"]>(null);
  const [batchBusy, setBatchBusy] = useState<SourceControlRemoteAction | null>(
    null,
  );
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const ensureCurrent = useCallback(() => {
    if (
      !mountedRef.current ||
      contextRef.current !== context ||
      currentWorkspaceScopeKey() !== workspaceKey
    )
      throw new Error("Workspace changed; remaining Git operations cancelled");
  }, [context, workspaceKey]);
  const native = useMemo(
    () =>
      new Proxy(nativeCommands, {
        get(target, property: keyof typeof nativeCommands) {
          const command = target[property];
          return async (...args: unknown[]) => {
            ensureCurrent();
            const result = await (
              command as (...args: unknown[]) => Promise<unknown>
            )(...args);
            ensureCurrent();
            return result;
          };
        },
      }),
    [ensureCurrent],
  );
  const runBatch = useCallback(
    async <T>(
      action: SourceControlRemoteAction,
      operation: () => Promise<T>,
    ): Promise<T> => {
      ensureCurrent();
      if (batchBusyRef.current || summaryBusyRef.current)
        throw new Error("另一个 Git 批量操作正在进行");
      batchBusyRef.current = true;
      setBatchBusy(action);
      try {
        const result = await operation();
        ensureCurrent();
        return result;
      } finally {
        batchBusyRef.current = false;
        if (mountedRef.current) setBatchBusy(null);
      }
    },
    [ensureCurrent],
  );
  const {
    repos: scannedRepos,
    activeRepo,
    setActiveRepo,
    scan,
    isLoading: scanLoading,
  } = useRepoList(scanRoot);

  // Derive the context-appropriate repo root for the single-repo summary.
  // When multi-repo: first entry whose root contains contextPath, else
  // the user-selected active repo, else the first entry.
  const effectiveRepoRoot = useMemo(() => {
    if (!scannedRepos.length) return null;
    // Membership check matters on a workspace switch: activeRepo still holds
    // the previous project's selection until the scan lands, and trusting it
    // pointed the whole panel at a repo the new workspace does not contain.
    if (activeRepo && scannedRepos.some((r) => r.repoRoot === activeRepo)) {
      return activeRepo;
    }
    // Find the repo that contains the current context path.
    if (contextPath) {
      const normalized = pathIdentity(contextPath);
      const match = scannedRepos
        .filter((r) => {
          const root = pathIdentity(r.repoRoot);
          return normalized === root || normalized.startsWith(`${root}/`);
        })
        .sort((a, b) => b.repoRoot.length - a.repoRoot.length)[0];
      if (match) return match.repoRoot;
    }
    // Nothing contains the context, which is the normal shape of a workspace
    // that holds several repos without being one itself (tpaas-v4/*). Falling
    // through to "no repo" left panelState !== "ready", and the panel renders
    // its whole change area behind that — so every repo's changes disappeared.
    // Anchor on the first repo instead: the list shows them all regardless, and
    // branch/push get a target.
    return scannedRepos[0].repoRoot;
  }, [scannedRepos, activeRepo, contextPath]);

  // When repos exist but none match the context, show "no repo" state.
  const inMultiRepoMode = scannedRepos.length > 0;
  const effectiveEnabled = !inMultiRepoMode || effectiveRepoRoot !== null;

  // Single-repo summary driven by the effective repo root.
  const summary = useSourceControl(
    contextPath,
    effectiveEnabled,
    effectiveRepoRoot,
  );
  summaryBusyRef.current = summary.busyAction;

  // A project inside a larger repo scans to nothing; its context repo stands in
  // so push, sync and branch actions still have a target.
  const contextRepo = scannedRepos.length === 0 ? summary.repo : null;
  const repos = useMemo<GitRepoHead[]>(
    () =>
      contextRepo
        ? [
            {
              repoRoot: contextRepo.repoRoot,
              branch: contextRepo.branch,
              isDetached: contextRepo.isDetached,
            },
          ]
        : scannedRepos,
    [contextRepo, scannedRepos],
  );
  const activeRepoRoot = effectiveRepoRoot ?? contextRepo?.repoRoot ?? null;

  // Every repo's snapshot. The active repo's one comes from `summary`; the
  // rest are fetched here so the aggregate badge, the grouped change list and
  // the explorer decorations all read the same numbers.
  const {
    heads: currentRepoHeads,
    entries: repoStatusEntries,
    applyStatus: applyRepoStatus,
    refreshRepo: refreshRepoStatus,
    refreshAll: refreshAllRepoStatuses,
  } = useRepoStatuses(repos, repos.length > 0, activeRepoRoot, summary.status);

  const aggregatedChanges = useMemo(
    () =>
      repoStatusEntries.reduce(
        (sum, entry) => sum + entry.status.changedFiles.length,
        0,
      ),
    [repoStatusEntries],
  );

  // Sync = fetch, then fast-forward pull where the fetch revealed new commits.
  // Repos are walked one at a time on purpose: running them together would put
  // several credential prompts and remote connections in flight at once, and a
  // failure part-way would leave no way to tell how far it got.
  const [syncProgress, setProgress] = useState<SyncProgress | null>(null);
  const progressContextRef = useRef(context);
  const setSyncProgress = useCallback(
    (value: React.SetStateAction<SyncProgress | null>) => {
      if (
        !mountedRef.current ||
        contextRef.current !== context ||
        currentWorkspaceScopeKey() !== workspaceKey
      )
        return;
      progressContextRef.current = context;
      setProgress(value);
    },
    [context, workspaceKey],
  );
  const autoClearRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A different repository scope must cancel the previous progress timer.
  useEffect(
    () => () => {
      if (autoClearRef.current) clearTimeout(autoClearRef.current);
      autoClearRef.current = null;
    },
    [contextKey],
  );

  const clearSyncProgress = useCallback(() => {
    if (autoClearRef.current) clearTimeout(autoClearRef.current);
    autoClearRef.current = null;
    setSyncProgress(null);
  }, [setSyncProgress]);

  const startProgress = useCallback(
    (targets: { repoRoot: string; name: string }[]) => {
      clearSyncProgress();
      setSyncProgress({
        running: true,
        items: targets.map(({ repoRoot, name }) => ({
          repoRoot,
          name,
          phase: { kind: "pending" },
        })),
      });
    },
    [clearSyncProgress, setSyncProgress],
  );

  const setPhase = useCallback(
    (repoRoot: string, phase: RepoSyncPhase) =>
      setSyncProgress(
        (current) =>
          current && {
            ...current,
            items: current.items.map((item) =>
              item.repoRoot === repoRoot ? { ...item, phase } : item,
            ),
          },
      ),
    [setSyncProgress],
  );

  const refreshEverything = useCallback(async () => {
    await Promise.all([
      summary.refresh({ remote: "never" }),
      refreshAllRepoStatuses(),
    ]);
    ensureCurrent();
  }, [summary, ensureCurrent, refreshAllRepoStatuses]);

  const finishProgress = useCallback(async () => {
    setSyncProgress((current) => current && { ...current, running: false });
    await refreshEverything();
  }, [setSyncProgress, refreshEverything]);

  const runPullWalk = useCallback(
    async (
      strategy: PullStrategy,
      signal?: AbortSignal,
    ): Promise<{ failed: number }> => {
      const targets = repos.map((r) => ({
        repoRoot: r.repoRoot,
        name: repoDisplayName(r.repoRoot),
      }));
      if (!targets.length) return { failed: 0 };
      startProgress(targets);

      let pulled = 0;
      let failed = 0;
      // One repo at a time: concurrent runs would put several credential
      // prompts and remote connections in flight, and the progress list would
      // stop meaning "this is what it is doing right now".
      for (const target of targets) {
        ensureCurrent();
        if (signal?.aborted) {
          setPhase(target.repoRoot, { kind: "cancelled" });
          continue;
        }
        setPhase(target.repoRoot, { kind: "fetching" });
        try {
          await cancellable(signal, target.repoRoot, "fetch", () =>
            native.gitFetch(target.repoRoot),
          );
          const status = await native.gitStatus(target.repoRoot);
          if (!status.upstream) {
            setPhase(target.repoRoot, { kind: "no-upstream" });
          } else if (strategy === "ff-only") {
            // Preserves the original sync behavior: fast-forward only, diverged
            // branches stay out.
            if (canFastForward(status)) {
              const commits = status.behind;
              setPhase(target.repoRoot, { kind: "pulling", commits });
              await cancellable(signal, target.repoRoot, "fetch", () =>
                native.gitPullAdvanced(target.repoRoot, strategy),
              );
              setPhase(target.repoRoot, { kind: "pulled", commits });
              pulled++;
            } else if (status.ahead > 0 && status.behind > 0) {
              failed++;
              setPhase(target.repoRoot, { kind: "diverged" });
            } else {
              setPhase(target.repoRoot, { kind: "up-to-date" });
            }
          } else if (status.behind > 0) {
            // merge/rebase/squash/no-commit can resolve a diverged branch, so
            // they pull whenever the remote actually moved.
            const commits = status.behind;
            setPhase(target.repoRoot, { kind: "pulling", commits });
            await cancellable(signal, target.repoRoot, "fetch", () =>
              native.gitPullAdvanced(target.repoRoot, strategy),
            );
            setPhase(target.repoRoot, { kind: "pulled", commits });
            pulled++;
          } else {
            setPhase(target.repoRoot, { kind: "up-to-date" });
          }
        } catch (error) {
          if (signal?.aborted) {
            setPhase(target.repoRoot, { kind: "cancelled" });
            continue;
          }
          failed++;
          setPhase(target.repoRoot, {
            kind: "failed",
            error: String(error),
          });
        }
      }

      await finishProgress();
      // A clean run needs no follow-up; anything worth reading stays until the
      // user dismisses it.
      if (failed === 0 && pulled === 0) {
        autoClearRef.current = setTimeout(() => {
          autoClearRef.current = null;
          setSyncProgress(null);
        }, 2500);
      }
      return { failed };
    },
    [
      repos,
      native,
      ensureCurrent,
      startProgress,
      setPhase,
      finishProgress,
      setSyncProgress,
    ],
  );

  // Sync = fetch, then fast-forward pull where the fetch revealed new commits.
  // The "ff-only" strategy makes this identical to the original sync behavior.
  const syncAll = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      const { failed } = await runPullWalk("ff-only", signal);
      if (failed)
        throw new Error(`Sync failed or diverged in ${failed} repositories`);
    },
    [runPullWalk],
  );

  const addRemote = useCallback(
    async (repoRoot: string, name: string, url: string): Promise<void> => {
      await native.gitRemoteAdd(repoRoot, name, url);
    },
    [native],
  );

  const removeRemote = useCallback(
    async (repoRoot: string, name: string): Promise<void> => {
      await native.gitRemoteRemove(repoRoot, name);
    },
    [native],
  );

  const setRemoteUrl = useCallback(
    async (repoRoot: string, name: string, url: string): Promise<void> => {
      await native.gitRemoteSetUrl(repoRoot, name, url);
    },
    [native],
  );

  const cloneRepository = useCallback(
    async (
      url: string,
      targetDir: string,
      options?: CloneOptions,
    ): Promise<void> => {
      await native.gitClone(url, targetDir, options);
    },
    [native],
  );

  // The panel drives everything through the summary, so route sync here when
  // there is more than one repo instead of threading a second handler down.
  // Batch walks cannot set the underlying summary's busyAction, so their own
  // flag is merged in below; without it, commit/stage could run concurrently
  // with a fetch or push walk.
  const sync = useCallback<SourceControlSummary["sync"]>(
    async (signal) => {
      try {
        assertGitIdle(repos.map((repo) => repo.repoRoot));
        if (batchBusyRef.current)
          throw new Error("另一个 Git 批量操作正在进行");
        if (repos.length <= 1) return await summary.sync(signal);
        await runBatch("fetch", () => syncAll(signal));
        return { ok: true, action: "fetch" };
      } catch (error) {
        return { ok: false, action: "fetch", error: errorMessage(error) };
      }
    },
    [repos, summary, syncAll, runBatch],
  );

  // Staging into a commit whose hooks are still running would change what it
  // records, so a background commit holds the same busy flag as the panel.
  const committing = useGitStage(
    "committing",
    repos.map((repo) => repo.repoRoot),
  );
  const wrappedSummary = useMemo<SourceControlSummary>(
    () => ({
      ...summary,
      busyAction:
        batchBusy ?? summary.busyAction ?? (committing ? "commit" : null),
      sync,
    }),
    [summary, sync, batchBusy, committing],
  );

  return {
    repos: currentRepoHeads,
    activeRepo: activeRepoRoot,
    setActiveRepo,
    summary: wrappedSummary,
    aggregatedChanges,
    repoStatusEntries,
    applyRepoStatus,
    refreshRepoStatus,
    refreshAllRepoStatuses,
    syncProgress: progressContextRef.current === context ? syncProgress : null,
    clearSyncProgress,
    addRemote: (repoRoot, name, url) =>
      runBatch("push", () => addRemote(repoRoot, name, url)),
    removeRemote: (repoRoot, name) =>
      runBatch("push", () => removeRemote(repoRoot, name)),
    setRemoteUrl: (repoRoot, name, url) =>
      runBatch("push", () => setRemoteUrl(repoRoot, name, url)),
    cloneRepository: (url, targetDir, options) =>
      runBatch("fetch", () => cloneRepository(url, targetDir, options)),
    scanRepos: scan,
    isLoading: scanLoading || summary.isLoading || batchBusy !== null,
  };
}
