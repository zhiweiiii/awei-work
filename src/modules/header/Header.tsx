import { WindowControls } from "@/components/WindowControls";
import { USE_CUSTOM_WINDOW_CONTROLS } from "@/lib/platform";
import type { TerminalTab } from "@/modules/tabs/lib/useTabs";
import { TabBar } from "@/modules/tabs";
import type { ReactNode } from "react";

type Props = {
  tabs: TerminalTab[];
  activeId: number;
  /** Active file tab's owning terminal, so the command line stays highlighted. */
  activeOwnerTabId?: number | null;
  onSelect: (id: number) => void;
  onOpenFolder: () => void;
  onNew: () => void;
  onNewBlock: () => void;
  onNewPrivate: () => void;
  onNewPreview: () => void;
  onNewEditor: () => void;
  onNewGitGraph: () => void;
  onClose: (id: number) => void;
  onRename: (id: number, title: string) => void;
  onReorder?: (fromId: number, toGapIndex: number) => void;
  headerTabs?: ReactNode;
  /** Group (space) switcher rendered before the tab strip. */
  groupSwitcher?: ReactNode;
  /** Sits at the far right, before the window controls. */
  headerRight?: ReactNode;
};

export function Header({
  tabs,
  activeId,
  activeOwnerTabId,
  onSelect,
  onOpenFolder,
  onNew,
  onNewBlock,
  onNewPrivate,
  onNewPreview,
  onNewEditor,
  onNewGitGraph,
  onClose,
  onRename,
  onReorder,
  headerTabs,
  groupSwitcher,
  headerRight,
}: Props) {
  return (
    <div
      data-tauri-drag-region
      className="terax-chrome-bar flex h-10 shrink-0 items-center gap-2 select-none pr-0 pl-2"
    >
      <div className="relative flex shrink-0 items-center gap-0.5">
        {headerTabs}
      </div>

      <span className="mx-1 h-4 w-px shrink-0 bg-border" />

      <div
        className="flex min-w-0 flex-1 items-center gap-2"
        data-tauri-drag-region
      >
        {groupSwitcher}
        <TabBar
          tabs={tabs}
          activeId={activeId}
          activeOwnerTabId={activeOwnerTabId}
          onSelect={onSelect}
          onOpenFolder={onOpenFolder}
          onNew={onNew}
          onNewBlock={onNewBlock}
          onNewPrivate={onNewPrivate}
          onNewPreview={onNewPreview}
          onNewEditor={onNewEditor}
          onNewGitGraph={onNewGitGraph}
          onClose={onClose}
          onRename={onRename}
          onReorder={onReorder}
        />
      </div>

      {headerRight ? (
        <div className="flex shrink-0 items-center gap-0.5">{headerRight}</div>
      ) : null}

      {USE_CUSTOM_WINDOW_CONTROLS && (
        <>
          <span className="ml-1 h-4 w-px shrink-0 bg-border" />
          <WindowControls />
        </>
      )}
    </div>
  );
}
