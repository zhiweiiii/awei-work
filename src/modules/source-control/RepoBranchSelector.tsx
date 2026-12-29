import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { type GitBranchEntry, type GitRepoHead, native } from "@/lib/native";
import { usePreferencesStore } from "@/modules/settings/preferences";
import {
  ArrowDown01Icon,
  CloudDownloadIcon,
  Delete02Icon,
  FolderGitTwoIcon,
  GitBranchIcon,
  GitCommitIcon,
  GitBranchPlusIcon,
  PencilEdit02Icon,
  Refresh01Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { errorToast } from "@/lib/errorToast";
import { toast } from "sonner";
import { isGitStage } from "./backgroundGit";
import { BranchActionsMenu } from "./BranchActionsMenu";
import { BranchConfirmDialog } from "./BranchConfirmDialog";
import {
  type BranchTargetAction,
  BranchTargetDialog,
} from "./BranchTargetDialog";
import { useRepositoryOperation } from "@/modules/source-control/useRepositoryOperation";
import {
  LOCAL_WORKSPACE,
  workspaceScopeKey,
  type WorkspaceEnv,
} from "@/modules/workspace";
import { CompareBranchesDialog } from "./CompareBranchesDialog";
import { DeleteBranchDialog } from "./DeleteBranchDialog";
import { NewBranchDialog } from "./NewBranchDialog";
import {
  defaultLocalNameForRemote,
  RemoteCheckoutRow,
} from "./RemoteCheckoutRow";
import { RenameBranchDialog } from "./RenameBranchDialog";
import { WorkingTreeDiffDialog } from "./WorkingTreeDiffDialog";
import { WorktreeManagerDialog } from "./WorktreeManagerDialog";

type Props = {
  repos: GitRepoHead[];
  /** Repo whose branch is shown on the trigger. */
  activeRepo: string | null;
  activeBranch: string | null;
  onChangeRepo: (root: string) => void;
  onRescan?: () => void;
  /** Called after a successful checkout so the panel can reload. */
  onCheckedOut?: (repoRoot: string) => void;
  changedCount?: (root: string) => number;
  /** Opens a path in the terminal (worktree "Open in terminal"). */
  onOpenPath?: (path: string) => void;
  onOpenGraph: (input: { repoRoot: string; branch?: string | null }) => void;
};

type BranchTarget = {
  kind: "branch-target";
  action: BranchTargetAction;
  repoRoot: string;
  current: string | null;
};

type BranchDialog =
  | BranchTarget
  | { kind: "new"; repoRoot: string }
  | { kind: "rename"; repoRoot: string; branch: GitBranchEntry }
  | { kind: "delete"; repoRoot: string; branch: GitBranchEntry }
  | { kind: "merge-confirm"; repoRoot: string; target: string; current: string }
  | {
      kind: "rebase-confirm";
      repoRoot: string;
      target: string;
      current: string;
    }
  | { kind: "pull-confirm"; repoRoot: string; current: string }
  | { kind: "compare"; repoRoot: string; left: string; target: string }
  | { kind: "diff"; repoRoot: string }
  | { kind: "worktrees"; repoRoot: string }
  | null;

type PendingRemote = {
  repoRoot: string;
  remote: string;
  local: string;
  hasLocal: boolean;
};

const COLLAPSED_BRANCHES = 10;

const BRANCH_PROGRESS = {
  pull: "正在拉取当前分支…",
  merge: "正在合并分支…",
  rebase: "正在变基…",
} as const;

function shortName(repoRoot: string): string {
  return repoRoot.split(/[\\/]/).filter(Boolean).pop() ?? repoRoot;
}

function currentBranchOf(branches: GitBranchEntry[]): string | null {
  return branches.find((b) => b.isHead)?.name ?? null;
}

/** Branch menu for the active repo, with the repo list on top when there are several. */
/** Moving HEAD under a running commit would land it on the wrong branch. */
function assertNotCommitting(repoRoot: string) {
  if (isGitStage("committing", [repoRoot]))
    throw new Error("后台正在提交，请等它完成");
}

export function RepoBranchSelector(props: Props) {
  const workspace = LOCAL_WORKSPACE;
  const key = JSON.stringify([
    workspaceScopeKey(workspace),
    props.repos.map((repo) => repo.repoRoot).sort(),
  ]);
  return <ScopedRepoBranchSelector key={key} {...props} />;
}

function ScopedRepoBranchSelector({
  repos,
  activeRepo,
  activeBranch,
  onChangeRepo,
  onRescan,
  onCheckedOut,
  changedCount,
  onOpenPath,
  onOpenGraph,
}: Props) {
  const [open, setOpen] = useState(false);
  const [branches, setBranches] = useState<Record<string, GitBranchEntry[]>>(
    {},
  );
  const workspace = LOCAL_WORKSPACE;
  const { busy, run, isCurrent } = useRepositoryOperation(
    true,
    JSON.stringify(repos.map((repo) => repo.repoRoot).sort()),
  );
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const [branchErrors, setBranchErrors] = useState<Record<string, string>>({});
  const [checkoutKey, setCheckingOut] = useState<string | null>(null);
  const checkingOut = busy ? checkoutKey : null;
  // Remote branch being checked out as a new local branch, with the editable
  // local name; null hides the naming row.
  const [pendingRemote, setPendingRemote] = useState<PendingRemote | null>(
    null,
  );
  const [dialog, setDialog] = useState<BranchDialog>(null);
  const dialogRef = useRef(dialog);
  dialogRef.current = dialog;
  const [busyLabel, setBusyOp] = useState<
    keyof typeof BRANCH_PROGRESS | "checkout" | null
  >(null);
  const busyOp = busy ? busyLabel : null;
  const protectedBranches = usePreferencesStore((s) => s.protectedBranches);
  const inFlight = useRef(new Map<string, symbol>());

  useEffect(() => {
    if (!busyOp || busyOp === "checkout") return;
    const progress = toast.loading(BRANCH_PROGRESS[busyOp]);
    return () => {
      toast.dismiss(progress);
    };
  }, [busyOp]);

  const loadBranches = useCallback(
    async (repoRoot: string, force = false) => {
      if (!isCurrent() || (!force && inFlight.current.has(repoRoot))) return;
      const request = Symbol();
      inFlight.current.set(repoRoot, request);
      const currentRequest = () =>
        isCurrent() && inFlight.current.get(repoRoot) === request;
      setLoading((current) => new Set(current).add(repoRoot));
      setBranchErrors((current) => {
        const next = { ...current };
        delete next[repoRoot];
        return next;
      });
      try {
        const result = await native.gitListBranches(repoRoot, workspace);
        if (currentRequest())
          setBranches((current) => ({
            ...current,
            [repoRoot]: result.branches,
          }));
      } catch (error) {
        if (currentRequest()) {
          setBranchErrors((current) => ({
            ...current,
            [repoRoot]: String(error),
          }));
          errorToast(`加载 ${shortName(repoRoot)} 的分支失败`, error);
        }
      } finally {
        if (currentRequest()) {
          inFlight.current.delete(repoRoot);
          setLoading((current) => {
            const next = new Set(current);
            next.delete(repoRoot);
            return next;
          });
        }
      }
    },
    [isCurrent],
  );

  const checkout = useCallback(
    async (
      repoRoot: string,
      branchName: string,
      kind: "local" | "remote",
      localName?: string,
      label?: string,
    ) => {
      return run(
        (workspace) => {
          assertNotCommitting(repoRoot);
          setCheckingOut(`${repoRoot}:${branchName}`);
          setBusyOp("checkout");
          return native.gitCheckoutBranch(
            repoRoot,
            branchName,
            localName,
            workspace,
          );
        },
        () => {
          setBranches((current) => {
            const next = { ...current };
            delete next[repoRoot];
            return next;
          });
          void loadBranches(repoRoot, true);
          setOpen(false);
          setPendingRemote(null);
          onChangeRepo(repoRoot);
          onCheckedOut?.(repoRoot);
          toast.success(
            kind === "remote"
              ? `已在 ${shortName(repoRoot)} 检出 ${label ?? branchName}，本地分支为 ${localName}`
              : `${shortName(repoRoot)} 已切换到 ${label ?? branchName}`,
          );
        },
        `${shortName(repoRoot)} 切换分支失败`,
      );
    },
    [run, onChangeRepo, onCheckedOut, loadBranches],
  );

  const handleRemoteCheckout = useCallback(async () => {
    if (!pendingRemote) return;
    const { repoRoot, remote, local, hasLocal } = pendingRemote;
    const defaultName = defaultLocalNameForRemote(remote);
    if (hasLocal && local.trim() === defaultName) {
      // Same-named local exists: rust checks it out directly, no new branch.
      await checkout(repoRoot, remote, "local", undefined, defaultName);
    } else {
      await checkout(repoRoot, remote, "remote", local.trim());
    }
  }, [pendingRemote, checkout]);

  const refreshRepo = useCallback(
    (repoRoot: string) => {
      void loadBranches(repoRoot, true);
      onCheckedOut?.(repoRoot);
    },
    [loadBranches, onCheckedOut],
  );

  const checkConfirmation = useCallback(
    async (
      repoRoot: string,
      expected: string | undefined,
      workspace: WorkspaceEnv,
    ) => {
      if (!expected)
        throw new Error("Branches are not loaded; review the operation again");
      const result = await native.gitListBranches(repoRoot, workspace);
      if (!isCurrent() || currentBranchOf(result.branches) !== expected)
        throw new Error("Current branch changed; review the operation again");
    },
    [isCurrent],
  );

  const runPull = useCallback(
    async (repoRoot: string, expected?: string) => {
      return run(
        async (workspace) => {
          setCheckingOut(null);
          setBusyOp("pull");
          assertNotCommitting(repoRoot);
          await checkConfirmation(repoRoot, expected, workspace);
          if (!isCurrent()) throw new Error("Workspace changed");
          await native.gitPullFfOnly(repoRoot, workspace);
        },
        () => {
          toast.success(`${shortName(repoRoot)} 已拉取最新提交`);
          refreshRepo(repoRoot);
        },
        `${shortName(repoRoot)} 拉取失败`,
        (error) => {
          errorToast("拉取失败", error);
          refreshRepo(repoRoot);
        },
      );
    },
    [run, checkConfirmation, isCurrent, refreshRepo],
  );

  const runMerge = useCallback(
    async (repoRoot: string, target: string, expected?: string) => {
      return run(
        async (workspace) => {
          setCheckingOut(null);
          setBusyOp("merge");
          assertNotCommitting(repoRoot);
          await checkConfirmation(repoRoot, expected, workspace);
          if (!isCurrent()) throw new Error("Workspace changed");
          const result = await native.gitMerge(
            repoRoot,
            target,
            undefined,
            workspace,
          );
          if (!result.conflicts && !result.upToDate && !result.merged)
            throw new Error(result.message || `Merge of ${target} failed`);
          return result;
        },
        (result) => {
          if (result.conflicts)
            toast.warning(`合并 ${target} 有冲突`, {
              description: "请在终端解决冲突后提交合并。",
            });
          else if (result.upToDate) toast.info(`已包含 ${target} 的全部提交`);
          else if (result.merged)
            toast.success(`已把 ${target} 合并到 ${shortName(repoRoot)}`);
          refreshRepo(repoRoot);
        },
        `${shortName(repoRoot)} 合并失败`,
        (error) => {
          errorToast("合并失败", error);
          refreshRepo(repoRoot);
        },
      );
    },
    [run, checkConfirmation, isCurrent, refreshRepo],
  );

  const runRebase = useCallback(
    async (repoRoot: string, target: string, expected?: string) => {
      return run(
        async (workspace) => {
          setCheckingOut(null);
          setBusyOp("rebase");
          assertNotCommitting(repoRoot);
          await checkConfirmation(repoRoot, expected, workspace);
          if (!isCurrent()) throw new Error("Workspace changed");
          const result = await native.gitRebase(repoRoot, target, workspace);
          if (!result.ok && !result.conflict)
            throw new Error(result.message || `Rebase onto ${target} failed`);
          return result;
        },
        (result) => {
          if (result.ok)
            toast.success(`${shortName(repoRoot)} 已变基到 ${target}`);
          else if (result.conflict)
            toast.warning(`变基到 ${target} 有冲突`, {
              description: "请在终端解决冲突后继续或中止。",
            });
          refreshRepo(repoRoot);
        },
        `${shortName(repoRoot)} 变基失败`,
        (error) => {
          errorToast("变基失败", error);
          refreshRepo(repoRoot);
        },
      );
    },
    [run, checkConfirmation, isCurrent, refreshRepo],
  );

  const handleCreated = useCallback(
    (repoRoot: string, checkedOut: boolean) => {
      if (checkedOut) {
        setBranches((current) => {
          const next = { ...current };
          delete next[repoRoot];
          return next;
        });
        onChangeRepo(repoRoot);
        onCheckedOut?.(repoRoot);
      }
      void loadBranches(repoRoot);
    },
    [loadBranches, onChangeRepo, onCheckedOut],
  );

  const handlePull = useCallback(
    (repoRoot: string) => {
      setOpen(false);
      const current = currentBranchOf(branches[repoRoot] ?? []);
      if (current && protectedBranches.includes(current)) {
        setDialog({ kind: "pull-confirm", repoRoot, current });
      } else {
        void runPull(repoRoot, current ?? undefined);
      }
    },
    [branches, protectedBranches, runPull],
  );

  const chooseBranchTarget = (repoRoot: string, action: BranchTargetAction) => {
    setOpen(false);
    setDialog({
      kind: "branch-target",
      action,
      repoRoot,
      current: currentBranchOf(branches[repoRoot] ?? []),
    });
  };

  const actOnBranchTarget = (
    { repoRoot, current, action }: BranchTarget,
    target: string,
  ) => {
    if (busy || !isCurrent()) return;
    if (action === "compare") {
      setDialog({ kind: "compare", repoRoot, left: current ?? "HEAD", target });
    } else if (current && protectedBranches.includes(current)) {
      setDialog({
        kind: action === "merge" ? "merge-confirm" : "rebase-confirm",
        repoRoot,
        target,
        current,
      });
    } else {
      setDialog(null);
      const execute = action === "merge" ? runMerge : runRebase;
      void execute(repoRoot, target, current ?? undefined);
    }
  };

  const handleNewBranch = useCallback((repoRoot: string) => {
    setOpen(false);
    setDialog({ kind: "new", repoRoot });
  }, []);

  const handleRename = useCallback(
    (repoRoot: string, branch: GitBranchEntry) => {
      setOpen(false);
      setDialog({ kind: "rename", repoRoot, branch });
    },
    [],
  );

  const handleDelete = useCallback(
    (repoRoot: string, branch: GitBranchEntry) => {
      setOpen(false);
      setDialog({ kind: "delete", repoRoot, branch });
    },
    [],
  );

  const handleDiff = useCallback((repoRoot: string) => {
    setOpen(false);
    setDialog({ kind: "diff", repoRoot });
  }, []);

  const handleWorktrees = useCallback((repoRoot: string) => {
    setOpen(false);
    setDialog({ kind: "worktrees", repoRoot });
  }, []);

  const selectRepository = (repoRoot: string) => {
    setPendingRemote(null);
    onChangeRepo(repoRoot);
    void loadBranches(repoRoot);
  };

  if (repos.length === 0) return null;

  const menuRepo =
    repos.find((repo) => repo.repoRoot === activeRepo) ?? repos[0];
  const activeName = repos.length > 1 ? shortName(menuRepo.repoRoot) : null;
  const confirmState =
    dialog?.kind === "merge-confirm" ||
    dialog?.kind === "rebase-confirm" ||
    dialog?.kind === "pull-confirm"
      ? dialog
      : null;

  return (
    <>
      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next && menuRepo) void loadBranches(menuRepo.repoRoot, true);
          if (!next) setPendingRemote(null);
        }}
      >
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 min-w-0 shrink cursor-pointer justify-start gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:text-foreground"
            title={`${menuRepo.repoRoot}\n${activeBranch ?? menuRepo.branch}`}
          >
            <HugeiconsIcon
              icon={GitBranchIcon}
              size={14}
              strokeWidth={1.75}
              className="shrink-0"
            />
            {activeName ? (
              <>
                <span className="min-w-0 max-w-[45%] truncate">
                  {activeName}
                </span>
                <span className="shrink-0 text-muted-foreground/40">/</span>
              </>
            ) : null}
            <span className="min-w-0 truncate font-medium text-foreground">
              {activeBranch ?? menuRepo.branch}
            </span>
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              size={10}
              strokeWidth={2}
              className="shrink-0 opacity-60"
            />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          side="bottom"
          sideOffset={4}
          className="flex max-h-[min(30rem,var(--radix-dropdown-menu-content-available-height))] w-76 flex-col overflow-hidden rounded-xl p-1"
        >
          {repos.length > 1 ? (
            <>
              <DropdownMenuLabel className="flex items-center gap-2 px-2.5 py-1 text-[11px] font-normal text-muted-foreground">
                <span className="flex-1">{repos.length} 个仓库</span>
                {onRescan ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="size-6 cursor-pointer rounded-md"
                    title="重新扫描仓库"
                    onClick={onRescan}
                  >
                    <HugeiconsIcon
                      icon={Refresh01Icon}
                      size={12}
                      strokeWidth={2}
                    />
                  </Button>
                ) : null}
              </DropdownMenuLabel>
              <div className="max-h-36 shrink-0 overflow-y-auto">
                {repos.map((repo) => (
                  <DropdownMenuItem
                    key={repo.repoRoot}
                    onSelect={(event) => {
                      event.preventDefault();
                      selectRepository(repo.repoRoot);
                    }}
                    className={cn(
                      "flex h-7 cursor-pointer items-center gap-2 rounded-lg px-2.5 py-0 text-xs",
                      repo === menuRepo && "bg-accent/60",
                    )}
                  >
                    <HugeiconsIcon
                      icon={FolderGitTwoIcon}
                      size={13}
                      strokeWidth={1.75}
                      className="shrink-0 text-muted-foreground"
                    />
                    <span className="min-w-0 flex-1 truncate">
                      {shortName(repo.repoRoot)}
                    </span>
                    {changedCount && changedCount(repo.repoRoot) > 0 ? (
                      <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                        {changedCount(repo.repoRoot)} 处改动
                      </span>
                    ) : null}
                    <span className="max-w-24 shrink-0 truncate text-[10.5px] text-muted-foreground">
                      {repo.branch}
                    </span>
                  </DropdownMenuItem>
                ))}
              </div>
              <DropdownMenuSeparator className="my-1" />
            </>
          ) : null}
          <BranchList
            key={menuRepo.repoRoot}
            repoRoot={menuRepo.repoRoot}
            onOpenGraph={(branch) => {
              setOpen(false);
              onOpenGraph({ repoRoot: menuRepo.repoRoot, branch });
            }}
            branches={branches[menuRepo.repoRoot] ?? []}
            loading={loading.has(menuRepo.repoRoot)}
            error={branchErrors[menuRepo.repoRoot]}
            onRetry={() => void loadBranches(menuRepo.repoRoot)}
            checkingOut={checkingOut}
            busyOp={busyOp}
            pendingRemote={
              pendingRemote?.repoRoot === menuRepo.repoRoot
                ? pendingRemote
                : null
            }
            onPull={() => handlePull(menuRepo.repoRoot)}
            onChooseTarget={(action) =>
              chooseBranchTarget(menuRepo.repoRoot, action)
            }
            onDiff={() => handleDiff(menuRepo.repoRoot)}
            onNewBranch={() => handleNewBranch(menuRepo.repoRoot)}
            onWorktrees={() => handleWorktrees(menuRepo.repoRoot)}
            onSelectLocal={(name) =>
              void checkout(menuRepo.repoRoot, name, "local")
            }
            onRemoteSelect={(branch) =>
              setPendingRemote({
                repoRoot: menuRepo.repoRoot,
                remote: branch.name,
                local: defaultLocalNameForRemote(branch.name),
                hasLocal: branch.hasLocal,
              })
            }
            onRemoteCheckout={() => void handleRemoteCheckout()}
            onCancelRemote={() => setPendingRemote(null)}
            onRemoteLocalChange={(value) =>
              setPendingRemote((current) =>
                current ? { ...current, local: value } : current,
              )
            }
            onRename={(branch) => handleRename(menuRepo.repoRoot, branch)}
            onDelete={(branch) => handleDelete(menuRepo.repoRoot, branch)}
          />
        </DropdownMenuContent>
      </DropdownMenu>

      <NewBranchDialog
        open={dialog?.kind === "new"}
        onOpenChange={(next) => {
          if (!next) setDialog(null);
        }}
        repoRoot={dialog?.kind === "new" ? dialog.repoRoot : ""}
        repoName={dialog?.kind === "new" ? shortName(dialog.repoRoot) : ""}
        defaultStartPoint={
          dialog?.kind === "new"
            ? (currentBranchOf(branches[dialog.repoRoot] ?? []) ?? "HEAD")
            : ""
        }
        onCreated={(checkedOut) => {
          if (dialog?.kind === "new")
            handleCreated(dialog.repoRoot, checkedOut);
        }}
      />
      <RenameBranchDialog
        open={dialog?.kind === "rename"}
        onOpenChange={(next) => {
          if (!next) setDialog(null);
        }}
        repoRoot={dialog?.kind === "rename" ? dialog.repoRoot : ""}
        repoName={dialog?.kind === "rename" ? shortName(dialog.repoRoot) : ""}
        branchName={dialog?.kind === "rename" ? dialog.branch.name : ""}
        onRenamed={() => {
          if (dialog?.kind === "rename") refreshRepo(dialog.repoRoot);
        }}
      />
      <DeleteBranchDialog
        open={dialog?.kind === "delete"}
        onOpenChange={(next) => {
          if (!next) setDialog(null);
        }}
        repoRoot={dialog?.kind === "delete" ? dialog.repoRoot : ""}
        repoName={dialog?.kind === "delete" ? shortName(dialog.repoRoot) : ""}
        branch={dialog?.kind === "delete" ? dialog.branch : null}
        onDeleted={() => {
          if (dialog?.kind === "delete") refreshRepo(dialog.repoRoot);
        }}
      />
      <BranchConfirmDialog
        busy={busy}
        open={confirmState !== null}
        onOpenChange={(next) => {
          if (!next) setDialog(null);
        }}
        title={`受保护分支 ${confirmState?.current ?? ""}`.trim()}
        description="该分支受保护，此操作可能重写或破坏其历史。仍要继续吗？"
        confirmLabel={
          confirmState?.kind === "merge-confirm"
            ? "合并"
            : confirmState?.kind === "rebase-confirm"
              ? "变基"
              : "拉取"
        }
        onConfirm={async () => {
          if (!confirmState || busy || !isCurrent()) return;
          let completed: boolean;
          if (confirmState.kind === "merge-confirm") {
            completed = await runMerge(
              confirmState.repoRoot,
              confirmState.target,
              confirmState.current,
            );
          } else if (confirmState.kind === "rebase-confirm") {
            completed = await runRebase(
              confirmState.repoRoot,
              confirmState.target,
              confirmState.current,
            );
          } else {
            completed = await runPull(
              confirmState.repoRoot,
              confirmState.current,
            );
          }
          if (completed && isCurrent() && dialogRef.current === confirmState)
            setDialog(null);
        }}
      />
      {dialog?.kind === "branch-target" && (
        <BranchTargetDialog
          action={dialog.action}
          current={dialog.current ?? "HEAD"}
          repoName={shortName(dialog.repoRoot)}
          targets={(branches[dialog.repoRoot] ?? [])
            .filter(
              (branch) =>
                branch.kind === "local" && branch.name !== dialog.current,
            )
            .map((branch) => branch.name)}
          onClose={() => setDialog(null)}
          onSelect={(target) => actOnBranchTarget(dialog, target)}
        />
      )}
      <CompareBranchesDialog
        open={dialog?.kind === "compare"}
        onOpenChange={(next) => {
          if (!next) setDialog(null);
        }}
        repoRoot={dialog?.kind === "compare" ? dialog.repoRoot : ""}
        repoName={dialog?.kind === "compare" ? shortName(dialog.repoRoot) : ""}
        left={dialog?.kind === "compare" ? dialog.left : ""}
        right={dialog?.kind === "compare" ? dialog.target : ""}
      />
      <WorkingTreeDiffDialog
        open={dialog?.kind === "diff"}
        onOpenChange={(next) => {
          if (!next) setDialog(null);
        }}
        repoRoot={dialog?.kind === "diff" ? dialog.repoRoot : ""}
        repoName={dialog?.kind === "diff" ? shortName(dialog.repoRoot) : ""}
        refName={
          dialog?.kind === "diff"
            ? (currentBranchOf(branches[dialog.repoRoot] ?? []) ?? "HEAD")
            : ""
        }
      />
      <WorktreeManagerDialog
        open={dialog?.kind === "worktrees"}
        onOpenChange={(next) => {
          if (!next) {
            if (dialog?.kind === "worktrees") {
              void loadBranches(dialog.repoRoot);
            }
            setDialog(null);
          }
        }}
        repoRoot={dialog?.kind === "worktrees" ? dialog.repoRoot : ""}
        repoName={
          dialog?.kind === "worktrees" ? shortName(dialog.repoRoot) : ""
        }
        onOpenPath={onOpenPath}
      />
    </>
  );
}

function BranchList({
  onOpenGraph,
  repoRoot,
  branches,
  loading,
  error,
  onRetry,
  checkingOut,
  busyOp,
  pendingRemote,
  onPull,
  onChooseTarget,
  onDiff,
  onNewBranch,
  onWorktrees,
  onSelectLocal,
  onRemoteSelect,
  onRemoteCheckout,
  onCancelRemote,
  onRemoteLocalChange,
  onRename,
  onDelete,
}: {
  repoRoot: string;
  onOpenGraph: (branch: string) => void;
  branches: GitBranchEntry[];
  loading: boolean;
  error?: string;
  onRetry: () => void;
  checkingOut: string | null;
  busyOp: string | null;
  pendingRemote: PendingRemote | null;
  onPull: () => void;
  onChooseTarget: (action: BranchTargetAction) => void;
  onDiff: () => void;
  onNewBranch: () => void;
  onWorktrees: () => void;
  onSelectLocal: (branchName: string) => void;
  onRemoteSelect: (branch: GitBranchEntry) => void;
  onRemoteCheckout: () => void;
  onCancelRemote: () => void;
  onRemoteLocalChange: (value: string) => void;
  onRename: (branch: GitBranchEntry) => void;
  onDelete: (branch: GitBranchEntry) => void;
}) {
  const current = currentBranchOf(branches);
  const [term, setTerm] = useState("");
  const query = term.trim().toLowerCase();
  const shown = query
    ? branches.filter((branch) => branch.name.toLowerCase().includes(query))
    : branches;
  return (
    <>
      <div className="flex shrink-0 items-center gap-1 pb-1">
        <Input
          autoFocus
          value={term}
          onChange={(event) => setTerm(event.target.value)}
          onKeyDown={(event) => {
            // The menu's typeahead would otherwise swallow every letter.
            if (!["Escape", "ArrowDown", "ArrowUp", "Tab"].includes(event.key))
              event.stopPropagation();
          }}
          placeholder="搜索分支"
          aria-label="搜索分支"
          className="h-7 flex-1 rounded-lg px-2.5 text-xs md:text-xs"
        />
        <Button
          variant="ghost"
          size="icon-sm"
          className="size-7 cursor-pointer rounded-md text-muted-foreground"
          title="新建分支…"
          aria-label="新建分支"
          disabled={busyOp !== null}
          onClick={onNewBranch}
        >
          <HugeiconsIcon
            icon={GitBranchPlusIcon}
            size={14}
            strokeWidth={1.75}
          />
        </Button>
        <BranchActionsMenu
          currentBranch={current}
          busy={busyOp !== null || (loading && branches.length === 0)}
          onPull={onPull}
          onChooseTarget={onChooseTarget}
          onDiff={onDiff}
          onWorktrees={onWorktrees}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading && branches.length === 0 ? (
          <div className="flex items-center gap-2 px-2.5 py-2 text-[11px] text-muted-foreground">
            <Spinner className="size-3" />
            加载分支中…
          </div>
        ) : null}
        {pendingRemote ? (
          <RemoteCheckoutRow
            remote={pendingRemote.remote}
            value={pendingRemote.local}
            hasLocal={pendingRemote.hasLocal}
            onChange={onRemoteLocalChange}
            busy={checkingOut !== null}
            onConfirm={onRemoteCheckout}
            onCancel={onCancelRemote}
          />
        ) : null}
        {error ? (
          <div className="px-2 py-2 text-[11px] text-destructive">
            {error}
            <Button
              size="xs"
              variant="ghost"
              onClick={onRetry}
              disabled={loading}
            >
              重试
            </Button>
          </div>
        ) : null}
        {(!loading || branches.length > 0) &&
          renderBranches(
            shown,
            query !== "",
            checkingOut ?? (busyOp ? "operation" : null),
            repoRoot,
            onSelectLocal,
            onRemoteSelect,
            onRename,
            onDelete,
            onOpenGraph,
          )}
      </div>
    </>
  );
}

function renderBranches(
  branches: GitBranchEntry[],
  searching: boolean,
  checkingOut: string | null,
  repoRoot: string,
  onSelectLocal: (branchName: string) => void,
  onRemoteSelect: (branch: GitBranchEntry) => void,
  onRename: (branch: GitBranchEntry) => void,
  onDelete: (branch: GitBranchEntry) => void,
  onOpenGraph: (branch: string) => void,
) {
  const locals = branches.filter((b) => b.kind !== "remote");
  const remotes = branches.filter((b) => b.kind === "remote");
  if (branches.length === 0) {
    return (
      <div className="px-2.5 py-2 text-[11px] text-muted-foreground">
        没有匹配的分支
      </div>
    );
  }
  return (
    <>
      {locals.length > 0 ? (
        <DropdownMenuLabel className="px-2.5 py-1 text-[10.5px] font-normal text-muted-foreground">
          本地分支
        </DropdownMenuLabel>
      ) : null}
      <CollapsibleBranches
        branches={locals}
        showAll={searching}
        renderItem={(branch) => (
          <BranchItem
            key={`${branch.kind}:${branch.name}`}
            branch={branch}
            onOpenGraph={() => onOpenGraph(branch.name)}
            busy={checkingOut === `${repoRoot}:${branch.name}`}
            blocked={checkingOut !== null}
            onSelect={() => onSelectLocal(branch.name)}
            onRename={onRename}
            onDelete={onDelete}
          />
        )}
      />
      {remotes.length > 0 ? (
        <>
          <DropdownMenuSeparator className="my-0.5 border-t border-border/30" />
          <DropdownMenuLabel className="px-2.5 py-1 text-[10.5px] font-normal text-muted-foreground">
            远程分支
          </DropdownMenuLabel>
        </>
      ) : null}
      <CollapsibleBranches
        branches={remotes}
        showAll={searching}
        renderItem={(branch) => (
          <BranchItem
            key={branch.name}
            branch={branch}
            onOpenGraph={() => onOpenGraph(branch.name)}
            busy={checkingOut === `${repoRoot}:${branch.name}`}
            blocked={checkingOut !== null}
            onSelect={() => onRemoteSelect(branch)}
            onDelete={onDelete}
          />
        )}
      />
    </>
  );
}

function CollapsibleBranches({
  branches,
  showAll,
  renderItem,
}: {
  branches: GitBranchEntry[];
  showAll: boolean;
  renderItem: (branch: GitBranchEntry) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const collapsible = !showAll && branches.length > COLLAPSED_BRANCHES;
  const ordered = [
    ...branches.filter((branch) => branch.isHead),
    ...branches.filter((branch) => !branch.isHead),
  ];
  const visible =
    collapsible && !expanded ? ordered.slice(0, COLLAPSED_BRANCHES) : ordered;
  return (
    <>
      {visible.map(renderItem)}
      {collapsible ? (
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault();
            setExpanded(!expanded);
          }}
          className="flex h-7 cursor-pointer items-center rounded-lg px-2.5 py-0 text-[11px] text-muted-foreground"
        >
          {expanded
            ? "收起"
            : `展开其余 ${branches.length - COLLAPSED_BRANCHES} 个分支`}
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

function BranchItem({
  onOpenGraph,
  branch,
  busy,
  blocked,
  onSelect,
  onRename,
  onDelete,
}: {
  branch: GitBranchEntry;
  onOpenGraph: () => void;
  busy: boolean;
  blocked: boolean;
  onSelect: () => void;
  onRename?: (branch: GitBranchEntry) => void;
  onDelete?: (branch: GitBranchEntry) => void;
}) {
  const remote = branch.kind === "remote";
  const showRename =
    onRename !== undefined && branch.kind === "local" && !blocked;
  const showDelete =
    onDelete !== undefined &&
    branch.kind !== "worktree" &&
    !branch.isHead &&
    !blocked;
  return (
    <DropdownMenuItem
      disabled={blocked}
      onSelect={(e) => {
        // Keep the menu open long enough for the spinner to be visible.
        e.preventDefault();
        onSelect();
      }}
      className="group flex min-h-7 cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1"
    >
      {busy ? (
        <Spinner className="size-3 shrink-0" />
      ) : (
        <HugeiconsIcon
          icon={remote ? CloudDownloadIcon : GitBranchIcon}
          size={12}
          strokeWidth={1.75}
          className={cn(
            "shrink-0",
            remote ? "text-sky-500/80" : "text-muted-foreground",
          )}
        />
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-xs">{branch.name}</span>
        {branch.upstream && !branch.upstream.endsWith(`/${branch.name}`) ? (
          <span className="truncate text-[9.5px] text-muted-foreground/60">
            → {branch.upstream}
          </span>
        ) : null}
      </span>
      {branch.isHead ? (
        <HugeiconsIcon
          icon={Tick02Icon}
          size={12}
          strokeWidth={2.25}
          className="shrink-0 text-primary"
        />
      ) : null}
      {branch.kind === "worktree" ? (
        <span className="shrink-0 text-[9px] text-muted-foreground/70">
          工作树
        </span>
      ) : null}
      <GraphButton
        label={`查看 ${branch.name} 的提交历史`}
        onClick={onOpenGraph}
      />
      {showRename || showDelete ? (
        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
          {showRename ? (
            <button
              type="button"
              title={`重命名 ${branch.name}`}
              className="flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
              onClick={(e) => {
                e.stopPropagation();
                onRename(branch);
              }}
            >
              <HugeiconsIcon
                icon={PencilEdit02Icon}
                size={11}
                strokeWidth={1.9}
              />
            </button>
          ) : null}
          {showDelete ? (
            <button
              type="button"
              title={
                remote ? `删除远程分支 ${branch.name}` : `删除 ${branch.name}`
              }
              className="flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
              onClick={(e) => {
                e.stopPropagation();
                onDelete(branch);
              }}
            >
              <HugeiconsIcon icon={Delete02Icon} size={11} strokeWidth={1.9} />
            </button>
          ) : null}
        </div>
      ) : null}
    </DropdownMenuItem>
  );
}

function GraphButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus:opacity-100 focus-visible:opacity-100 hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-ring"
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") event.stopPropagation();
      }}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClick();
      }}
    >
      <HugeiconsIcon icon={GitCommitIcon} size={13} strokeWidth={1.75} />
    </button>
  );
}
