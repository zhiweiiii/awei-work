import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { Menu } from "@tauri-apps/api/menu";
import { getCurrentWindow, Window } from "@tauri-apps/api/window";
import {
  type PointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { labelOf, type PetSession, phaseLabel } from "./agents";
import {
  PET_ACTION_EVENT,
  PET_VIEW_EVENT,
  type PetAction,
  PetView,
  type PetViewState,
} from "./PetView";
import { indicatorLabel, projectIndicators } from "./projectIndicators";
import { usePetBubble } from "./usePetBubble";
import { usePetDismiss } from "./usePetDismiss";
import { usePetNotice } from "./usePetNotice";
import { usePetReminder } from "./usePetReminder";
import { usePetSessions } from "./usePetSessions";
import { usePetDocked, usePetVisibility } from "./window";

export function PetApp() {
  const { visible, epoch } = usePetVisibility();
  const docked = usePetDocked();
  const scope = useMemo(() => ({ visible, epoch }), [visible, epoch]);
  const latestScope = useRef(scope);
  latestScope.current = scope;
  const roster = usePetSessions(visible, epoch);
  const agents = useMemo(
    () =>
      (roster.ready ? roster.sessions : []).filter(
        (session) => session.agent && session.runId !== null,
      ),
    [roster.ready, roster.sessions],
  );
  const notice = usePetNotice(
    visible,
    epoch,
    roster.notices,
    agents,
    roster.contextPending,
  );
  const reminder = usePetReminder(visible);
  const [error, setError] = useState<{
    scope: typeof scope;
    text: string;
  } | null>(null);
  const actionError = error?.scope === scope ? error.text : null;
  const bubble = usePetBubble(
    visible,
    epoch,
    !!actionError || !!reminder.shown || !!notice.session,
  );
  const dragGate = useRef(false);
  const revealGate = useRef(false);
  const menuGate = useRef(false);
  const closeGate = useRef(false);
  const [revealing, setRevealing] = useState(false);
  const projects = projectIndicators(agents, new Set(roster.unread));
  const phase = projects.some((project) => project.status === "attention")
    ? "attention"
    : agents.some((session) => session.phase === "working")
      ? "working"
      : "idle";
  const dismiss = () => {
    setError(null);
    notice.dismissAll();
    void reminder.dismiss();
  };
  const checkFocus = usePetDismiss(
    visible,
    epoch,
    bubble.notification,
    () => docked || menuGate.current || dragGate.current,
    dismiss,
  );
  const fail = (text: string) => {
    if (latestScope.current === scope) setError({ scope, text });
  };
  const reveal = async (session: PetSession | null = null) => {
    if (!visible || latestScope.current !== scope || revealGate.current) return;
    revealGate.current = true;
    setRevealing(true);
    try {
      await invoke("pet_reveal", {
        leafId: session?.leafId ?? null,
        ptyId: session?.ptyId ?? null,
        runId: session?.runId ?? null,
      });
      if (latestScope.current !== scope) return;
      setError(null);
      notice.dismissAll();
      roster.refresh();
    } catch {
      fail(
        session
          ? "无法打开对应对话，会话可能已结束，请刷新后重试。"
          : "无法打开主窗口，请重试。",
      );
    } finally {
      revealGate.current = false;
      setRevealing(false);
    }
  };
  const activate = () => {
    if (actionError) setError(null);
    else if (reminder.shown) void reminder.dismiss();
    else if (docked && !notice.session) void contextMenu(projects.length > 0);
    else void reveal(notice.session);
  };
  const startDrag = useCallback(
    async (event: PointerEvent<HTMLButtonElement>) => {
      if ((event.buttons & 1) === 0 || !event.isPrimary || dragGate.current)
        return;
      event.preventDefault();
      event.stopPropagation();
      dragGate.current = true;
      try {
        await getCurrentWindow().startDragging();
      } catch {
        if (latestScope.current === scope)
          setError({ scope, text: "拖动失败，请重试。" });
      } finally {
        dragGate.current = false;
        bubble.reposition();
        void checkFocus();
      }
    },
    [scope, bubble.reposition, checkFocus],
  );
  const contextMenu = async (projectsOnly = false) => {
    if (menuGate.current || !visible) return;
    menuGate.current = true;
    let menu: Menu | undefined;
    const menuLabel = (session: PetSession) =>
      labelOf(session)
        .replace(/[\t\r\n]/g, " ")
        .replace(/&/g, "&&");
    try {
      menu = await Menu.new({
        items: projectsOnly
          ? projects.map((project, index) => ({
              id: `awei-work:pet:status:${index}`,
              text: `${menuLabel(project.session)} · ${indicatorLabel(project)}`,
              checked: project.session.active,
              enabled: !revealing && !roster.error && !roster.contextPending,
              action: () => void reveal(project.session),
            }))
          : [
              ...(docked
                ? []
                : [
                    {
                      id: "awei-work:pet:terminal",
                      text: "打开终端",
                      action: () => void reveal(),
                    },
                  ]),
              {
                id: "awei-work:pet:projects",
                text: "打开对话",
                enabled:
                  agents.length > 0 &&
                  !revealing &&
                  !roster.error &&
                  !roster.contextPending,
                items: agents.map((session, index) => ({
                  id: `awei-work:pet:project:${index}`,
                  text:
                    menuLabel(session) +
                    " · " +
                    (session.awaitingChoice
                      ? "等待选择"
                      : session.phase === "working" ||
                          session.phase === "attention"
                        ? phaseLabel(session.phase)
                        : session.agent),
                  checked: session.active,
                  action: () => void reveal(session),
                })),
              },
              { item: "Separator" },
              {
                id: "awei-work:pet:hide",
                text: "隐藏宠物",
                action: () => {
                  if (closeGate.current) return;
                  closeGate.current = true;
                  void invoke("close_pet_window")
                    .catch(() => fail("隐藏失败，请重试。"))
                    .finally(() => {
                      closeGate.current = false;
                    });
                },
              },
            ],
      });
      if (latestScope.current === scope) setError(null);
      const owner = docked ? await Window.getByLabel("main") : null;
      await menu.popup(undefined, owner ?? undefined);
    } catch {
      fail("无法打开菜单，请重试。");
    } finally {
      try {
        await menu?.close();
      } catch {}
      menuGate.current = false;
      void checkFocus();
    }
  };
  const view: PetViewState = {
    phase,
    projects,
    pending: revealing,
    dotsPending: revealing || roster.contextPending,
    stale: !!roster.error,
    label:
      actionError || reminder.shown
        ? "关闭提醒"
        : notice.session
          ? "打开对应对话"
          : docked
            ? "打开项目菜单"
            : "打开主窗口",
    bubble: actionError
      ? { kind: "error", sentence: actionError, pending: false }
      : reminder.shown
        ? {
            kind: "reminder",
            sentence: reminder.shown.text,
            pending: reminder.pending,
          }
        : notice.session
          ? { kind: "notice", sentence: notice.sentence, pending: revealing }
          : null,
  };
  const act = (action: PetAction) => {
    switch (action.type) {
      case "sync":
        void emitTo("main", PET_VIEW_EVENT, view);
        break;
      case "activate":
        activate();
        break;
      case "open":
        if (action.kind === "error") setError(null);
        else if (action.kind === "reminder") void reminder.dismiss();
        else if (notice.session) void reveal(notice.session);
        break;
      case "close":
        if (action.kind === "error") setError(null);
        else if (action.kind === "reminder") void reminder.dismiss();
        else notice.dismiss();
        break;
      case "pause":
        if (action.kind === "reminder") reminder.setPaused(action.paused);
        else if (action.kind === "notice") notice.setPaused(action.paused);
        break;
      case "select": {
        const project = projects.find((item) => item.key === action.key);
        if (project) void reveal(project.session);
        break;
      }
      case "menu":
        void contextMenu(action.projectsOnly);
        break;
      case "dismiss":
        dismiss();
        break;
    }
  };
  const latestAct = useRef(act);
  latestAct.current = act;
  const send = useCallback(
    (action: PetAction) => latestAct.current(action),
    [],
  );
  useEffect(() => {
    let alive = true;
    let release: (() => void) | undefined;
    void listen<PetAction>(PET_ACTION_EVENT, ({ payload }) => {
      if (alive) latestAct.current(payload);
    })
      .then((off) => {
        if (alive) release = off;
        else off();
      })
      .catch((error) => console.warn("pet action listener failed:", error));
    return () => {
      alive = false;
      release?.();
    };
  }, []);
  const snapshot = JSON.stringify(view);
  useEffect(() => {
    if (docked && snapshot) latestAct.current({ type: "sync" });
  }, [docked, snapshot]);
  if (docked) return null;
  return (
    <PetView
      view={bubble.notification ? view : { ...view, bubble: null }}
      below={bubble.styles.below}
      iconStyle={bubble.styles.icon}
      noticeStyle={bubble.styles.notice}
      onAction={send}
      onDrag={(event) => void startDrag(event)}
    />
  );
}
