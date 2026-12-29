import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import {
  Alert02Icon,
  Cancel01Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { clearFinishedTasks, dismissTask, useTasks } from "./store";

type TaskState = ReturnType<typeof useTasks.getState>["tasks"][number]["state"];

const STATE_TEXT: Record<TaskState, string> = {
  running: "进行中",
  cancelling: "正在取消",
  done: "已完成",
  failed: "失败",
};

function TaskIcon({ state }: { state: TaskState }) {
  if (state === "running" || state === "cancelling")
    return <Spinner className="size-3 shrink-0" />;
  return (
    <HugeiconsIcon
      icon={state === "done" ? Tick02Icon : Alert02Icon}
      size={12}
      strokeWidth={2}
      className={cn(
        "shrink-0",
        state === "done" ? "text-emerald-500" : "text-destructive",
      )}
    />
  );
}

function DismissButton({ id, state }: { id: number; state: TaskState }) {
  const label =
    state === "running" || state === "cancelling" ? "取消任务" : "移除";
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={state === "cancelling"}
      onClick={() => dismissTask(id)}
      className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-40"
    >
      <HugeiconsIcon icon={Cancel01Icon} size={10} strokeWidth={2.2} />
    </button>
  );
}

export function TaskBar() {
  const tasks = useTasks((state) => state.tasks);
  const newest = [...tasks].reverse();
  const shown =
    newest.find((task) => task.state === "running") ??
    newest.find((task) => task.state === "cancelling") ??
    newest.find((task) => task.state === "failed") ??
    newest[0];
  if (!shown) return null;
  const line =
    shown.state === "failed"
      ? `${shown.title} 失败`
      : shown.state === "cancelling"
        ? `正在取消 ${shown.title}`
        : [shown.title, shown.detail].filter(Boolean).join("，");
  return (
    <Popover onOpenChange={(open) => !open && clearFinishedTasks()}>
      <div
        className={cn(
          "terax-pill-in flex h-6 min-w-0 max-w-80 items-center rounded-full border bg-accent/50 pr-1 text-[10.5px] font-medium transition-colors hover:bg-accent",
          shown.state === "failed"
            ? "border-destructive/40 text-destructive"
            : "border-border/50 text-foreground/85",
        )}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`后台任务：${line}`}
            className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-full pr-1.5 pl-2.5 focus-visible:outline-2 focus-visible:outline-ring"
          >
            <TaskIcon state={shown.state} />
            <span className="truncate">{line}</span>
            {tasks.length > 1 ? (
              <span className="shrink-0 tabular-nums text-muted-foreground">
                +{tasks.length - 1}
              </span>
            ) : null}
          </button>
        </PopoverTrigger>
        <DismissButton id={shown.id} state={shown.state} />
      </div>
      <PopoverContent align="end" side="top" className="w-88 gap-0 p-1.5">
        <div className="px-2 pt-1 pb-1.5 text-xs font-medium">后台任务</div>
        <ul className="max-h-80 overflow-y-auto">
          {tasks.map((task) => (
            <li key={task.id} className="flex gap-2 px-2 py-1.5 text-[11px]">
              <span className="flex h-4 items-center">
                <TaskIcon state={task.state} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                    {task.title}
                  </span>
                  <span className="shrink-0 text-[10px] text-muted-foreground">
                    {STATE_TEXT[task.state]}
                  </span>
                  <span className="self-center">
                    <DismissButton id={task.id} state={task.state} />
                  </span>
                </div>
                {task.detail ? (
                  <p
                    className={cn(
                      "mt-0.5 select-text whitespace-pre-wrap wrap-anywhere",
                      task.state === "failed"
                        ? "text-destructive"
                        : "text-muted-foreground",
                    )}
                  >
                    {task.detail}
                  </p>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
