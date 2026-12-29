import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import {
  type InstallGuard,
  RELEASES_URL,
  useUpdater,
} from "@/modules/updater/useUpdater";
import type { AppCloseBlocker } from "@/app/hooks/useAppCloseGuard";
import { openUrl } from "@tauri-apps/plugin-opener";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect } from "react";
import { errorToast } from "@/lib/errorToast";

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function describeBlocker({ dirtyEditors, busyTerminal }: AppCloseBlocker) {
  const reasons = [
    dirtyEditors > 0 && `${dirtyEditors} 个文件还没保存，未保存的改动会丢失`,
    busyTerminal && "有终端任务正在运行，更新会中断它",
  ].filter(Boolean);
  return `${reasons.join("；")}。`;
}

export function UpdaterDialog({ guard }: { guard: InstallGuard }) {
  const { status, check, install, dismiss } = useUpdater({ guard });

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWindow()
      .listen("terax:check-update", () => {
        if (!disposed) void check({ manual: true });
      })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch((error) => errorToast("注册更新监听失败", error));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [check]);

  const open =
    status.kind === "available" ||
    status.kind === "downloading" ||
    status.kind === "ready" ||
    (status.kind === "error" && status.interactive);

  if (!open) return null;

  const available = status.kind === "available" ? status : null;
  const downloading = status.kind === "downloading";
  const ready = status.kind === "ready";

  const progress =
    downloading && status.contentLength
      ? Math.min(100, (status.downloaded / status.contentLength) * 100)
      : null;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o && (status.kind === "available" || status.kind === "error"))
          dismiss();
      }}
    >
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>
            {status.kind === "error"
              ? "更新未完成"
              : ready
                ? "正在安装更新"
                : downloading
                  ? "正在下载更新"
                  : `发现新版本 ${available?.update.version}`}
          </DialogTitle>
          <DialogDescription>
            {status.kind === "error"
              ? status.message
              : ready
                ? "awei-work 会自动关闭，安装完成后重新打开。"
                : downloading
                  ? progress !== null
                    ? `${progress.toFixed(0)}% - ${formatBytes(status.downloaded)}`
                    : formatBytes(status.downloaded)
                  : available?.blocker
                    ? describeBlocker(available.blocker)
                    : "点击更新后会自动下载、安装并重新打开。"}
          </DialogDescription>
        </DialogHeader>

        {downloading && progress !== null && (
          <Progress
            value={progress}
            aria-label="下载进度"
            aria-valuenow={progress}
            aria-valuemin={0}
            aria-valuemax={100}
            className="mt-2"
          />
        )}
        {downloading && progress === null && (
          <Progress
            value={undefined}
            aria-label="正在下载"
            className="mt-2 animate-pulse"
          />
        )}

        <DialogFooter>
          {status.kind === "error" && (
            <>
              <Button variant="ghost" size="sm" onClick={dismiss}>
                关闭
              </Button>
              <Button
                size="sm"
                onClick={() =>
                  void openUrl(RELEASES_URL).catch((error) =>
                    errorToast("打开链接失败", error),
                  )
                }
              >
                打开下载页面
              </Button>
            </>
          )}
          {status.kind === "available" && (
            <>
              <Button variant="ghost" size="sm" onClick={dismiss}>
                稍后
              </Button>
              <Button size="sm" onClick={() => void install()}>
                {available?.blocker ? "仍然更新" : "立即更新"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
