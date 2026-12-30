import "./pet.css";

import { emitTo, listen } from "@tauri-apps/api/event";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { useEffect, useMemo, useState } from "react";
import { embeddedStyles } from "./petLayout";
import {
  PET_ACTION_EVENT,
  PET_VIEW_EVENT,
  type PetAction,
  PetView,
  type PetViewState,
} from "./PetView";
import { usePetDocked } from "./window";

function send(action: PetAction) {
  void emitTo("pet", PET_ACTION_EVENT, action);
}

/** The pet inside the main window while the app is in front. Its state stays in
 *  the pet window, so nothing is lost when it moves back to the desktop. */
export function EmbeddedPet() {
  return usePetDocked() ? <DockedPet /> : null;
}

function DockedPet() {
  const size = usePreferencesStore((s) => s.petSize);
  const styles = useMemo(() => embeddedStyles(size / 100), [size]);
  const [view, setView] = useState<PetViewState | null>(null);
  useEffect(() => {
    let alive = true;
    let release: (() => void) | undefined;
    void listen<PetViewState>(PET_VIEW_EVENT, ({ payload }) => {
      if (alive) setView(payload);
    })
      .then((off) => {
        if (!alive) return off();
        release = off;
        send({ type: "sync" });
      })
      .catch((error) => console.warn("pet view listener failed:", error));
    return () => {
      alive = false;
      release?.();
    };
  }, []);
  return view ? (
    <PetView
      box={styles.box}
      view={view}
      iconStyle={styles.icon}
      noticeStyle={styles.notice}
      onAction={send}
    />
  ) : null;
}
