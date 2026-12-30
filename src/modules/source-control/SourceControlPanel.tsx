import {
  commitMessageDraftKey,
  useCommitMessageDraftStore,
} from "@/modules/source-control/useCommitMessageDraft";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { errorToast } from "@/lib/errorToast";
import { flashSurface } from "@/lib/flashSurface";
import { gatewayCommitMessageModels } from "@/lib/gitCommitMessageModel";
import { type GitRepoHead, type GitStatusSnapshot, native } from "@/lib/native";
import { pathBasename as basename } from "@/lib/pathIdentity";
import { cn } from "@/lib/utils";
import {
  copyToClipboard,
  revealInFinder,
} from "@/modules/explorer/lib/contextActions";
import { fileIconUrl } from "@/modules/explorer/lib/iconResolver";
import {
  COMPACT_CONTENT,
  COMPACT_ITEM,
} from "@/modules/explorer/lib/menuItemClass";
import { joinPath } from "@/lib/pathIdentity";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { LOCAL_WORKSPACE, workspaceScopeKey } from "@/modules/workspace";
import {
  CheckmarkCircle01Icon,
  ChevronDownIcon,
  Clock01Icon,
  MoreHorizontalIcon,
  SentIcon,
  Undo02Icon,
  ChevronRightIcon,
  Folder01Icon,
  FolderGitTwoIcon,
  Refresh01Icon,
  SparklesIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  type KeyboardEvent,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { runTask } from "@/modules/tasks";
import {
  type GitTarget,
  publishInBackground,
  pushInBackground,
  useGitStage,
} from "./backgroundGit";
import { gitDialogLayout } from "./gitDialogLayout";
import {
  repositoryTargetIsPending,
  type SourceControlRepositoryTarget,
} from "./repositoryTarget";
import type { RepoSyncItem, SyncProgress } from "./useMultiRepoSourceControl";
import { type RemoteStep, RemoteStatusRow } from "./RemoteStatusRow";
import { type RepoStatusEntry, repoDisplayName } from "./useRepoStatuses";
import type { SourceControlSummary } from "./useSourceControl";
import { changeTreeRows, type ChangeTreeRow } from "./lib/changeTree";
import {
  type CheckState,
  type SourceControlFileEntry,
  useSourceControlPanel,
} from "./useSourceControlPanel";

type Props = {
  open: boolean;
  sourceControl: SourceControlSummary;
  onOpenDiff: (input: {
    path: string;
    repoRoot: string;
    mode: "+" | "-";
    originalPath: string | null;
    title?: string;
  }) => void;
  onOpenFile?: (absolutePath: string) => void;
  onAttachToAgent?: (absolutePath: string) => void;
  onOpenHistory?: (repoRoot: string, branch: string | null) => void;
  repositoryTarget: SourceControlRepositoryTarget;
  onFollowRepositoryContext: () => void;
  /** Optional extra content rendered in the panel header (e.g. multi-repo selector). */
  headerExtra?: ReactNode;
  /** Repos discovered in the workspace; >1 groups Changes and batches Sync. */
  repos?: GitRepoHead[];
  /** Per-repo snapshots owned by the multi-repo layer (grouped list + badges). */
  repoStatusEntries?: RepoStatusEntry[];
  applyRepoStatus?: (
    repoRoot: string,
    updater: (status: GitStatusSnapshot) => GitStatusSnapshot,
  ) => void;
  refreshRepoStatus?: (repoRoot: string) => Promise<void>;
  refreshAllRepoStatuses?: () => Promise<void>;
  /** Live per-repo Sync state; rendered above the change list while present. */
  syncProgress?: SyncProgress | null;
  onDismissSyncProgress?: () => void;
  /** Open the remote manager for the active repo. */
  onManageRemotes?: () => void;
  /** Open the clone dialog (used from the no-repo state). */
  onCloneRepository?: () => void;
};

let nextRequestId = 1;

function syncPhaseText(phase: RepoSyncItem["phase"]): {
  text: string;
  tone: "muted" | "active" | "good" | "warn" | "bad";
} {
  switch (phase.kind) {
    case "pending":
      return { text: "等待中", tone: "muted" };
    case "fetching":
      return { text: "正在获取", tone: "active" };
    case "pulling":
      return {
        text: `正在拉取 ${phase.commits} 个提交`,
        tone: "active",
      };
    case "pulled":
      return {
        text: `已拉取 ${phase.commits} 个提交`,
        tone: "good",
      };
    case "up-to-date":
      return { text: "已是最新", tone: "muted" };
    case "no-upstream":
      return { text: "没有上游分支", tone: "warn" };
    case "diverged":
      return { text: "已分叉，需手动处理", tone: "warn" };
    case "cancelled":
      return { text: "已取消", tone: "muted" };
    case "failed":
      return { text: phase.error, tone: "bad" };
  }
}

const SYNC_TONE_CLASS = {
  muted: "text-muted-foreground/70",
  active: "text-foreground/80",
  good: "text-emerald-500",
  warn: "text-amber-500",
  bad: "text-destructive",
} as const;

function SyncProgressList({
  progress,
  onDismiss,
}: {
  progress: SyncProgress;
  onDismiss?: () => void;
}) {
  const done = progress.items.filter(
    (i) =>
      i.phase.kind !== "pending" &&
      i.phase.kind !== "fetching" &&
      i.phase.kind !== "pulling",
  ).length;
  return (
    <div className="shrink-0 border-b border-border/50 px-3 py-2">
      <div className="mb-1.5 flex items-center gap-2">
        {progress.running ? <Spinner className="size-3" /> : null}
        <span className="text-[11px] font-medium text-foreground/85">
          {progress.running
            ? `正在同步 ${Math.min(done + 1, progress.items.length)}/${progress.items.length}`
            : `已同步 ${progress.items.length} 个仓库`}
        </span>
        {!progress.running && onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            className="ml-auto cursor-pointer rounded px-1 text-[10px] text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
          >
            关闭
          </button>
        ) : null}
      </div>
      <ul className="flex flex-col gap-0.5">
        {progress.items.map((item) => {
          const { text, tone } = syncPhaseText(item.phase);
          return (
            <li
              key={item.repoRoot}
              className="flex items-center gap-2 text-[10.5px]"
            >
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                {item.name}
              </span>
              <span className={cn("shrink-0 truncate", SYNC_TONE_CLASS[tone])}>
                {text}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const SOURCE_CONTROL_TOOLTIP_CLASS =
  "border border-border/70 bg-zinc-950 text-zinc-100 shadow-lg shadow-black/30 dark:border-border/60 dark:bg-zinc-950 dark:text-zinc-100";

const ROW_HEIGHTS = {
  header: 30,
  repo: 26,
  folder: 24,
  entry: 28,
} as const;

type RowDescriptor =
  | {
      kind: "repo-header";
      key: string;
      label: string;
      count: number;
      collapsed: boolean;
    }
  | { kind: "list-header"; key: string; count: number }
  | ChangeTreeRow;

function statusColor(code: string): string {
  switch (code) {
    case "A":
    case "U":
      return "text-emerald-600 dark:text-emerald-500";
    case "D":
    case "!":
      return "text-rose-600 dark:text-rose-500";
    case "R":
      return "text-sky-600 dark:text-sky-500";
    default:
      return "text-amber-600 dark:text-amber-500";
  }
}

const STATUS_NAMES: Record<string, string> = {
  A: "新增",
  U: "未跟踪",
  M: "已修改",
  D: "已删除",
  R: "已重命名",
  "!": "有冲突",
};

function checkboxValue(state: CheckState): boolean | "indeterminate" {
  if (state === "checked") return true;
  if (state === "indeterminate") return "indeterminate";
  return false;
}

export const SourceControlPanel = memo(function SourceControlPanel(
  props: Props,
) {
  const workspace = LOCAL_WORKSPACE;
  const scopeKey = JSON.stringify([
    workspaceScopeKey(workspace),
    props.sourceControl.contextPath,
    props.sourceControl.repo?.repoRoot,
    props.sourceControl.status?.branch,
  ]);
  const { headerExtra, ...scoped } = props;
  const [actionsHost, setActionsHost] = useState<HTMLDivElement | null>(null);
  if (!props.open) return null;
  // The branch menu sits outside the keyed panel: picking a repo in it rebuilds
  // the panel, and the menu has to stay open for the branch pick that follows.
  return (
    <aside className="flex h-full min-w-0 flex-col [contain:layout_style]">
      <header className="flex h-11 shrink-0 items-center gap-0.5 px-2">
        <div className="flex min-w-0 flex-1 items-center">{headerExtra}</div>
        <div ref={setActionsHost} className="flex items-center gap-0.5" />
      </header>
      <ScopedSourceControlPanel
        key={scopeKey}
        {...scoped}
        actionsHost={actionsHost}
      />
    </aside>
  );
});

function ScopedSourceControlPanel({
  open,
  sourceControl,
  onOpenDiff,
  onOpenFile,
  onAttachToAgent,
  onOpenHistory,
  repositoryTarget,
  onFollowRepositoryContext,
  actionsHost,
  repos,
  repoStatusEntries,
  applyRepoStatus,
  refreshRepoStatus,
  refreshAllRepoStatuses,
  syncProgress,
  onDismissSyncProgress,
  onManageRemotes,
  onCloneRepository,
}: Omit<Props, "headerExtra"> & { actionsHost: HTMLElement | null }) {
  const repoList = useMemo(() => repos ?? [], [repos]);
  const repoCount = repoList.length;
  const scm = useSourceControlPanel(open, sourceControl, onOpenDiff, repoList, {
    entries: repoStatusEntries ?? [],
    applyStatus: applyRepoStatus ?? (() => {}),
    refreshRepo: refreshRepoStatus ?? (async () => {}),
    refreshAll: refreshAllRepoStatuses ?? (async () => {}),
  });
  const refreshAnimationRef = useRef<number | null>(null);
  const [refreshAnimating, setRefreshAnimating] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [focusedRowKey, setFocusedRowKey] = useState<string | null>(null);
  // Keys of repo/folder groups collapsed in the changes list.
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(
    () => new Set(),
  );

  const toggleCollapsedGroup = useCallback((key: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  useEffect(() => {
    return () => {
      if (refreshAnimationRef.current) {
        window.clearTimeout(refreshAnimationRef.current);
      }
    };
  }, []);

  const fixedTargetPending = repositoryTargetIsPending({
    target: repositoryTarget,
    loadedContextPath: sourceControl.contextPath,
    loadedRepoRoot: sourceControl.repo?.repoRoot ?? null,
    isLoading: sourceControl.isLoading,
  });
  const panelState = fixedTargetPending ? "loading" : scm.panelState;
  const isRefreshing = panelState === "loading";
  const repoLabel = useMemo(() => {
    if (fixedTargetPending) return "正在加载";
    if (!scm.status) return "版本管理";
    return scm.status.isDetached ? "游离 HEAD" : scm.status.branch;
  }, [fixedTargetPending, scm.status]);

  const commitShortcut = "Ctrl+Enter";
  // stagedEntries covers the active repo only; fileEntries spans every repo, so
  // commit stays enabled when the staged work sits in another group.
  const stagedRepoCount =
    scm.repoGroups.length > 0
      ? scm.repoGroups.filter((g) => g.files.some((f) => f.staged)).length
      : scm.stagedEntries.length > 0
        ? 1
        : 0;
  const canCommit =
    stagedRepoCount > 0 &&
    scm.commitMessage.trim().length > 0 &&
    !fixedTargetPending &&
    !scm.actionBusy;
  const conflictCount = scm.fileEntries.filter(
    (file) => file.statusCode === "!",
  ).length;
  // Aggregate, like changedCount: the staged count under the commit box has to
  // match what Commit will actually include across every repo.
  const stagedCount = scm.fileEntries.filter((f) => f.staged).length;

  const pullBusy = scm.actionBusy === "pull";
  const draftKey = commitMessageDraftKey(
    workspaceScopeKey(LOCAL_WORKSPACE),
    sourceControl.repo?.repoRoot ?? null,
  );
  const draftBusy = useCommitMessageDraftStore(
    (state) => draftKey !== null && state.generations.has(draftKey),
  );
  const generatedFeedback = useCommitMessageDraftStore(
    (state) => draftKey !== null && state.feedback.has(draftKey),
  );
  const draftSurface = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (
      panelState !== "ready" ||
      !draftKey ||
      !generatedFeedback ||
      !draftSurface.current
    )
      return;
    flashSurface(draftSurface.current);
    useCommitMessageDraftStore.getState().acknowledge(draftKey);
  }, [draftKey, generatedFeedback, panelState]);
  const rowIdPrefix = useId();
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const generateCommitMessage = useCallback(async () => {
    if (!draftKey) return;
    const roots =
      scm.repoGroups.length > 0
        ? scm.repoGroups
            .filter((group) => group.files.some((file) => file.staged))
            .map((group) => group.repoRoot)
        : scm.repo
          ? [scm.repo.repoRoot]
          : [];
    if (!roots.length) return;
    const label = basename(sourceControl.repo?.repoRoot ?? roots[0]);
    const { gitCommitMessageModel, claudeGateway } =
      usePreferencesStore.getState();
    const backend =
      gitCommitMessageModel === "codex-fast" ||
      gitCommitMessageModel === "claude-fast" ||
      gitCommitMessageModel === "agy-fast"
        ? gitCommitMessageModel
        : "gateway";
    const gatewayModel =
      backend === "gateway"
        ? gatewayCommitMessageModels(claudeGateway.providers).find(
            (option) => option.value === gitCommitMessageModel,
          )?.gatewayModel
        : undefined;
    if (backend === "gateway" && !gatewayModel) {
      errorToast(
        `${label}：生成提交信息失败`,
        "所选转发模型已移除，请在设置中重新选择。",
      );
      return;
    }
    if (!useCommitMessageDraftStore.getState().begin(draftKey)) return;
    try {
      await runTask(`生成提交信息 ${label}`, async (_report, signal) => {
        const requestId = nextRequestId++;
        const message = await Promise.race([
          native.gitGenerateCommitMessage(
            requestId,
            roots,
            LOCAL_WORKSPACE,
            backend,
            gatewayModel,
          ),
          // A gateway request cannot be recalled, so stop waiting for it.
          new Promise<never>((_, reject) =>
            signal.addEventListener("abort", () => {
              void native.gitCancelCommitMessage(requestId).catch(() => {});
              reject(new Error("已取消"));
            }),
          ),
        ]);
        return useCommitMessageDraftStore.getState().finish(draftKey, message)
          ? "已填入"
          : "已生成，保留你手动修改的内容";
      });
    } catch (error) {
      errorToast(`${label}：生成提交信息失败`, error);
    } finally {
      useCommitMessageDraftStore.getState().finish(draftKey);
    }
  }, [draftKey, scm.repoGroups, scm.repo, sourceControl.repo]);
  const changedCount = scm.fileEntries.length;
  const activeRoot = scm.repo?.repoRoot ?? null;
  const repoTargets = useMemo<GitTarget[]>(
    () =>
      (repoList.length > 1
        ? repoList.map((repo) => repo.repoRoot)
        : activeRoot
          ? [activeRoot]
          : []
      ).map((repoRoot) => ({ repoRoot, name: repoDisplayName(repoRoot) })),
    [repoList, activeRoot],
  );
  const pushing = useGitStage(
    "pushing",
    repoTargets.map((target) => target.repoRoot),
  );
  const activePushing = useGitStage("pushing", activeRoot ? [activeRoot] : []);
  const targetLabel =
    repoTargets.length > 1
      ? `${repoTargets.length} 个仓库`
      : (repoTargets[0]?.name ?? "");
  const hasUpstream = !!scm.status?.upstream;
  const canFetch =
    hasUpstream && !fixedTargetPending && !scm.actionBusy && !pushing;

  const footerFeedback = useMemo(() => {
    if (scm.actionError)
      return { tone: "error", message: scm.actionError } as const;
    if (scm.remoteError)
      return { tone: "error", message: scm.remoteError } as const;
    if (scm.actionMessage)
      return { tone: "success", message: scm.actionMessage } as const;
    return null;
  }, [scm.actionError, scm.actionMessage, scm.remoteError]);

  const messageRef = useRef<HTMLTextAreaElement>(null);
  const submitCommit = (andPush: boolean) => {
    if (canCommit) void (andPush ? scm.commitAndPush() : scm.commit());
    else if (stagedRepoCount > 0 && !scm.actionBusy)
      messageRef.current?.focus();
  };

  const handleCommitShortcut = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submitCommit(false);
    }
  };

  const handleRefresh = useCallback(() => {
    setRefreshAnimating(true);
    if (refreshAnimationRef.current) {
      window.clearTimeout(refreshAnimationRef.current);
    }
    void scm
      .refresh()
      .catch((error) => {
        if (scm.isCurrent()) errorToast("Git 刷新失败", error);
      })
      .finally(() => {
        if (!mountedRef.current || !scm.isCurrent()) return;
        refreshAnimationRef.current = window.setTimeout(() => {
          setRefreshAnimating(false);
          refreshAnimationRef.current = null;
        }, 450);
      });
  }, [scm]);

  const handleFetch = useCallback(() => {
    void runTask(`同步 ${targetLabel}`, async (report, signal) => {
      report("正在获取并拉取");
      const result = await sourceControl.sync(signal);
      if (signal.aborted || !scm.isCurrent()) return null;
      if (result.ok)
        return result.action === "pull" ? "已拉取新提交" : "已完成";
      throw new Error(
        result.blocked === "diverged"
          ? "本地与远程已分叉，请先拉取并合并"
          : (result.error ?? "没有可同步的远程"),
      );
    }).catch(() => {});
  }, [scm, sourceControl, targetLabel]);

  const handlePull = useCallback(async () => {
    await scm.runAction("pull", async (workspace, ensureCurrent) => {
      const targets =
        repoList.length > 1
          ? repoList
          : scm.repo
            ? [{ repoRoot: scm.repo.repoRoot }]
            : [];
      const failures: string[] = [];
      for (const target of targets) {
        ensureCurrent();
        try {
          await native.gitPullFfOnly(target.repoRoot, workspace);
          ensureCurrent();
        } catch (error) {
          ensureCurrent();
          failures.push(`${basename(target.repoRoot)}: ${String(error)}`);
        }
      }
      await scm.refresh();
      ensureCurrent();
      await refreshAllRepoStatuses?.();
      ensureCurrent();
      if (failures.length) throw new Error(failures.join("\n"));
    });
  }, [refreshAllRepoStatuses, repoList, scm]);

  const handleMergeRemote = useCallback(async () => {
    const root = scm.repo?.repoRoot;
    if (!root) return;
    await scm.runAction("pull", async (_workspace, ensureCurrent) => {
      let failure: unknown = null;
      try {
        await native.gitPullAdvanced(root, "merge");
      } catch (error) {
        failure = error;
      }
      ensureCurrent();
      const fresh = await native.gitStatus(root);
      ensureCurrent();
      await scm.refresh();
      ensureCurrent();
      if (fresh.changedFiles.some((file) => file.statusLabel === "Unmerged"))
        throw new Error(
          "合并出现冲突。请处理标有“!”的文件，勾选表示已解决，再提交完成合并。",
        );
      if (failure) throw failure;
      toast.success("已合并远程提交");
    });
  }, [scm]);

  const startPush = useCallback(
    async (start: () => Promise<unknown>) => {
      scm.clearFeedback();
      try {
        await start();
      } catch (error) {
        if (scm.isCurrent()) scm.reportError(error);
      }
    },
    [scm],
  );

  const handlePublish = useCallback(async () => {
    if (!activeRoot) return;
    await startPush(async () => {
      const remotes = await native.gitRemoteList(activeRoot, LOCAL_WORKSPACE);
      const remote =
        remotes.find((item) => item.name === "origin") ??
        (remotes.length === 1 ? remotes[0] : undefined);
      if (!remote) {
        if (remotes.length === 0) onManageRemotes?.();
        throw new Error(
          remotes.length === 0
            ? "还没有远程仓库，请先添加一个。"
            : "有多个远程仓库且没有 origin，请在终端指定推送目标。",
        );
      }
      await publishInBackground(
        { repoRoot: activeRoot, name: repoDisplayName(activeRoot) },
        remote.name,
      );
    });
  }, [activeRoot, onManageRemotes, startPush]);

  const handlePush = useCallback(async () => {
    if (!activeRoot) return;
    await startPush(() =>
      pushInBackground([
        { repoRoot: activeRoot, name: repoDisplayName(activeRoot) },
      ]),
    );
  }, [activeRoot, startPush]);

  const handlePushAll = useCallback(
    () => startPush(() => pushInBackground(repoTargets)),
    [repoTargets, startPush],
  );

  const rows = useMemo<RowDescriptor[]>(() => {
    const result: RowDescriptor[] = [];
    if (changedCount > 0) {
      result.push({
        kind: "list-header",
        key: "list-header",
        count: changedCount,
      });
      const pushByFolder = (
        files: SourceControlFileEntry[],
        repoKey: string,
      ) => {
        for (const row of changeTreeRows(files, repoKey, collapsedGroups))
          result.push(row);
      };

      // Multi-repo: a repo header above each repo's own folder grouping, so a
      // path that exists in several repos is never ambiguous.
      if (scm.repoGroups.length > 0) {
        for (const group of scm.repoGroups) {
          const repoKey = `repo:${group.repoRoot}`;
          const collapsed = collapsedGroups.has(repoKey);
          result.push({
            kind: "repo-header",
            key: repoKey,
            label: group.name,
            count: group.files.length,
            collapsed,
          });
          if (collapsed) continue;
          pushByFolder(group.files, repoKey);
        }
      } else {
        pushByFolder(scm.fileEntries, "repo:default");
      }
    }
    return result;
  }, [changedCount, collapsedGroups, scm.fileEntries, scm.repoGroups]);

  const rowKeyToIndex = useMemo(() => {
    const map = new Map<string, number>();
    rows.forEach((row, index) => {
      map.set(row.key, index);
    });
    return map;
  }, [rows]);

  useEffect(() => {
    if (!focusedRowKey) return;
    if (!rowKeyToIndex.has(focusedRowKey)) {
      setFocusedRowKey(null);
    }
  }, [focusedRowKey, rowKeyToIndex]);

  const focusableIndices = useMemo(() => {
    const out: number[] = [];
    rows.forEach((row, index) => {
      if (row.kind === "entry") out.push(index);
    });
    return out;
  }, [rows]);

  const estimateSize = useCallback(
    (index: number) => {
      const row = rows[index];
      if (!row) return ROW_HEIGHTS.entry;
      switch (row.kind) {
        case "list-header":
          return ROW_HEIGHTS.header;
        case "repo-header":
          return ROW_HEIGHTS.repo;
        case "folder-header":
          return ROW_HEIGHTS.folder;
        case "entry":
          return ROW_HEIGHTS.entry;
      }
    },
    [rows],
  );

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize,
    overscan: 12,
    getItemKey: (index) => rows[index]?.key ?? index,
  });

  const moveFocus = useCallback(
    (direction: 1 | -1) => {
      if (focusableIndices.length === 0) return;
      const currentIndex =
        focusedRowKey === null ? -1 : (rowKeyToIndex.get(focusedRowKey) ?? -1);
      let pos = focusableIndices.indexOf(currentIndex);
      if (pos === -1) pos = direction > 0 ? -1 : focusableIndices.length;
      let nextPos = pos + direction;
      if (nextPos < 0) nextPos = 0;
      if (nextPos > focusableIndices.length - 1)
        nextPos = focusableIndices.length - 1;
      const targetRowIndex = focusableIndices[nextPos];
      const target = rows[targetRowIndex];
      if (!target) return;
      setFocusedRowKey(target.key);
      virtualizer.scrollToIndex(targetRowIndex, { align: "auto" });
    },
    [focusableIndices, focusedRowKey, rowKeyToIndex, rows, virtualizer],
  );

  const focusedEntry = useCallback((): SourceControlFileEntry | null => {
    if (!focusedRowKey) return null;
    const index = rowKeyToIndex.get(focusedRowKey);
    if (index === undefined) return null;
    const row = rows[index];
    return row && row.kind === "entry" ? row.entry : null;
  }, [focusedRowKey, rowKeyToIndex, rows]);

  const handlePanelKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "TEXTAREA" ||
          target.tagName === "INPUT" ||
          target.closest("button"))
      ) {
        return;
      }
      const meta = event.metaKey || event.ctrlKey;
      if (meta && (event.key === "r" || event.key === "R")) {
        event.preventDefault();
        handleRefresh();
        return;
      }
      switch (event.key) {
        case "ArrowDown":
          event.preventDefault();
          moveFocus(1);
          break;
        case "ArrowUp":
          event.preventDefault();
          moveFocus(-1);
          break;
        case "Enter": {
          const entry = focusedEntry();
          if (entry) {
            event.preventDefault();
            void scm.selectFile(entry);
          }
          break;
        }
        case " ":
        case "s":
        case "S": {
          if (meta) break;
          const entry = focusedEntry();
          if (entry) {
            event.preventDefault();
            void scm.toggleStageFile(entry);
          }
          break;
        }
        case "d":
        case "D": {
          if (meta) break;
          const entry = focusedEntry();
          if (entry?.unstaged && entry.statusCode !== "!") {
            event.preventDefault();
            scm.requestDiscardFile(entry);
          }
          break;
        }
      }
    },
    [focusedEntry, handleRefresh, moveFocus, scm],
  );

  if (!open) return null;

  const fetchBusy = sourceControl.busyAction === "fetch";
  const openHistory = () => {
    if (scm.repo)
      onOpenHistory?.(scm.repo.repoRoot, scm.status?.branch ?? null);
  };
  const committing = scm.actionBusy === "commit";
  const commitLabel = committing
    ? "正在提交"
    : stagedCount === 0
      ? conflictCount > 0
        ? "解决冲突后勾选文件"
        : "勾选文件后提交"
      : stagedRepoCount > 1
        ? `提交到 ${stagedRepoCount} 个仓库`
        : `提交 ${stagedCount} 个文件`;
  const remoteStep: Record<Exclude<RemoteStep, null>, () => Promise<void>> = {
    publish: handlePublish,
    merge: handleMergeRemote,
    pull: handlePull,
    push: handlePush,
  };

  return (
    <TooltipProvider delayDuration={800} skipDelayDuration={300}>
      <div className="flex min-h-0 flex-1 flex-col">
        {actionsHost
          ? createPortal(
              <>
                <IconActionButton
                  label={
                    fetchBusy
                      ? "正在同步"
                      : repoCount > 1
                        ? `同步 ${repoCount} 个仓库：获取并拉取`
                        : hasUpstream
                          ? "同步：获取并拉取"
                          : "分支还没有远程，无法同步"
                  }
                  disabled={!canFetch}
                  onClick={handleFetch}
                  side="bottom"
                >
                  <HugeiconsIcon
                    icon={Refresh01Icon}
                    size={14}
                    strokeWidth={1.9}
                    className={cn(
                      (fetchBusy || refreshAnimating || isRefreshing) &&
                        "animate-spin",
                    )}
                  />
                </IconActionButton>
                {onOpenHistory ? (
                  <IconActionButton
                    label="提交历史"
                    disabled={!scm.repo}
                    onClick={openHistory}
                    side="bottom"
                  >
                    <HugeiconsIcon
                      icon={Clock01Icon}
                      size={14}
                      strokeWidth={1.9}
                    />
                  </IconActionButton>
                ) : null}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label="更多 Git 操作"
                      title="更多 Git 操作"
                      className="size-7 cursor-pointer rounded-md text-muted-foreground hover:text-foreground"
                    >
                      <HugeiconsIcon
                        icon={MoreHorizontalIcon}
                        size={15}
                        strokeWidth={2}
                      />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    className={cn(COMPACT_CONTENT, "w-52")}
                  >
                    <DropdownMenuItem
                      className={COMPACT_ITEM}
                      disabled={isRefreshing || !!scm.actionBusy}
                      onSelect={handleRefresh}
                    >
                      刷新状态
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className={COMPACT_ITEM}
                      disabled={!canFetch}
                      onSelect={() => void handlePull()}
                    >
                      {repoCount > 1 ? "拉取全部仓库" : "拉取"}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className={COMPACT_ITEM}
                      disabled={
                        (!scm.canPush && repoCount <= 1) ||
                        fixedTargetPending ||
                        pushing ||
                        !!scm.actionBusy
                      }
                      onSelect={() => void handlePushAll()}
                    >
                      {repoCount > 1 ? "推送全部仓库" : "推送"}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    {repoCount <= 1 ? (
                      <DropdownMenuItem
                        className={COMPACT_ITEM}
                        variant="destructive"
                        disabled={
                          !!scm.actionBusy || scm.unstagedEntries.length === 0
                        }
                        onSelect={scm.requestDiscardAll}
                      >
                        丢弃全部未勾选的修改…
                      </DropdownMenuItem>
                    ) : null}
                    {onManageRemotes ? (
                      <DropdownMenuItem
                        className={COMPACT_ITEM}
                        disabled={fixedTargetPending || !scm.repo}
                        onSelect={onManageRemotes}
                      >
                        管理远程仓库…
                      </DropdownMenuItem>
                    ) : null}
                    {onCloneRepository ? (
                      <DropdownMenuItem
                        className={COMPACT_ITEM}
                        onSelect={onCloneRepository}
                      >
                        克隆仓库…
                      </DropdownMenuItem>
                    ) : null}
                    {repositoryTarget.mode === "fixed" ? (
                      <DropdownMenuItem
                        className={COMPACT_ITEM}
                        onSelect={onFollowRepositoryContext}
                      >
                        跟随当前项目
                      </DropdownMenuItem>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              </>,
              actionsHost,
            )
          : null}
        {syncProgress && syncProgress.items.length > 1 ? (
          <SyncProgressList
            progress={syncProgress}
            onDismiss={onDismissSyncProgress}
          />
        ) : null}

        {panelState === "loading" ? <PanelCenter title="正在加载仓库" /> : null}

        {panelState === "no-repo" ? (
          <PanelCenter
            title="没有仓库"
            body="当前目录不在 Git 仓库中。"
            action={
              onCloneRepository ? (
                <Button size="sm" onClick={onCloneRepository}>
                  克隆仓库
                </Button>
              ) : undefined
            }
          />
        ) : null}

        {panelState === "error" ? (
          <PanelCenter
            title="版本管理出错"
            body={scm.statusError ?? "未知的版本管理错误"}
            action={
              <Button size="sm" onClick={() => void scm.refresh()}>
                重试
              </Button>
            }
          />
        ) : null}

        {panelState === "ready" && scm.status ? (
          <>
            <div className="relative shrink-0 space-y-2 px-2.5 pb-2">
              {scm.allClean && !scm.commitMessage ? null : (
                <>
                  <div
                    ref={draftSurface}
                    className="relative rounded-lg border border-border/60 bg-background transition-colors focus-within:border-primary/45"
                  >
                    <Textarea
                      ref={messageRef}
                      aria-label="提交说明"
                      disabled={!!scm.actionBusy}
                      value={scm.commitMessage}
                      onChange={(event) =>
                        scm.setCommitMessage(event.target.value)
                      }
                      onKeyDown={handleCommitShortcut}
                      placeholder={`提交说明（${commitShortcut} 提交）`}
                      rows={2}
                      className="max-h-40 min-h-[60px] resize-none rounded-lg border-0 bg-transparent py-2 pr-9 pl-3 text-[12.5px] leading-snug shadow-none placeholder:text-muted-foreground/65 focus-visible:ring-0"
                    />
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="absolute right-1 bottom-1 size-7 cursor-pointer rounded-md text-muted-foreground hover:text-foreground"
                      aria-label="生成提交信息"
                      disabled={
                        !!scm.actionBusy || stagedCount === 0 || draftBusy
                      }
                      title={
                        stagedCount === 0
                          ? "先勾选要提交的变更"
                          : draftBusy
                            ? "正在生成提交信息"
                            : "用设置中的模型生成提交信息"
                      }
                      onClick={() => void generateCommitMessage()}
                    >
                      {draftBusy ? (
                        <Spinner className="size-3.5" />
                      ) : (
                        <HugeiconsIcon
                          icon={SparklesIcon}
                          size={14}
                          strokeWidth={1.75}
                        />
                      )}
                    </Button>
                  </div>
                  <div className="flex gap-px">
                    <Button
                      size="xs"
                      className="h-7 min-w-0 flex-1 cursor-pointer rounded-l-lg rounded-r-none text-[11.5px] font-semibold"
                      disabled={stagedCount === 0 || !!scm.actionBusy}
                      title={
                        stagedCount > 0 && !scm.commitMessage.trim()
                          ? "填写提交说明后提交"
                          : undefined
                      }
                      onClick={() => submitCommit(false)}
                    >
                      {committing ? <Spinner className="size-3.5" /> : null}
                      <span className="truncate">{commitLabel}</span>
                    </Button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          size="xs"
                          aria-label="更多提交方式"
                          className="h-7 w-7 cursor-pointer rounded-l-none rounded-r-lg px-0"
                          disabled={stagedCount === 0 || !!scm.actionBusy}
                        >
                          <HugeiconsIcon
                            icon={ChevronDownIcon}
                            size={12}
                            strokeWidth={2}
                          />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align="end"
                        className={cn(COMPACT_CONTENT, "w-60")}
                        onCloseAutoFocus={(event) => {
                          if (scm.commitMessage.trim()) return;
                          event.preventDefault();
                          messageRef.current?.focus();
                        }}
                      >
                        <DropdownMenuItem
                          className={COMPACT_ITEM}
                          onSelect={() => submitCommit(false)}
                        >
                          仅提交
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className={cn(
                            COMPACT_ITEM,
                            "h-auto flex-col items-start gap-0.5 py-1.5",
                          )}
                          disabled={pushing}
                          onSelect={() => submitCommit(true)}
                        >
                          <span>提交并推送</span>
                          <span className="text-[10px] leading-snug text-muted-foreground">
                            {pushing
                              ? "正在推送，完成后可用"
                              : "先拉取远程提交，再在后台提交和推送"}
                          </span>
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </>
              )}

              <RemoteStatusRow
                status={scm.status}
                emphasized={scm.allClean}
                running={pullBusy || (activePushing && !committing)}
                disabled={!!scm.actionBusy || pushing || fixedTargetPending}
                onStep={(step) => void remoteStep[step]()}
              />

              <CommitFeedback
                feedback={footerFeedback}
                rewordable={scm.rewordTarget !== null && !scm.actionBusy}
                onReword={scm.openReword}
              />
            </div>

            {scm.allClean ? (
              <CleanTreeHint
                repoLabel={repoLabel}
                onOpenHistory={onOpenHistory ? openHistory : undefined}
              />
            ) : (
              <div
                ref={containerRef}
                tabIndex={0}
                role="listbox"
                aria-label="改动的文件"
                aria-activedescendant={
                  focusedRowKey
                    ? `${rowIdPrefix}-${encodeURIComponent(focusedRowKey)}`
                    : undefined
                }
                onKeyDown={handlePanelKeyDown}
                className="relative min-h-0 flex-1 outline-none focus-visible:ring-1 focus-visible:ring-primary/30"
              >
                <div
                  ref={scrollRef}
                  className="show-scrollbar h-full overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable]"
                >
                  <div
                    style={{
                      height: virtualizer.getTotalSize(),
                      position: "relative",
                      width: "100%",
                    }}
                  >
                    {virtualizer.getVirtualItems().map((virtualRow) => {
                      const row = rows[virtualRow.index];
                      if (!row) return null;
                      return (
                        <div
                          key={virtualRow.key}
                          style={{
                            position: "absolute",
                            top: 0,
                            left: 0,
                            width: "100%",
                            height: virtualRow.size,
                            transform: `translateY(${virtualRow.start}px)`,
                          }}
                        >
                          <RowRenderer
                            row={row}
                            focused={focusedRowKey === row.key}
                            selectedKey={
                              scm.selected
                                ? `${scm.selected.repoRoot}\u0000${scm.selected.path}`
                                : null
                            }
                            rowIdPrefix={rowIdPrefix}
                            actionBusy={scm.actionBusy}
                            headerCheckState={scm.headerCheckState}
                            repoRoot={scm.repo?.repoRoot ?? null}
                            onFocusRow={setFocusedRowKey}
                            onToggleAll={scm.toggleAll}
                            onSelectFile={scm.selectFile}
                            onToggleStageFile={scm.toggleStageFile}
                            onToggleStageFolder={scm.toggleStageFolder}
                            onDiscardFile={scm.requestDiscardFile}
                            onOpenFile={onOpenFile}
                            onAttachToAgent={onAttachToAgent}
                            onToggleGroup={toggleCollapsedGroup}
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </>
        ) : null}
      </div>

      <AlertDialog
        open={scm.pendingDiscard !== null}
        onOpenChange={(o) => {
          if (!o && !scm.actionBusy) scm.cancelPendingDiscard();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>丢弃修改？</AlertDialogTitle>
            <AlertDialogDescription>
              {scm.pendingDiscard?.scope === "all"
                ? `将丢弃 ${scm.pendingDiscard.label}，无法撤销。`
                : scm.pendingDiscard
                  ? `将丢弃“${scm.pendingDiscard.label}”的修改，无法撤销。`
                  : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {scm.actionError ? (
            <p
              role="alert"
              className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-xs text-destructive"
            >
              {scm.actionError}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={!!scm.actionBusy}
              onClick={() => scm.cancelPendingDiscard()}
            >
              取消
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={!!scm.actionBusy}
              onClick={(event) => {
                event.preventDefault();
                void scm.confirmPendingDiscard();
              }}
            >
              丢弃
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={scm.preCommitWarnings !== null}
        onOpenChange={(o) => {
          if (!o && !scm.actionBusy) scm.cancelPreCommitWarnings();
        }}
      >
        <AlertDialogContent className={gitDialogLayout.content}>
          <AlertDialogHeader className="shrink-0">
            <AlertDialogTitle>提交前检查发现问题</AlertDialogTitle>
            <AlertDialogDescription>
              提交前检查报告了以下问题，仍然提交吗？
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ul
            className={cn(
              gitDialogLayout.body,
              "space-y-1 rounded-md border border-border/50 bg-muted/30 px-2.5 py-2",
            )}
          >
            {scm.preCommitWarnings?.map((warning) => (
              <li
                key={warning}
                className="select-text text-[11px] leading-snug whitespace-pre-wrap text-muted-foreground"
              >
                {warning}
              </li>
            ))}
          </ul>
          <AlertDialogFooter className={gitDialogLayout.footer}>
            <AlertDialogCancel
              disabled={!!scm.actionBusy}
              onClick={() => scm.cancelPreCommitWarnings()}
            >
              取消
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={!!scm.actionBusy}
              onClick={(event) => {
                event.preventDefault();
                void scm.confirmPreCommitWarnings();
              }}
            >
              仍然提交
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={scm.rewordOpen}
        onOpenChange={(o) => {
          if (!o && !scm.actionBusy) scm.cancelReword();
        }}
      >
        <AlertDialogContent className={gitDialogLayout.content}>
          <AlertDialogHeader className="shrink-0">
            <AlertDialogTitle>修改提交说明</AlertDialogTitle>
            <AlertDialogDescription>
              只改最近一次提交的说明，不改动内容。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className={cn(gitDialogLayout.body, "space-y-3")}>
            <Input
              aria-label="新的提交说明"
              disabled={!!scm.actionBusy}
              value={scm.rewordMessage}
              onChange={(event) => scm.setRewordMessage(event.target.value)}
              onKeyDown={(event) => {
                if (
                  !event.nativeEvent.isComposing &&
                  event.keyCode !== 229 &&
                  !scm.actionBusy &&
                  event.key === "Enter" &&
                  scm.rewordMessage.trim().length > 0
                ) {
                  event.preventDefault();
                  void scm.confirmReword();
                }
              }}
              placeholder="新的提交说明"
              autoFocus
              className="rounded-xl"
            />
            {scm.actionError ? (
              <p
                role="alert"
                className="select-text whitespace-pre-wrap text-xs text-destructive"
              >
                {scm.actionError}
              </p>
            ) : null}
          </div>
          <AlertDialogFooter className={gitDialogLayout.footer}>
            <AlertDialogCancel
              disabled={!!scm.actionBusy}
              onClick={() => scm.cancelReword()}
            >
              取消
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={
                scm.rewordMessage.trim().length === 0 || !!scm.actionBusy
              }
              onClick={(event) => {
                event.preventDefault();
                void scm.confirmReword();
              }}
            >
              修改说明
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </TooltipProvider>
  );
}

function PanelCenter({
  title,
  body,
  action,
}: {
  title: string;
  body?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
      <div className="text-sm font-medium">{title}</div>
      {body ? (
        <div className="max-w-64 text-[11px] leading-relaxed text-muted-foreground">
          {body}
        </div>
      ) : null}
      {action}
    </div>
  );
}

function CleanTreeHint({
  repoLabel,
  onOpenHistory,
}: {
  repoLabel: string;
  onOpenHistory?: () => void;
}) {
  return (
    <div className="terax-surface-in flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-4 text-center">
      <HugeiconsIcon
        icon={CheckmarkCircle01Icon}
        size={22}
        strokeWidth={1.4}
        className="text-muted-foreground"
      />
      <div className="text-[12px] font-medium text-foreground">没有改动</div>
      <div className="max-w-full truncate text-[11px] text-muted-foreground">
        {repoLabel}
      </div>
      {onOpenHistory ? (
        <Button
          size="xs"
          variant="ghost"
          className="mt-1 cursor-pointer text-[11px] text-muted-foreground"
          onClick={onOpenHistory}
        >
          查看提交历史
        </Button>
      ) : null}
    </div>
  );
}

type RowRendererProps = {
  row: RowDescriptor;
  focused: boolean;
  selectedKey: string | null;
  rowIdPrefix: string;
  actionBusy: string | null;
  headerCheckState: CheckState;
  repoRoot: string | null;
  onFocusRow: (key: string | null) => void;
  onToggleAll: () => Promise<void> | void;
  onSelectFile: (entry: SourceControlFileEntry) => Promise<void>;
  onToggleStageFile: (entry: SourceControlFileEntry) => Promise<void>;
  onToggleStageFolder: (repoRoot: string, path: string) => Promise<void>;
  onDiscardFile: (entry: SourceControlFileEntry) => void;
  onOpenFile?: (absolutePath: string) => void;
  onAttachToAgent?: (absolutePath: string) => void;
  onToggleGroup: (key: string) => void;
};

const RowRenderer = memo(function RowRenderer(props: RowRendererProps) {
  const { row } = props;
  switch (row.kind) {
    case "list-header":
      return <ListHeader {...props} row={row} />;
    case "repo-header":
      return <RepoHeader row={row} onToggle={props.onToggleGroup} />;
    case "folder-header":
      return (
        <FolderHeader
          row={row}
          onToggle={props.onToggleGroup}
          busy={props.actionBusy !== null}
          onToggleStage={props.onToggleStageFolder}
          repoRoot={props.repoRoot}
          onAttachToAgent={props.onAttachToAgent}
        />
      );
    case "entry":
      return <EntryRow {...props} row={row} />;
  }
});

function RepoHeader({
  row,
  onToggle,
}: {
  row: Extract<RowDescriptor, { kind: "repo-header" }>;
  onToggle: (key: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onToggle(row.key)}
      aria-expanded={!row.collapsed}
      className="flex h-[26px] w-full cursor-pointer items-center gap-2 border-t border-border/40 px-2.5 pt-1 text-left hover:bg-foreground/[0.03]"
    >
      <HugeiconsIcon
        icon={row.collapsed ? ChevronRightIcon : ChevronDownIcon}
        size={10}
        strokeWidth={2}
        className="shrink-0 text-muted-foreground/60"
      />
      <HugeiconsIcon
        icon={FolderGitTwoIcon}
        size={12}
        strokeWidth={2}
        className="shrink-0 text-muted-foreground"
      />
      <span className="truncate text-[11px] font-semibold text-foreground/85">
        {row.label}
      </span>
      <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground/[0.07] px-1 text-[9px] tabular-nums text-muted-foreground">
        {row.count}
      </span>
    </button>
  );
}

function FolderHeader({
  row,
  onToggle,
  busy,
  onToggleStage,
  repoRoot,
  onAttachToAgent,
}: {
  row: Extract<RowDescriptor, { kind: "folder-header" }>;
  onToggle: (key: string) => void;
  busy: boolean;
  onToggleStage: (repoRoot: string, path: string) => Promise<void>;
  repoRoot: string | null;
  onAttachToAgent?: (absolutePath: string) => void;
}) {
  const root = row.repoRoot || repoRoot;
  return (
    <div
      className="group flex h-6 w-full items-center gap-2 pr-3 hover:bg-foreground/[0.03]"
      style={{ paddingLeft: 12 + row.depth * 16 }}
    >
      <button
        type="button"
        onClick={() => onToggle(row.key)}
        aria-expanded={!row.collapsed}
        title={row.path}
        className="flex h-6 min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
      >
        <HugeiconsIcon
          icon={row.collapsed ? ChevronRightIcon : ChevronDownIcon}
          size={10}
          strokeWidth={2}
          className="shrink-0 text-muted-foreground/50"
        />
        <HugeiconsIcon
          icon={Folder01Icon}
          size={11}
          strokeWidth={2}
          className="shrink-0 text-muted-foreground/70"
        />
        <span className="truncate text-[10.5px] font-medium text-muted-foreground/80">
          {row.label}
        </span>
        <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full border border-border/50 px-1 text-[9px] tabular-nums text-muted-foreground/60">
          {row.count}
        </span>
      </button>
      {root && onAttachToAgent ? (
        <RowAction
          label="添加到 agent"
          icon={SentIcon}
          onClick={() =>
            onAttachToAgent(joinPath(root.replace(/\\/g, "/"), row.path))
          }
        />
      ) : null}
      <Checkbox
        aria-label={`${row.checkState === "checked" ? "取消勾选" : "勾选"}文件夹 ${row.path}`}
        checked={checkboxValue(row.checkState)}
        disabled={busy}
        onCheckedChange={() => void onToggleStage(row.repoRoot, row.path)}
        className="size-3.5 shrink-0"
      />
    </div>
  );
}

function ListHeader({
  row,
  actionBusy,
  headerCheckState,
  onToggleAll,
}: RowRendererProps & {
  row: Extract<RowDescriptor, { kind: "list-header" }>;
}) {
  return (
    <div className="flex h-7 items-center gap-2 px-3">
      <span className="text-[11px] font-medium text-muted-foreground">
        改动
      </span>
      <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full border border-border/60 px-1 text-[9.5px] font-semibold tabular-nums text-muted-foreground">
        {row.count}
      </span>
      <div className="ml-auto flex shrink-0 cursor-pointer select-none items-center gap-1.5 text-[10.5px] font-medium text-muted-foreground hover:text-foreground">
        <span>全选</span>
        <Checkbox
          aria-label="勾选全部改动"
          checked={checkboxValue(headerCheckState)}
          disabled={actionBusy !== null}
          onCheckedChange={() => void onToggleAll()}
          className="size-3.5"
        />
      </div>
    </div>
  );
}

const EntryRow = memo(function EntryRow({
  row,
  focused,
  selectedKey,
  rowIdPrefix,
  actionBusy,
  repoRoot,
  onFocusRow,
  onSelectFile,
  onToggleStageFile,
  onDiscardFile,
  onOpenFile,
  onAttachToAgent,
}: RowRendererProps & {
  row: Extract<RowDescriptor, { kind: "entry" }>;
}) {
  const entry = row.entry;
  const isSelected = selectedKey === entry.key;
  const fileName = basename(entry.path);
  const iconUrl = fileIconUrl(fileName);
  const isStageBusy =
    actionBusy === `stage:${entry.key}` ||
    actionBusy === `unstage:${entry.key}`;
  const disabled = actionBusy !== null;

  const root = entry.repoRoot || repoRoot;
  const absolutePath = root
    ? joinPath(root.replace(/\\/g, "/"), entry.path.replace(/\\/g, "/"))
    : null;
  const isDeleted = entry.statusCode === "D";
  const canDiscard = entry.unstaged && entry.statusCode !== "!";
  const revealLabel = "在资源管理器中显示";

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          id={`${rowIdPrefix}-${encodeURIComponent(row.key)}`}
          tabIndex={-1}
          data-focused={focused || undefined}
          data-selected={isSelected || undefined}
          role="option"
          aria-selected={isSelected}
          style={{ paddingLeft: 8 + row.depth * 16 }}
          onMouseDown={() => onFocusRow(row.key)}
          className={cn(
            "group relative mx-1 flex h-7 items-center gap-1.5 rounded-md pr-[5px] transition-colors",
            focused
              ? "bg-accent/60"
              : isSelected
                ? "bg-accent/55 text-foreground"
                : "hover:bg-accent/30",
          )}
        >
          <button
            type="button"
            onClick={() => {
              onFocusRow(row.key);
              void onSelectFile(entry);
            }}
            title={`${entry.path}\n${STATUS_NAMES[entry.statusCode] ?? entry.statusLabel}`}
            className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
          >
            {iconUrl ? (
              <img src={iconUrl} alt="" className="size-4 shrink-0" />
            ) : (
              <span className="size-4 shrink-0" />
            )}
            <div className="flex min-w-0 flex-1 items-baseline gap-1.5 leading-none">
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-[12.5px] leading-tight",
                  isDeleted && "line-through opacity-70",
                )}
              >
                {fileName}
              </span>
            </div>
          </button>

          {absolutePath && !isDeleted && onAttachToAgent ? (
            <RowAction
              label="添加到 agent"
              icon={SentIcon}
              onClick={() => onAttachToAgent(absolutePath)}
            />
          ) : null}
          {canDiscard ? (
            <RowAction
              label="丢弃修改"
              icon={Undo02Icon}
              disabled={disabled}
              onClick={() => onDiscardFile(entry)}
            />
          ) : null}
          <span
            className={cn(
              "w-3 shrink-0 text-center font-mono text-[11px] font-semibold",
              statusColor(entry.statusCode),
            )}
          >
            {entry.statusCode}
          </span>
          <span className="flex size-5 shrink-0 items-center justify-center">
            {isStageBusy ? (
              <Spinner className="size-3" />
            ) : (
              <Checkbox
                aria-label={`勾选 ${entry.path}`}
                checked={checkboxValue(entry.checkState)}
                disabled={disabled}
                onCheckedChange={() => void onToggleStageFile(entry)}
                className="size-3.5"
              />
            )}
          </span>
        </div>
      </ContextMenuTrigger>

      <ContextMenuContent className={COMPACT_CONTENT}>
        {/* Open actions */}
        <ContextMenuItem
          className={COMPACT_ITEM}
          onSelect={() => {
            onFocusRow(row.key);
            void onSelectFile(entry);
          }}
        >
          查看差异
        </ContextMenuItem>
        {!isDeleted && onOpenFile && absolutePath ? (
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() => onOpenFile(absolutePath)}
          >
            打开文件
          </ContextMenuItem>
        ) : null}

        {!isDeleted && onAttachToAgent && absolutePath ? (
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() => onAttachToAgent(absolutePath)}
          >
            添加到 agent
          </ContextMenuItem>
        ) : null}

        {canDiscard ? (
          <>
            <ContextMenuSeparator />

            <ContextMenuItem
              className={COMPACT_ITEM}
              variant="destructive"
              disabled={disabled}
              onSelect={() => onDiscardFile(entry)}
            >
              丢弃修改
            </ContextMenuItem>
          </>
        ) : null}

        <ContextMenuSeparator />

        {/* Copy paths */}
        <ContextMenuItem
          className={COMPACT_ITEM}
          onSelect={() => void copyToClipboard(entry.path.replace(/\\/g, "/"))}
        >
          复制相对路径
        </ContextMenuItem>
        {absolutePath ? (
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() => void copyToClipboard(absolutePath)}
          >
            复制完整路径
          </ContextMenuItem>
        ) : null}

        {/* Reveal in Finder — only for existing files */}
        {!isDeleted && absolutePath ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              className={COMPACT_ITEM}
              onSelect={() => void revealInFinder(absolutePath)}
            >
              {revealLabel}
            </ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
});

function RowAction({
  label,
  icon,
  disabled,
  onClick,
}: {
  label: string;
  icon: typeof SentIcon;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="-mx-0.5 hidden size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground group-focus-within:flex group-hover:flex hover:bg-foreground/10 hover:text-foreground disabled:cursor-default disabled:opacity-50"
    >
      <HugeiconsIcon icon={icon} size={12} strokeWidth={1.9} />
    </button>
  );
}

function IconActionButton({
  label,
  disabled,
  side = "left",
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  side?: "left" | "top" | "right" | "bottom";
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          size="icon-sm"
          variant="ghost"
          className="size-7 cursor-pointer rounded-md text-muted-foreground hover:text-foreground disabled:cursor-not-allowed"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent
        side={side}
        className={cn(SOURCE_CONTROL_TOOLTIP_CLASS, "text-[10.5px]")}
      >
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

function CommitFeedback({
  feedback,
  rewordable,
  onReword,
}: {
  feedback: { tone: "error" | "success"; message: string } | null;
  rewordable: boolean;
  onReword: () => void;
}) {
  const [visibleFeedback, setVisibleFeedback] = useState(feedback);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    if (!feedback) {
      setIsVisible(false);
      return;
    }
    setVisibleFeedback(feedback);
    setIsVisible(true);
    if (feedback.tone === "error") return;
    const hideTimer = window.setTimeout(() => setIsVisible(false), 3600);
    const clearTimer = window.setTimeout(() => {
      setVisibleFeedback((current) =>
        current?.message === feedback.message && current.tone === feedback.tone
          ? null
          : current,
      );
    }, 3900);
    return () => {
      window.clearTimeout(hideTimer);
      window.clearTimeout(clearTimer);
    };
  }, [feedback]);

  if (!visibleFeedback) return null;

  const isError = visibleFeedback.tone === "error";
  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-x-3 top-[calc(100%-0.25rem)] z-20 flex min-w-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] leading-snug shadow-lg shadow-black/15 backdrop-blur transition-[opacity,translate] duration-200",
        isVisible ? "translate-y-0 opacity-100" : "-translate-y-1 opacity-0",
        isError
          ? "border-destructive/30 bg-card/95 text-destructive"
          : "border-border/70 bg-card/95 text-muted-foreground",
      )}
    >
      <span
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          isError
            ? "bg-destructive"
            : "bg-emerald-500 animate-in zoom-in-50 duration-200",
        )}
      />
      <span
        className={cn(
          "min-w-0 flex-1 select-text cursor-text",
          isError
            ? "max-h-32 overflow-y-auto whitespace-pre-wrap break-words pointer-events-auto"
            : "truncate",
          isError ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {visibleFeedback.message}
      </span>
      {isError ? (
        <button
          type="button"
          aria-label="复制 Git 错误"
          title="复制完整错误信息"
          className="pointer-events-auto shrink-0 self-start rounded border border-border/60 px-1.5 py-0.5 text-[10px] text-foreground hover:bg-foreground/10"
          onClick={() =>
            void navigator.clipboard
              .writeText(visibleFeedback.message)
              .catch((error) => errorToast("复制 Git 错误失败", error))
          }
        >
          复制
        </button>
      ) : null}
      {rewordable && !isError ? (
        <button
          type="button"
          onClick={onReword}
          className="pointer-events-auto ml-auto shrink-0 cursor-pointer rounded-md border border-border/60 px-1.5 py-0.5 text-[10px] font-semibold text-foreground/80 transition-colors hover:bg-foreground/10 hover:text-foreground"
        >
          修改说明
        </button>
      ) : null}
    </div>
  );
}
