import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { RepoSyncItem, SyncProgress } from "./useMultiRepoSourceControl";

function phaseText(phase: RepoSyncItem["phase"]): {
  text: string;
  tone: "muted" | "active" | "good" | "warn" | "bad";
} {
  switch (phase.kind) {
    case "pending":
      return { text: "等待中", tone: "muted" };
    case "fetching":
      return { text: "正在获取", tone: "active" };
    case "pulling":
      return { text: `正在拉取 ${phase.commits} 个提交`, tone: "active" };
    case "pulled":
      return {
        text: `已拉取 ${phase.commits} 个提交`,
        tone: "good",
      };
    case "pushing":
      return { text: `正在推送 ${phase.commits} 个提交`, tone: "active" };
    case "pushed":
      return {
        text: `已推送 ${phase.commits} 个提交`,
        tone: "good",
      };
    case "up-to-date":
      return { text: "已是最新", tone: "muted" };
    case "no-upstream":
      return { text: "没有上游分支", tone: "warn" };
    case "diverged":
      return { text: "已分叉，需手动处理", tone: "warn" };
    case "failed":
      return { text: phase.error, tone: "bad" };
  }
}

const TONE_CLASS = {
  muted: "text-muted-foreground/70",
  active: "text-foreground/80",
  good: "text-emerald-500",
  warn: "text-amber-500",
  bad: "text-destructive",
} as const;

/**
 * Inline per-repo progress for the remote-action dialogs, mirroring the
 * panel's SyncProgressList.
 */
export function DialogSyncProgress({ progress }: { progress: SyncProgress }) {
  const done = progress.items.filter(
    (i) =>
      i.phase.kind !== "pending" &&
      i.phase.kind !== "fetching" &&
      i.phase.kind !== "pulling" &&
      i.phase.kind !== "pushing",
  ).length;
  return (
    <div className="rounded-lg border border-border/50 bg-muted/20 px-2.5 py-2">
      <div className="mb-1 flex items-center gap-2">
        {progress.running ? <Spinner className="size-3" /> : null}
        <span className="text-[10.5px] font-medium text-foreground/85">
          {progress.running
            ? `Working on ${Math.min(done + 1, progress.items.length)}/${progress.items.length}`
            : `${progress.items.length} 个仓库已完成`}
        </span>
      </div>
      <ul className="flex flex-col gap-0.5">
        {progress.items.map((item) => {
          const { text, tone } = phaseText(item.phase);
          return (
            <li
              key={item.repoRoot}
              className="flex items-center gap-2 text-[10.5px]"
            >
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                {item.name}
              </span>
              <span
                title={text}
                className={cn("max-w-[55%] truncate", TONE_CLASS[tone])}
              >
                {text}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
