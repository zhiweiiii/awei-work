import type { AppCloseBlocker } from "@/app/hooks/useAppCloseGuard";
import { getVersion } from "@tauri-apps/api/app";
import { Channel, invoke } from "@tauri-apps/api/core";
import { emitTo } from "@tauri-apps/api/event";
import { Window } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState } from "react";

const REPOSITORY = "zhiweiiii/awei-work";
export const RELEASES_URL = `https://github.com/${REPOSITORY}/releases/latest`;

export type AvailableUpdate = { version: string; sha256: string };

export type InstallGuard = {
  findBlocker: () => Promise<AppCloseBlocker | null>;
  prepare: () => Promise<void>;
};

function versionParts(value: string): number[] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value);
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}

function compareVersions(a: number[], b: number[]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

async function findUpdate(): Promise<AvailableUpdate | null> {
  const response = await fetch(
    `https://api.github.com/repos/${REPOSITORY}/releases?per_page=20`,
    {
      signal: AbortSignal.timeout(15_000),
      headers: { Accept: "application/vnd.github+json" },
    },
  );
  if (!response.ok) throw new Error(`更新服务返回 ${response.status}`);
  const releases: unknown = await response.json();
  if (!Array.isArray(releases)) throw new Error("更新服务返回了无效数据");
  const current = versionParts(await getVersion());
  if (!current) throw new Error("无法读取当前版本号");
  const candidates = releases.flatMap((release) => {
    if (!release || typeof release !== "object") return [];
    const { tag_name: tag, draft, prerelease, assets } = release;
    if (
      draft ||
      prerelease ||
      typeof tag !== "string" ||
      !Array.isArray(assets)
    )
      return [];
    const parts = versionParts(tag);
    if (!parts) return [];
    const version = parts.join(".");
    const digest = assets.find(
      (asset) =>
        asset?.name === `awei-work_${version}_x64-setup.exe` &&
        asset.state === "uploaded",
    )?.digest;
    const sha256 =
      typeof digest === "string"
        ? /^sha256:([0-9a-f]{64})$/i.exec(digest)?.[1]
        : undefined;
    return sha256 ? [{ parts, version, sha256 }] : [];
  });
  candidates.sort((a, b) => compareVersions(b.parts, a.parts));
  const latest = candidates[0];
  if (!latest) throw new Error("暂时没有可用的 Windows 安装包");
  return compareVersions(latest.parts, current) > 0
    ? { version: latest.version, sha256: latest.sha256 }
    : null;
}

export type UpdaterStatus =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "uptodate" }
  | {
      kind: "available";
      update: AvailableUpdate;
      blocker: AppCloseBlocker | null;
    }
  | { kind: "downloading"; downloaded: number; contentLength: number | null }
  | { kind: "ready" }
  | { kind: "error"; message: string; interactive: boolean };

interface HookOptions {
  /** When false, the hook does not run an automatic check on mount. */
  autoCheck?: boolean;
  /** Only the main window can install; others hand the request over to it. */
  guard?: InstallGuard;
}

export function useUpdater({ autoCheck = true, guard }: HookOptions = {}) {
  const [status, setStatus] = useState<UpdaterStatus>({ kind: "idle" });
  const stateRef = useRef(status);
  stateRef.current = status;
  const guardRef = useRef(guard);
  guardRef.current = guard;
  const generation = useRef(0);
  const busyRef = useRef(false);

  const publish = useCallback((next: UpdaterStatus) => {
    stateRef.current = next;
    setStatus(next);
  }, []);

  useEffect(
    () => () => {
      generation.current++;
      busyRef.current = false;
    },
    [],
  );

  const check = useCallback(
    async ({ manual = false }: { manual?: boolean } = {}) => {
      if (busyRef.current) return;
      busyRef.current = true;
      const request = ++generation.current;
      const current = () => generation.current === request;
      publish({ kind: "checking" });
      try {
        const update = await findUpdate();
        if (!current()) return;
        publish(
          update
            ? { kind: "available", update, blocker: null }
            : { kind: "uptodate" },
        );
      } catch (error) {
        if (current())
          publish({
            kind: "error",
            message: String(error),
            interactive: manual,
          });
      } finally {
        if (current()) busyRef.current = false;
      }
    },
    [publish],
  );

  const install = useCallback(async () => {
    const status = stateRef.current;
    if (busyRef.current || status.kind !== "available") return;
    const { update, blocker: acknowledged } = status;
    busyRef.current = true;
    const request = ++generation.current;
    const current = () => generation.current === request;
    try {
      const guard = guardRef.current;
      if (!guard) {
        const mainWindow = await Window.getByLabel("main");
        if (!mainWindow) throw new Error("主窗口不可用，请稍后重试");
        await mainWindow.show();
        await mainWindow.setFocus();
        await emitTo("main", "terax:check-update");
        if (current()) publish({ kind: "idle" });
        return;
      }
      if (!acknowledged) {
        const blocker = await guard.findBlocker();
        if (!current()) return;
        if (blocker) {
          publish({ kind: "available", update, blocker });
          return;
        }
      }
      publish({ kind: "downloading", downloaded: 0, contentLength: null });
      const onProgress = new Channel<{
        downloaded: number;
        total: number | null;
      }>();
      onProgress.onmessage = ({ downloaded, total }) => {
        if (current() && stateRef.current.kind === "downloading")
          publish({ kind: "downloading", downloaded, contentLength: total });
      };
      await invoke("update_download", { version: update.version, onProgress });
      if (!current()) return;
      publish({ kind: "ready" });
      await guard.prepare();
      if (!current()) return;
      await invoke("update_install", update);
    } catch (error) {
      if (current())
        publish({ kind: "error", message: String(error), interactive: true });
    } finally {
      if (current()) busyRef.current = false;
    }
  }, [publish]);

  const dismiss = useCallback(() => {
    if (busyRef.current) return;
    generation.current++;
    publish({ kind: "idle" });
  }, [publish]);

  useEffect(() => {
    if (autoCheck) void check();
  }, [autoCheck, check]);

  return { status, check, install, dismiss };
}
