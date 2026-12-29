import { cn } from "@/lib/utils";
import {
  Cancel01Icon,
  FolderTransferIcon,
  ServerStack01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";

type SshWindow = {
  id: string;
  name: string;
  address: string;
  view: "terminal" | "files";
  closed: boolean;
};

export function SshWindowBar({
  windows,
  activeId,
  busy,
  onSelect,
  onClose,
}: {
  windows: SshWindow[];
  activeId: string | null;
  busy: boolean;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
}) {
  return windows.map((item) => (
    <div
      key={item.id}
      className={cn(
        "terax-pill-in flex h-7 w-32 shrink-0 items-center rounded-md px-1 text-[11px]",
        activeId === item.id
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-accent/60",
      )}
    >
      <button
        type="button"
        onClick={() => onSelect(item.id)}
        aria-current={activeId === item.id ? "page" : undefined}
        title={`SSH ${item.name}\n${item.address}${item.closed ? "\n已断开" : ""}`}
        className="flex h-full min-w-0 flex-1 items-center gap-1 outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <HugeiconsIcon
          icon={item.view === "files" ? FolderTransferIcon : ServerStack01Icon}
          size={12}
          className={cn(
            "shrink-0",
            !item.closed && "text-emerald-700 dark:text-emerald-400",
          )}
        />
        <span className={cn("truncate", item.closed && "line-through")}>
          {item.name}
        </span>
      </button>
      <button
        type="button"
        aria-label={`断开并关闭 SSH ${item.name}`}
        title="断开并关闭"
        disabled={busy}
        onClick={() => onClose(item.id)}
        className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-foreground/10 focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
      >
        <HugeiconsIcon icon={Cancel01Icon} size={10} />
      </button>
    </div>
  ));
}
