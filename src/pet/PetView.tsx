import { type CSSProperties, useCallback } from "react";
import { Notification } from "./Notification";
import { PetLauncher } from "./PetLauncher";
import { ProjectDots } from "./ProjectDots";
import type { ProjectIndicator } from "./projectIndicators";

export const PET_VIEW_EVENT = "awei-work:pet-view";
export const PET_ACTION_EVENT = "awei-work:pet-action";

type BubbleKind = "error" | "reminder" | "notice";

export type PetViewState = {
  phase: "working" | "attention" | "idle";
  projects: ProjectIndicator[];
  pending: boolean;
  dotsPending: boolean;
  stale: boolean;
  label: string;
  bubble: { kind: BubbleKind; sentence: string; pending: boolean } | null;
};

export type PetAction =
  | { type: "sync" | "activate" | "dismiss" }
  | { type: "open" | "close"; kind: BubbleKind }
  | { type: "pause"; kind: BubbleKind; paused: boolean }
  | { type: "select"; key: string }
  | { type: "menu"; projectsOnly: boolean };

export function PetView({
  view,
  box,
  below = false,
  iconStyle,
  noticeStyle,
  onAction,
  onDrag,
}: {
  view: PetViewState;
  /** Set when drawn inside the main window. */
  box?: CSSProperties;
  below?: boolean;
  iconStyle: CSSProperties;
  noticeStyle: CSSProperties;
  onAction: (action: PetAction) => void;
  onDrag?: (grab: { x: number; y: number }) => void;
}) {
  const { bubble } = view;
  return (
    // biome-ignore lint/a11y/useSemanticElements: This group contains window actions and notices, not form fields.
    <div
      style={box}
      className={box ? "pet-window pet-embedded" : "pet-window"}
      role="group"
      aria-label="桌面宠物"
      data-below={below}
      onMouseDown={(event) => {
        // Clicking the embedded pet must not take the caret from the terminal.
        if (box) event.preventDefault();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.repeat && bubble) {
          event.preventDefault();
          event.stopPropagation();
          onAction({ type: "dismiss" });
        }
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onAction({ type: "menu", projectsOnly: false });
      }}
    >
      {bubble ? (
        <Bubble
          key={bubble.kind}
          bubble={bubble}
          style={noticeStyle}
          onAction={onAction}
        />
      ) : null}
      <div className="pet-companion" data-phase={view.phase} style={iconStyle}>
        <PetLauncher
          phase={view.phase}
          pending={view.pending}
          label={view.label}
          onActivate={() => onAction({ type: "activate" })}
          onDrag={onDrag}
        />
        <ProjectDots
          projects={view.projects}
          pending={view.dotsPending}
          stale={view.stale}
          onSelect={(key) => onAction({ type: "select", key })}
          onMore={() => onAction({ type: "menu", projectsOnly: true })}
        />
      </div>
    </div>
  );
}

function Bubble({
  bubble,
  style,
  onAction,
}: {
  bubble: NonNullable<PetViewState["bubble"]>;
  style: CSSProperties;
  onAction: (action: PetAction) => void;
}) {
  const { kind } = bubble;
  const pause = useCallback(
    (paused: boolean) => onAction({ type: "pause", kind, paused }),
    [kind, onAction],
  );
  return (
    <Notification
      style={style}
      reminder={kind === "reminder"}
      sentence={bubble.sentence}
      pending={bubble.pending}
      onOpen={() => onAction({ type: "open", kind })}
      onDismiss={() => onAction({ type: "close", kind })}
      onPause={pause}
    />
  );
}
