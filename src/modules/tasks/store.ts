import { errorMessage } from "@/lib/errorMessage";
import { create } from "zustand";

const DONE_VISIBLE_MS = 4000;

type BackgroundTask = {
  id: number;
  title: string;
  detail: string;
  state: "running" | "cancelling" | "done" | "failed";
};

export const useTasks = create<{ tasks: BackgroundTask[] }>(() => ({
  tasks: [],
}));

let nextId = 1;
const controllers = new Map<number, AbortController>();

const isActive = (task: BackgroundTask) =>
  task.state === "running" || task.state === "cancelling";

function patchTask(id: number, patch: Partial<BackgroundTask>) {
  useTasks.setState(({ tasks }) => ({
    tasks: tasks.map((task) => (task.id === id ? { ...task, ...patch } : task)),
  }));
}

function removeTask(id: number) {
  useTasks.setState(({ tasks }) => ({
    tasks: tasks.filter((task) => task.id !== id),
  }));
}

export function clearFinishedTasks() {
  useTasks.setState(({ tasks }) => ({
    tasks: tasks.filter(isActive),
  }));
}

/** Stop a running task, or drop a finished one from the list. */
export function dismissTask(id: number) {
  const controller = controllers.get(id);
  if (!controller) {
    removeTask(id);
    return;
  }
  patchTask(id, { state: "cancelling" });
  controller.abort();
}

export function hasRunningTasks(): boolean {
  return useTasks.getState().tasks.some(isActive);
}

/**
 * Show `work` in the status bar until it settles, whatever panel or project is
 * on screen. The resolved text becomes the closing line; null drops the task
 * without one. A failure stays listed until the user has looked at it. Once
 * cancelled, whatever `work` throws only means it stopped.
 */
export async function runTask(
  title: string,
  work: (
    report: (detail: string) => void,
    signal: AbortSignal,
  ) => Promise<string | null>,
): Promise<string | null> {
  const id = nextId++;
  const controller = new AbortController();
  controllers.set(id, controller);
  useTasks.setState(({ tasks }) => ({
    tasks: [
      ...tasks.filter((task) => isActive(task) || task.title !== title),
      { id, title, detail: "", state: "running" },
    ],
  }));
  try {
    const result = await work(
      (detail) => patchTask(id, { detail }),
      controller.signal,
    );
    if (result === null) removeTask(id);
    else {
      patchTask(id, { state: "done", detail: result });
      window.setTimeout(() => removeTask(id), DONE_VISIBLE_MS);
    }
    return result;
  } catch (error) {
    if (controller.signal.aborted) {
      removeTask(id);
      return null;
    }
    patchTask(id, { state: "failed", detail: errorMessage(error) });
    throw error;
  } finally {
    controllers.delete(id);
  }
}
