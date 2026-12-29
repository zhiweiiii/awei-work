import "./pet.css";

import { emitTo, listen } from "@tauri-apps/api/event";
import { type CSSProperties, useEffect, useState } from "react";
import {
  PET_ACTION_EVENT,
  PET_VIEW_EVENT,
  type PetAction,
  PetView,
  type PetViewState,
} from "./PetView";
import { usePetDocked } from "./window";

const ICON_STYLE: CSSProperties = { inset: 0 };
const NOTICE_STYLE = {
  right: 0,
  bottom: 88,
  width: 312,
  maxHeight: 98,
  "--pet-tail-left": "275px",
  "--pet-bubble-height": "98px",
} as CSSProperties;

function send(action: PetAction) {
  void emitTo("pet", PET_ACTION_EVENT, action);
}

/** The pet inside the main window while the app is in front. Its state stays in
 *  the pet window, so nothing is lost when it moves back to the desktop. */
export function EmbeddedPet() {
  return usePetDocked() ? <DockedPet /> : null;
}

function DockedPet() {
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
      embedded
      view={view}
      iconStyle={ICON_STYLE}
      noticeStyle={NOTICE_STYLE}
      onAction={send}
    />
  ) : null;
}
