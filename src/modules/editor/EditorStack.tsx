import { cn, isMarkdownPath } from "@/lib/utils";
import { MarkdownViewToggle } from "@/modules/markdown";
import type { EditorTab, Tab } from "@/modules/tabs";
import type { SpaceMeta } from "@/modules/spaces/lib/store";
import { useEffect, useRef } from "react";
import { EditorPane, type EditorPaneHandle } from "./EditorPane";
import { MediaPane } from "@/modules/editor/MediaPane";
import { mediaKind } from "@/modules/editor/lib/mediaKind";

type Props = {
  spaces: readonly SpaceMeta[];
  tabs: Tab[];
  activeId: number;
  onDirtyChange: (id: number, dirty: boolean) => void;
  registerHandle: (id: number, handle: EditorPaneHandle | null) => void;
  onCloseTab: (id: number) => void;
  onSetMarkdownView: (id: number, mode: "rendered" | "raw") => void;
};

export function EditorStack({
  spaces,
  tabs,
  activeId,
  onDirtyChange,
  registerHandle,
  onCloseTab,
  onSetMarkdownView,
}: Props) {
  // Keep buffers mounted until explicitly closed or evicted by the window bar.
  const open = tabs.filter(
    (t): t is EditorTab => t.kind === "editor" && !t.cold,
  );
  const editors = open;

  // Stable per-tab callbacks. Inline arrows in `ref` and `onDirtyChange`
  // change identity every render, which makes React detach+reattach the ref
  // callback and re-invoke `onDirtyChange`, triggering setState loops in
  // the parent. Memoizing per id keeps each callback's identity stable.
  const registerRef = useRef(registerHandle);
  const dirtyRef = useRef(onDirtyChange);
  const closeRef = useRef(onCloseTab);

  useEffect(() => {
    registerRef.current = registerHandle;
  }, [registerHandle]);
  useEffect(() => {
    dirtyRef.current = onDirtyChange;
  }, [onDirtyChange]);
  useEffect(() => {
    closeRef.current = onCloseTab;
  }, [onCloseTab]);

  const refCallbacks = useRef(
    new Map<number, (h: EditorPaneHandle | null) => void>(),
  );
  const dirtyCallbacks = useRef(new Map<number, (dirty: boolean) => void>());
  const closeCallbacks = useRef(new Map<number, () => void>());

  const getRefCallback = (id: number) => {
    let cb = refCallbacks.current.get(id);
    if (!cb) {
      cb = (h: EditorPaneHandle | null) => registerRef.current(id, h);
      refCallbacks.current.set(id, cb);
    }
    return cb;
  };
  const getDirtyCallback = (id: number) => {
    let cb = dirtyCallbacks.current.get(id);
    if (!cb) {
      cb = (dirty: boolean) => dirtyRef.current(id, dirty);
      dirtyCallbacks.current.set(id, cb);
    }
    return cb;
  };
  const getCloseCallback = (id: number) => {
    let cb = closeCallbacks.current.get(id);
    if (!cb) {
      cb = () => closeRef.current(id);
      closeCallbacks.current.set(id, cb);
    }
    return cb;
  };

  // Drop callback entries for closed tabs to avoid unbounded growth. Keyed on
  // the open set, not the mounted one, so an evicted tab keeps its stable
  // callback identities for when it remounts.
  useEffect(() => {
    const live = new Set(open.map((t) => t.id));
    for (const id of refCallbacks.current.keys()) {
      if (!live.has(id)) refCallbacks.current.delete(id);
    }
    for (const id of dirtyCallbacks.current.keys()) {
      if (!live.has(id)) dirtyCallbacks.current.delete(id);
    }
    for (const id of closeCallbacks.current.keys()) {
      if (!live.has(id)) closeCallbacks.current.delete(id);
    }
  }, [open]);

  if (editors.length === 0) return null;
  return (
    <div className="relative h-full w-full">
      {editors.map((t) => {
        const space = spaces.find((item) => item.id === t.spaceId);
        if (!space) return null;
        const visible = t.id === activeId;
        const kind = mediaKind(t.path);
        return (
          <div
            key={t.id}
            className={cn(
              "absolute inset-0",
              !visible && "invisible pointer-events-none",
            )}
            aria-hidden={!visible}
          >
            <div className="relative h-full overflow-hidden bg-background">
              {isMarkdownPath(t.path) && (
                <MarkdownViewToggle
                  mode="raw"
                  onChange={(mode) => onSetMarkdownView(t.id, mode)}
                  renderedDisabled={t.dirty}
                  renderedHint="保存后预览"
                />
              )}
              {kind ? (
                <MediaPane
                  path={t.path}
                  workspace={space.env}
                  kind={kind}
                  visible={visible}
                />
              ) : (
                <EditorPane
                  workspace={space.env}
                  ref={getRefCallback(t.id)}
                  path={t.path}
                  overrideLanguage={t.overrideLanguage}
                  onDirtyChange={getDirtyCallback(t.id)}
                  onClose={getCloseCallback(t.id)}
                />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
