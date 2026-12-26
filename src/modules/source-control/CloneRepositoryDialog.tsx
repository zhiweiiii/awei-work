import { errorToast } from "@/lib/errorToast";
import { native } from "@/lib/native";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { FolderGitTwoIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useId, useRef, useState } from "react";
import { useRepositoryOperation } from "@/modules/source-control/useRepositoryOperation";
import { toast } from "sonner";
import type { CloneOptions } from "./useMultiRepoSourceControl";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultTargetDir: string | null;
  onClone: (
    url: string,
    targetDir: string,
    options?: CloneOptions,
  ) => Promise<void>;
  onCloned: (targetDir: string) => void;
};

export function CloneRepositoryDialog({
  open,
  onOpenChange,
  defaultTargetDir,
  onClone,
  onCloned,
}: Props) {
  const [url, setUrl] = useState("");
  const [targetDir, setTargetDir] = useState("");
  const [shallow, setShallow] = useState(false);
  const [recurseSubmodules, setRecurseSubmodules] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { busy, run, scopeKey } = useRepositoryOperation(
    open,
    defaultTargetDir ?? "",
  );
  const formId = useId();
  const urlInputRef = useRef<HTMLInputElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Reset drafts when the repository or workspace changes.
  useEffect(() => {
    if (!open) return;
    setUrl("");
    setTargetDir(defaultTargetDir ?? "");
    setShallow(false);
    setRecurseSubmodules(false);
    setError(null);
    const timer = setTimeout(() => urlInputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [open, defaultTargetDir, scopeKey]);

  const submit = async () => {
    if (busy) return;
    const trimmedUrl = url.trim();
    const trimmedTarget = targetDir.trim();
    if (!trimmedUrl) {
      setError("请输入仓库地址");
      return;
    }
    if (!trimmedTarget) {
      setError("请输入目标目录");
      return;
    }
    setError(null);
    await run(
      () => onClone(trimmedUrl, trimmedTarget, { shallow, recurseSubmodules }),
      () => {
        toast.success(`已克隆到 ${trimmedTarget}`);
        onCloned(trimmedTarget);
        onOpenChange(false);
      },
      "克隆仓库失败",
      (error) => setError(String(error)),
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-md"
        showCloseButton={!busy}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (busy) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-1.75">
            <HugeiconsIcon
              icon={FolderGitTwoIcon}
              size={16}
              strokeWidth={1.75}
            />
            克隆仓库
          </DialogTitle>
          <DialogDescription>
            把远程仓库克隆到本机目录，完成后自动重新扫描仓库。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <label
              htmlFor={`${formId}-url`}
              className="text-[10.5px] font-medium uppercase tracking-[0.12em] text-muted-foreground/85"
            >
              仓库地址
            </label>
            <Input
              id={`${formId}-url`}
              ref={urlInputRef}
              value={url}
              disabled={busy}
              onChange={(e) => {
                setUrl(e.target.value);
                setError(null);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void submit();
                }
              }}
              className="rounded-lg font-mono text-[11.5px]"
              placeholder="https://github.com/user/repo.git"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label
              htmlFor={`${formId}-target`}
              className="text-[10.5px] font-medium uppercase tracking-[0.12em] text-muted-foreground/85"
            >
              目标目录
            </label>
            <div className="flex items-center gap-1.5">
              <Input
                id={`${formId}-target`}
                value={targetDir}
                disabled={busy}
                onChange={(e) => {
                  setTargetDir(e.target.value);
                  setError(null);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void submit();
                  }
                }}
                className="rounded-lg font-mono text-[11.5px]"
                placeholder="D:\projects\my-repo"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void native
                    .pickFolder(targetDir || null)
                    .then((path) => {
                      if (!path) return;
                      setTargetDir(path);
                      setError(null);
                    })
                    .catch((err) => errorToast("打开文件夹选择窗口失败", err))
                }
              >
                浏览
              </Button>
            </div>
          </div>
          <div className="flex items-center gap-4 text-[11px] text-muted-foreground">
            <label
              htmlFor={`${formId}-shallow`}
              className="flex cursor-pointer items-center gap-1.5"
            >
              <Checkbox
                id={`${formId}-shallow`}
                aria-label="浅克隆"
                checked={shallow}
                disabled={busy}
                onCheckedChange={(checked) => setShallow(checked === true)}
                className="size-3.5"
              />
              浅克隆，只取最新提交
            </label>
            <label
              htmlFor={`${formId}-submodules`}
              className="flex cursor-pointer items-center gap-1.5"
            >
              <Checkbox
                id={`${formId}-submodules`}
                aria-label="包含子模块"
                checked={recurseSubmodules}
                disabled={busy}
                onCheckedChange={(checked) =>
                  setRecurseSubmodules(checked === true)
                }
                className="size-3.5"
              />
              包含子模块
            </label>
          </div>
          {error ? (
            <div className="text-[11px] leading-snug text-destructive">
              {error}
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button disabled={busy} onClick={() => void submit()}>
            {busy ? (
              <>
                <Spinner className="size-3" />
                正在克隆
              </>
            ) : (
              "克隆"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
