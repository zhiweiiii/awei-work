import { native } from "@/lib/native";
import { useAppEvent } from "@/modules/events";
import type { SidebarViewId } from "@/modules/sidebar";
import type { Tab } from "@/modules/tabs";
import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  activeRepositoryContextPath,
  gitGraphRepositoryPath,
  type SourceControlRepositoryTarget,
  sourceControlRepositoryPath,
} from "./repositoryTarget";
import { useMultiRepoSourceControl } from "./useMultiRepoSourceControl";

type Params = {
  activeTab: Tab | undefined;
  tabs: Tab[];
  activeTerminalLeafCwd: string | null;
  explorerRoot: string | null;
  launchCwd: string | null;
  launchCwdResolved: boolean;
  home: string | null;
  sidebarView: SidebarViewId;
  repositoryTarget: SourceControlRepositoryTarget;
  cycleSidebarView: (view: SidebarViewId) => void;
  openCommitHistoryTab: (args: {
    repoRoot: string;
    branch: string | null;
  }) => void;
};

/**
 * Resolves the source-control context path off the active tab and feeds the
 * source-control summary. When git is not active the badge tracks a stable
 * per-session path so tab switches / cd don't re-fire git IPC.
 */
export function useSourceControlContext({
  activeTab,
  tabs,
  activeTerminalLeafCwd,
  explorerRoot,
  launchCwd,
  launchCwdResolved,
  home,
  sidebarView,
  repositoryTarget,
  cycleSidebarView,
  openCommitHistoryTab,
}: Params) {
  const workspaceFallbackPath = launchCwdResolved
    ? (launchCwd ?? home ?? null)
    : null;
  const sourceControlContextPath = activeRepositoryContextPath({
    activeTab,
    activeTerminalLeafCwd,
    explorerRoot,
    workspaceFallbackPath,
  });
  const hasOpenGitTab = useMemo(
    () =>
      tabs.some(
        (t) =>
          t.kind === "git-diff" ||
          t.kind === "git-history" ||
          t.kind === "git-commit-file",
      ),
    [tabs],
  );
  // Ambient path tracks the explorer root so the rail badge and explorer git
  // decorations reflect the repo you are actually looking at. cd-within-repo
  // churn is absorbed by the status TTL + reusable-root path in useSourceControl.
  const badgeContextPath = explorerRoot ?? workspaceFallbackPath;
  const sourceControlPath = sourceControlRepositoryPath({
    contextPath: sourceControlContextPath,
    badgeContextPath,
    sidebarView,
    hasOpenGitTab,
    target: repositoryTarget,
  });
  const graphContextPath = gitGraphRepositoryPath({
    contextPath: sourceControlContextPath,
    sidebarView,
    target: repositoryTarget,
  });
  // Multi-repo layer: scans the explorer root for nested git repos.
  const scanRoot = explorerRoot ?? workspaceFallbackPath;
  const multiRepo = useMultiRepoSourceControl(sourceControlPath, scanRoot);

  const toggleSourceControl = useCallback(() => {
    cycleSidebarView("source-control");
  }, [cycleSidebarView]);

  const effectiveSourceControl = multiRepo.summary;

  // `git:changed` comes from a recursive watch over every listed repo, so edits
  // in collapsed folders and git commands in a terminal arrive too. A leading
  // timer that later events do not reset keeps the list moving while an agent
  // writes continuously; the gap scales with how long git takes on this repo.
  const effectiveRef = useRef(effectiveSourceControl);
  effectiveRef.current = effectiveSourceControl;
  const refreshRepoRef = useRef(multiRepo.refreshRepoStatus);
  refreshRepoRef.current = multiRepo.refreshRepoStatus;
  const pendingRef = useRef(new Set<string>());
  const timerRef = useRef(0);
  const runningRef = useRef(false);
  const readyAtRef = useRef(0);
  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const scheduleRefresh = useCallback((roots: string[]) => {
    for (const root of roots) pendingRef.current.add(root);
    if (timerRef.current || runningRef.current) return;
    const run = async () => {
      timerRef.current = 0;
      runningRef.current = true;
      const pending = [...pendingRef.current];
      pendingRef.current.clear();
      const activeRoot = effectiveRef.current.repo?.repoRoot ?? "";
      const startedAt = Date.now();
      await Promise.allSettled(
        pending.map((root) =>
          root === activeRoot
            ? effectiveRef.current.refresh({ remote: "never", force: true })
            : refreshRepoRef.current(root),
        ),
      );
      const took = Date.now() - startedAt;
      readyAtRef.current = Date.now() + Math.min(5000, took * 3);
      runningRef.current = false;
      if (pendingRef.current.size > 0) scheduleRefresh([]);
    };
    timerRef.current = window.setTimeout(
      () => void run(),
      Math.max(30, readyAtRef.current - Date.now()),
    );
  }, []);

  useAppEvent("git:changed", scheduleRefresh);

  const watchKey = multiRepo.repos.map((repo) => repo.repoRoot).join("\u0000");
  useEffect(() => {
    void native
      .gitWatch(watchKey ? watchKey.split("\u0000") : [])
      .catch((error) => console.warn("[awei-work] Git watch failed:", error));
  }, [watchKey]);

  useAppEvent("context:changed", () => {
    // A command-line (project) switch: the panel must not keep showing the
    // previous repo. The cross-repo path in useSourceControl refreshes on its
    // own when the context really moved; treat the event as a nudge so a
    // switch that produced no context-path change (e.g. same repo, new shell)
    // still re-reads the working tree.
    const root = effectiveRef.current.repo?.repoRoot;
    if (root) scheduleRefresh([root]);
  });

  const openGitGraphFromContext = useCallback(async () => {
    const known = effectiveSourceControl.hasRepo
      ? effectiveSourceControl.repo
      : null;
    const fixedTargetIsLoaded =
      sidebarView !== "source-control" ||
      repositoryTarget.mode !== "fixed" ||
      known?.repoRoot === repositoryTarget.repoRoot;
    if (known && fixedTargetIsLoaded) {
      openCommitHistoryTab({
        repoRoot: known.repoRoot,
        branch: effectiveSourceControl.status?.branch ?? null,
      });
      return;
    }
    if (!graphContextPath) return;
    try {
      const repo = await native.gitResolveRepo(graphContextPath);
      if (!repo) return;
      openCommitHistoryTab({ repoRoot: repo.repoRoot, branch: repo.branch });
    } catch {
      /* noop */
    }
  }, [
    openCommitHistoryTab,
    effectiveSourceControl.hasRepo,
    effectiveSourceControl.repo,
    effectiveSourceControl.status?.branch,
    graphContextPath,
    repositoryTarget,
    sidebarView,
  ]);

  return {
    sourceControl: effectiveSourceControl,
    multiRepo,
    toggleSourceControl,
    openGitGraphFromContext,
  };
}
