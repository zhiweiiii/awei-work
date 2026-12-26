import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useShortcutLabel } from "@/modules/shortcuts/lib/useShortcutLabel";
import {
  ComputerTerminal02Icon,
  FolderOpenIcon,
  GitBranchIcon,
  Globe02Icon,
  IncognitoIcon,
  PencilEdit02Icon,
  PlusSignIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";

type Props = {
  onOpenFolder: () => void;
  onNew: () => void;
  onNewBlock: () => void;
  onNewPrivate: () => void;
  onNewPreview: () => void;
  onNewEditor: () => void;
  onNewGitGraph: () => void;
};

export function NewTabMenu({
  onOpenFolder,
  onNew,
  onNewBlock,
  onNewPrivate,
  onNewPreview,
  onNewEditor,
  onNewGitGraph,
}: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const newTerminalLabel = useShortcutLabel("tab.new");
  const newBlockLabel = useShortcutLabel("tab.newBlock");
  const newPrivateLabel = useShortcutLabel("tab.newPrivate");
  const newEditorLabel = useShortcutLabel("tab.newEditor");
  const newPreviewLabel = useShortcutLabel("tab.newPreview");

  return (
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-7 shrink-0 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          title="新建"
          aria-label="新建"
        >
          <HugeiconsIcon icon={PlusSignIcon} size={14} strokeWidth={2} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-52">
        <DropdownMenuItem onSelect={onOpenFolder}>
          <HugeiconsIcon icon={FolderOpenIcon} size={14} strokeWidth={1.75} />
          <span className="flex-1 whitespace-nowrap">打开文件夹</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onNew}>
          <HugeiconsIcon
            icon={ComputerTerminal02Icon}
            size={14}
            strokeWidth={1.75}
          />
          <span className="flex-1 whitespace-nowrap">终端</span>
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {newTerminalLabel}
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onNewBlock}>
          <HugeiconsIcon
            icon={ComputerTerminal02Icon}
            size={14}
            strokeWidth={1.75}
          />
          <span className="flex-1 whitespace-nowrap">分块终端</span>
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {newBlockLabel}
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onNewPrivate}>
          <HugeiconsIcon icon={IncognitoIcon} size={14} strokeWidth={1.75} />
          <span className="flex-1 whitespace-nowrap">隐私终端</span>
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {newPrivateLabel}
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onNewEditor}>
          <HugeiconsIcon icon={PencilEdit02Icon} size={14} strokeWidth={1.75} />
          <span className="flex-1 whitespace-nowrap">文件</span>
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {newEditorLabel}
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onNewPreview}>
          <HugeiconsIcon icon={Globe02Icon} size={14} strokeWidth={1.75} />
          <span className="flex-1 whitespace-nowrap">网页预览</span>
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {newPreviewLabel}
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onNewGitGraph}>
          <HugeiconsIcon icon={GitBranchIcon} size={14} strokeWidth={1.75} />
          <span className="flex-1 whitespace-nowrap">提交图</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
