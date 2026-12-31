import type { Tab } from "@/modules/tabs";
import { useEffect, useRef } from "react";

const IDLE_MS = 5 * 60_000;
const CHECK_MS = 30_000;

/** Windows restored but not opened yet are cold: nothing is mounted for them. */
function canCloseIdle(
  tab: Tab,
  _tabs: readonly Tab[],
  activeId: number,
): boolean {
  return (
    tab.kind !== "terminal" &&
    tab.id !== activeId &&
    !tab.cold &&
    !(tab.kind === "editor" && tab.dirty)
  );
}

/** Closes project windows left in the background, which otherwise stay mounted. */
export function useIdleWindows(
  tabs: readonly Tab[],
  activeId: number,
  close: (id: number, canClose: typeof canCloseIdle) => void,
): void {
  const hiddenSince = useRef(new Map<number, number>());
  useEffect(() => {
    const previous = hiddenSince.current;
    const now = Date.now();
    hiddenSince.current = new Map(
      tabs
        .filter((tab) => canCloseIdle(tab, tabs, activeId))
        .map((tab) => [tab.id, previous.get(tab.id) ?? now]),
    );
  }, [tabs, activeId]);
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      for (const [id, since] of [...hiddenSince.current])
        if (now - since >= IDLE_MS) close(id, canCloseIdle);
    }, CHECK_MS);
    return () => clearInterval(timer);
  }, [close]);
}
