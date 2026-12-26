import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type { AppCloseBlocker } from "@/app/hooks/useAppCloseGuard";
import type { GroupDeleteBlocker } from "@/app/hooks/useGroupDeleteGuard";
import type { Tab } from "@/modules/tabs";

type Props = {
  tabs: Tab[];
  pendingGroupDelete: GroupDeleteBlocker | null;
  onCancelGroupDelete: () => void;
  onConfirmGroupDelete: () => void;
  pendingCloseTab: number | null;
  onCancelClose: () => void;
  onConfirmClose: () => void;
  pendingTerminalCloseTab: number | null;
  onCancelTerminalClose: () => void;
  onConfirmTerminalClose: () => void;
  pendingDeleteTabs: number[] | null;
  onCancelDeleteClose: () => void;
  onConfirmDeleteClose: () => void;
  pendingAppClose: AppCloseBlocker | null;
  onCancelAppClose: () => void;
  onConfirmAppClose: () => void;
};

function appCloseMessage(blocker: AppCloseBlocker): string {
  const dirty = `${blocker.dirtyEditors} 个文件有未保存的修改`;
  if (blocker.dirtyEditors > 0 && blocker.busyTerminal) {
    return `还有进程在运行，且${dirty}。退出会终止进程并丢弃修改。`;
  }
  if (blocker.dirtyEditors > 0) {
    return `${dirty}，退出后会丢失。`;
  }
  return "终端里还有进程在运行，退出后会被终止。";
}

/** Confirmation dialogs for closing dirty editors and terminals with live processes. */
export function CloseDialogs({
  tabs,
  pendingGroupDelete,
  onCancelGroupDelete,
  onConfirmGroupDelete,
  pendingCloseTab,
  onCancelClose,
  onConfirmClose,
  pendingTerminalCloseTab,
  onCancelTerminalClose,
  onConfirmTerminalClose,
  pendingDeleteTabs,
  onCancelDeleteClose,
  onConfirmDeleteClose,
  pendingAppClose,
  onCancelAppClose,
  onConfirmAppClose,
}: Props) {
  return (
    <>
      <AlertDialog
        open={pendingGroupDelete !== null}
        onOpenChange={(open) => !open && onCancelGroupDelete()}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除分组？</AlertDialogTitle>
            <AlertDialogDescription>
              删除“{pendingGroupDelete?.name}
              ”会关闭其中的项目，丢弃未保存的修改并终止运行中的进程。磁盘上的项目文件不会删除。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={onCancelGroupDelete}>
              取消
            </AlertDialogCancel>
            <AlertDialogAction onClick={onConfirmGroupDelete}>
              仍然删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pendingCloseTab !== null}
        onOpenChange={(open) => !open && onCancelClose()}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>有未保存的修改</AlertDialogTitle>
            <AlertDialogDescription>
              {tabs.find((t) => t.id === pendingCloseTab)?.title
                ? `"${
                    tabs.find((t) => t.id === pendingCloseTab)?.title
                  }" has unsaved changes. Close anyway?`
                : "此文件有未保存的修改，仍然关闭吗？"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={onCancelClose}>取消</AlertDialogCancel>
            <AlertDialogAction onClick={onConfirmClose}>
              仍然关闭
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pendingTerminalCloseTab !== null}
        onOpenChange={(open) => !open && onCancelTerminalClose()}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>关闭终端？</AlertDialogTitle>
            <AlertDialogDescription>
              有进程正在运行，关闭后会被终止。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={onCancelTerminalClose}>
              取消
            </AlertDialogCancel>
            <AlertDialogAction onClick={onConfirmTerminalClose}>
              仍然关闭
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pendingDeleteTabs !== null}
        onOpenChange={(open) => !open && onCancelDeleteClose()}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>有未保存的修改</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDeleteTabs?.length === 1
                ? (() => {
                    const title = tabs.find(
                      (t) => t.id === pendingDeleteTabs[0],
                    )?.title;
                    return title
                      ? `"${title}" has unsaved changes. The file has been deleted. Close anyway?`
                      : "此文件已被删除，且有未保存的修改，仍然关闭吗？";
                  })()
                : `${pendingDeleteTabs?.length ?? 0} 个已删除的文件有未保存的修改，仍然全部关闭吗？`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={onCancelDeleteClose}>
              取消
            </AlertDialogCancel>
            <AlertDialogAction onClick={onConfirmDeleteClose}>
              仍然关闭
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pendingAppClose !== null}
        onOpenChange={(open) => !open && onCancelAppClose()}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>退出 awei-work？</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingAppClose ? appCloseMessage(pendingAppClose) : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={onCancelAppClose}>
              取消
            </AlertDialogCancel>
            <AlertDialogAction onClick={onConfirmAppClose}>
              仍然退出
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
