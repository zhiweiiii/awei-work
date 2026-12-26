import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { GitStatusSnapshot } from "@/lib/native";
import { cn } from "@/lib/utils";
import {
  ArrowDown02Icon,
  ArrowUp02Icon,
  CheckmarkCircle01Icon,
  CloudUploadIcon,
  GitMergeIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";

export type RemoteStep = "publish" | "merge" | "pull" | "push" | null;

export function nextRemoteStep(status: GitStatusSnapshot): RemoteStep {
  if (status.isDetached) return null;
  if (!status.upstream) return "publish";
  if (status.ahead > 0 && status.behind > 0) return "merge";
  if (status.behind > 0) return "pull";
  if (status.ahead > 0) return "push";
  return null;
}

const STEP = {
  publish: { icon: CloudUploadIcon, action: "发布分支", busy: "正在发布" },
  merge: { icon: GitMergeIcon, action: "拉取并合并", busy: "正在合并" },
  pull: { icon: ArrowDown02Icon, action: "拉取", busy: "正在拉取" },
  push: { icon: ArrowUp02Icon, action: "推送", busy: "正在推送" },
} as const;

function describe(status: GitStatusSnapshot, step: RemoteStep): string {
  switch (step) {
    case "publish":
      return "分支还没有推送到远程";
    case "merge":
      return `本地 ${status.ahead} 个、远程 ${status.behind} 个新提交`;
    case "pull":
      return `远程有 ${status.behind} 个新提交`;
    case "push":
      return `${status.ahead} 个提交待推送`;
    default:
      return status.isDetached ? "未在任何分支上" : "已与远程同步";
  }
}

/** One line that names where the branch stands and offers only the next step. */
export function RemoteStatusRow({
  status,
  emphasized,
  running,
  disabled,
  onStep,
}: {
  status: GitStatusSnapshot;
  emphasized: boolean;
  running: boolean;
  disabled: boolean;
  onStep: (step: Exclude<RemoteStep, null>) => void;
}) {
  const step = nextRemoteStep(status);
  const meta = step ? STEP[step] : null;
  return (
    <div
      key={step ?? "synced"}
      className="terax-reveal flex h-7 min-w-0 items-center gap-2 pl-1 text-[11px]"
    >
      <HugeiconsIcon
        icon={meta?.icon ?? CheckmarkCircle01Icon}
        size={13}
        strokeWidth={1.8}
        className={cn(
          "shrink-0",
          step === "merge" ? "text-amber-500" : "text-muted-foreground",
        )}
      />
      <span
        className="min-w-0 flex-1 truncate text-muted-foreground"
        title={status.upstream ?? undefined}
      >
        {describe(status, step)}
      </span>
      {step && meta ? (
        <Button
          size="xs"
          variant={emphasized ? "default" : "secondary"}
          className="h-6 shrink-0 cursor-pointer rounded-md px-2.5 text-[11px]"
          disabled={disabled || running}
          onClick={() => onStep(step)}
        >
          {running ? <Spinner className="size-3" /> : null}
          {running ? meta.busy : meta.action}
        </Button>
      ) : null}
    </div>
  );
}
