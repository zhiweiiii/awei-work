import { errorToast } from "@/lib/errorToast";
import type { Side } from "@/modules/ssh/api";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { type RefObject, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export type TransferSource = { directory: string; names: string[] };
/** `folder` is a directory entry of the destination listing, null for the listing itself. */
export type FileDrop = {
  from: Side;
  sources: TransferSource[];
  folder: string | null;
};

type Props = {
  rootRef: RefObject<HTMLElement | null>;
  blocked: boolean;
  directories: Record<Side, string | null>;
  selected: Record<Side, ReadonlySet<string>>;
  onDrop: (drop: FileDrop) => void;
};
type Target = { element: HTMLElement; folder: string | null };

const THRESHOLD = 5;

export function groupByDirectory(paths: string[]): TransferSource[] {
  const groups = new Map<string, string[]>();
  for (const path of paths) {
    const cut = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/")) + 1;
    const name = path.slice(cut);
    if (!name) throw new Error("不能传输整个磁盘，请选择文件或文件夹");
    const directory = path.slice(0, cut);
    const names = groups.get(directory);
    if (names) names.push(name);
    else groups.set(directory, [name]);
  }
  return [...groups].map(([directory, names]) => ({ directory, names }));
}

// Pointer-based because Tauri's native file drop disables HTML5 drag events.
// Highlight and ghost position are written to the DOM directly: a listing can
// hold 10000 rows, so moving the pointer must not re-render them.
export function SshFileDrag(props: Props) {
  const [label, setLabel] = useState<string | null>(null);
  const ghost = useRef<HTMLDivElement | null>(null);
  const point = useRef({ x: 0, y: 0 });
  const latest = useRef(props);
  latest.current = props;
  const { rootRef } = props;

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let highlighted: HTMLElement | null = null;
    let stopPointer: (() => void) | null = null;

    const targetAt = (x: number, y: number, from: Side): Target | null => {
      const { blocked, directories } = latest.current;
      const to = from === "local" ? "remote" : "local";
      if (blocked || !directories[to]) return null;
      const hit = document.elementFromPoint(x, y);
      const pane = hit?.closest<HTMLElement>("[data-ssh-side]");
      if (!hit || !pane || !root.contains(pane) || pane.dataset.sshSide !== to)
        return null;
      const row = hit.closest<HTMLElement>("[data-ssh-folder]");
      return row
        ? { element: row, folder: row.dataset.sshEntry ?? null }
        : { element: pane, folder: null };
    };
    const highlight = (element: HTMLElement | null) => {
      if (element === highlighted) return;
      highlighted?.removeAttribute("data-ssh-drop-target");
      element?.setAttribute("data-ssh-drop-target", "");
      highlighted = element;
    };
    const show = (x: number, y: number, from: Side, what: string) => {
      point.current = { x, y };
      if (ghost.current)
        ghost.current.style.transform = `translate(${x + 14}px, ${y + 10}px)`;
      const target = targetAt(x, y, from);
      highlight(target?.element ?? null);
      const action = from === "local" ? "上传" : "下载";
      setLabel(
        target
          ? `${action} ${what}${target.folder ? ` 到 ${target.folder}/` : ""}`
          : what,
      );
    };
    const clear = () => {
      highlight(null);
      setLabel(null);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || stopPointer || latest.current.blocked) return;
      const hit = event.target as Element;
      if (hit.closest("input")) return;
      const row = hit.closest<HTMLElement>("[data-ssh-draggable]");
      const from = row?.closest<HTMLElement>("[data-ssh-side]")?.dataset
        .sshSide as Side | undefined;
      const name = row?.dataset.sshEntry;
      if (!from || name === undefined) return;
      const directory = latest.current.directories[from];
      if (!directory) return;
      const selected = latest.current.selected[from];
      const names = selected.has(name) ? [...selected] : [name];
      const what = names.length > 1 ? `${names.length} 项` : name;
      const { pointerId, clientX, clientY } = event;
      const userSelect = document.body.style.userSelect;
      let active = false;

      const move = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        if (!active) {
          if (
            Math.hypot(ev.clientX - clientX, ev.clientY - clientY) < THRESHOLD
          )
            return;
          active = true;
          document.body.style.userSelect = "none";
        }
        show(ev.clientX, ev.clientY, from, what);
      };
      const stop = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("keydown", key, true);
        stopPointer = null;
        if (!active) return;
        document.body.style.userSelect = userSelect;
        clear();
      };
      const up = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        const target = active ? targetAt(ev.clientX, ev.clientY, from) : null;
        if (active) {
          // The click that ends a drag must not toggle the row's selection.
          const swallow = (click: MouseEvent) => {
            click.preventDefault();
            click.stopPropagation();
          };
          window.addEventListener("click", swallow, true);
          setTimeout(() => window.removeEventListener("click", swallow, true));
        }
        stop();
        if (target)
          latest.current.onDrop({
            from,
            sources: [{ directory, names }],
            folder: target.folder,
          });
      };
      const cancel = (ev: PointerEvent) => {
        if (ev.pointerId === pointerId) stop();
      };
      const key = (ev: KeyboardEvent) => {
        if (!active || ev.key !== "Escape") return;
        ev.preventDefault();
        ev.stopPropagation();
        stop();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("keydown", key, true);
      stopPointer = stop;
    };
    root.addEventListener("pointerdown", onPointerDown);

    let disposed = false;
    let unlisten: (() => void) | null = null;
    let what = "";
    void getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (disposed) return;
        if (payload.type === "leave") {
          clear();
          return;
        }
        const x = payload.position.x / (window.devicePixelRatio || 1);
        const y = payload.position.y / (window.devicePixelRatio || 1);
        if (payload.type === "enter")
          what =
            payload.paths.length > 1
              ? `${payload.paths.length} 项`
              : (payload.paths[0]?.split(/[\\/]/).pop() ?? "");
        const target = targetAt(x, y, "local");
        if (payload.type !== "drop") {
          if (target) show(x, y, "local", what);
          else clear();
          return;
        }
        clear();
        if (!target || !payload.paths.length) return;
        try {
          latest.current.onDrop({
            from: "local",
            sources: groupByDirectory(payload.paths),
            folder: target.folder,
          });
        } catch (error) {
          errorToast("无法上传", error);
        }
      })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch((error: unknown) => errorToast("无法接收拖入的文件", error));

    return () => {
      disposed = true;
      unlisten?.();
      root.removeEventListener("pointerdown", onPointerDown);
      stopPointer?.();
      highlight(null);
    };
  }, [rootRef]);

  if (label === null) return null;
  return createPortal(
    <div
      ref={(element) => {
        ghost.current = element;
        if (element)
          element.style.transform = `translate(${point.current.x + 14}px, ${point.current.y + 10}px)`;
      }}
      className="pointer-events-none fixed top-0 left-0 z-50 max-w-72 truncate rounded-lg border border-border bg-popover px-2.5 py-1 text-xs text-popover-foreground shadow-lg"
    >
      {label}
    </div>,
    document.body,
  );
}
