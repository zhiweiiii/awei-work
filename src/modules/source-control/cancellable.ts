import { native } from "@/lib/native";

const RETRY_MS = 300;

export function assertNotCancelled(signal: AbortSignal | undefined) {
  if (signal?.aborted) throw new Error("已取消");
}

/** Run one git step, killing its process when the task is cancelled. */
export async function cancellable<T>(
  signal: AbortSignal | undefined,
  repoRoot: string,
  command: "commit" | "fetch" | "push",
  start: () => Promise<T>,
): Promise<T> {
  assertNotCancelled(signal);
  let timer = 0;
  const kill = () => void native.gitCancel(repoRoot, command).catch(() => {});
  // The step looks things up before it reaches the command itself, so one kill
  // could come too early and miss it.
  const onAbort = () => {
    kill();
    timer = window.setInterval(kill, RETRY_MS);
  };
  signal?.addEventListener("abort", onAbort);
  try {
    return await start();
  } finally {
    signal?.removeEventListener("abort", onAbort);
    window.clearInterval(timer);
  }
}
