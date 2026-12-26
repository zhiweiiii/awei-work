import { usePreferencesStore } from "@/modules/settings/preferences";
import { useAgentActivityStore } from "@/modules/terminal";
import { getCurrentWindow, UserAttentionType } from "@tauri-apps/api/window";
import { useEffect } from "react";

/** Flashes the taskbar button when an agent stops needing the machine and
 *  starts needing the user while the window is in the background. */
export function useAgentAlert(): void {
  useEffect(
    () =>
      useAgentActivityStore.subscribe(({ phases }, previous) => {
        if (phases === previous.phases || document.hasFocus()) return;
        if (!usePreferencesStore.getState().taskbarAlert) return;
        const alert = Object.entries(phases).some(
          ([id, phase]) =>
            (phase === "attention" || phase === "finished") &&
            previous.phases[Number(id)] !== phase,
        );
        if (!alert) return;
        void getCurrentWindow()
          .requestUserAttention(UserAttentionType.Informational)
          .catch((error) =>
            console.warn("[awei-work] taskbar alert failed:", error),
          );
      }),
    [],
  );
}
