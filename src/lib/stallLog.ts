import { warn } from "@tauri-apps/plugin-log";

const STALL_MS = 700;

type ScriptTiming = PerformanceEntry & {
  invoker: string;
  invokerType: string;
  sourceURL: string;
  sourceFunctionName: string;
  sourceCharPosition: number;
  forcedStyleAndLayoutDuration: number;
};

type LongFrame = PerformanceEntry & {
  renderStart: number;
  styleAndLayoutStart: number;
  scripts: ScriptTiming[];
};

function fileName(url: string): string {
  return url.split(/[?#]/, 1)[0].split("/").pop() ?? "";
}

function describe(frame: LongFrame): string {
  const end = frame.startTime + frame.duration;
  const since = (start: number) => (start ? Math.round(end - start) : 0);
  const heap = (
    performance as Performance & { memory?: { usedJSHeapSize: number } }
  ).memory?.usedJSHeapSize;
  const scripts = [...frame.scripts]
    .sort((a, b) => b.duration - a.duration)
    .slice(0, 4)
    .map((script) => {
      const invoker =
        script.invokerType === "classic-script" ||
        script.invokerType === "module-script"
          ? fileName(script.invoker)
          : script.invoker;
      return `${Math.round(script.duration)}ms ${script.invokerType} ${invoker} ${script.sourceFunctionName || "?"} ${fileName(script.sourceURL)}:${script.sourceCharPosition} layout=${Math.round(script.forcedStyleAndLayoutDuration)}ms`;
    });
  return [
    `[stall] ${Math.round(frame.duration)}ms`,
    `render=${since(frame.renderStart)}ms`,
    `style=${since(frame.styleAndLayoutStart)}ms`,
    `heap=${Math.round((heap ?? 0) / 1048576)}MB`,
    `nodes=${document.getElementsByTagName("*").length}`,
    ...scripts,
  ].join(" | ");
}

/** Names what held the UI thread in the app log. Script positions only, no content. */
export function logStalls(): void {
  if (
    !PerformanceObserver.supportedEntryTypes.includes("long-animation-frame")
  )
    return;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.duration >= STALL_MS)
        void warn(describe(entry as LongFrame)).catch(() => {});
    }
  }).observe({ type: "long-animation-frame" });
}
