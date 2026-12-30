import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { native } from "@/lib/native";
import { FileDiffIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useCallback } from "react";
import { DialogQueryState } from "./DialogQueryState";
import { useAsyncQuery } from "@/modules/command-palette/hooks/useAsyncQuery";
import { LOCAL_WORKSPACE, workspaceScopeKey } from "@/modules/workspace";

/** Working-tree diff of the current branch, read-only in a scrollable panel. */
export function WorkingTreeDiffDialog({
  open,
  onOpenChange,
  repoRoot,
  repoName,
  refName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  repoRoot: string;
  repoName: string;
  refName: string;
}) {
  const workspace = LOCAL_WORKSPACE;
  const run = useCallback(
    async () => [
      await native.gitDiffWithRef(repoRoot, refName, null, workspace),
    ],
    [repoRoot, refName],
  );
  const {
    results,
    error,
    loading: busy,
    retry,
  } = useAsyncQuery({
    enabled: open,
    term: "",
    minLength: 0,
    debounceMs: 0,
    run,
    scopeKey: JSON.stringify([repoRoot, refName, workspaceScopeKey(workspace)]),
  });
  const diff = results[0];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex gap-1.75">
            <HugeiconsIcon icon={FileDiffIcon} size={16} strokeWidth={1.75} />
            与工作区比较
          </DialogTitle>
          <DialogDescription>
            {refName} 与工作区（在 {repoName} 中）。
          </DialogDescription>
        </DialogHeader>
        <DialogQueryState
          busy={busy}
          label="加载差异中…"
          error={error}
          onRetry={retry}
        >
          {diff?.diffText ? (
            <pre className="show-scrollbar max-h-96 overflow-y-auto rounded-lg bg-muted/40 p-3 font-mono text-[11px] leading-snug whitespace-pre-wrap break-all text-foreground/85">
              {diff.diffText}
            </pre>
          ) : (
            <div className="py-6 text-center text-[11px] text-muted-foreground">
              无差异。
            </div>
          )}
        </DialogQueryState>
        {diff?.truncated ? (
          <div className="text-[10px] text-muted-foreground/60">
            差异已截断。
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
