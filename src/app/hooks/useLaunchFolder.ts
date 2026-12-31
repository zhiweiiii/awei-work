import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";
import { errorToast } from "@/lib/errorToast";

type LaunchFolder = { dir: string | null; command: string | null };

/** The app was started again with a folder or command; this window takes it. */
export function useLaunchFolder(
  ready: boolean,
  onOpen: (dir: string | undefined, command: string | null) => void,
) {
  const latest = useRef({ ready, onOpen });
  latest.current = { ready, onOpen };

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<LaunchFolder>("terax:open-folder", ({ payload }) => {
      if (disposed || !latest.current.ready) return;
      latest.current.onOpen(
        payload.dir?.replace(/\\/g, "/") ?? undefined,
        payload.command,
      );
    })
      .then((off) => {
        if (disposed) off();
        else unlisten = off;
      })
      .catch((error) => errorToast("监听打开文件夹失败", error));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
}
