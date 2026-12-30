import type { CSSProperties } from "react";

type PetMode = "compact" | "notice";
type Rect = { x: number; y: number; width: number; height: number };
export type PetLayout = {
  revision: number;
  mode: PetMode;
  icon: Rect;
  bubble: Rect | null;
  below: boolean;
  tail: number;
};
type Style = CSSProperties & Record<`--${string}`, string>;

const ICON_WIDTH = 60;
const ICON_HEIGHT = 78;

/** The icon keeps its base layout and scales as a whole, dots included. */
function iconStyle(left: number, top: number, scale: number) {
  return {
    left,
    top,
    width: ICON_WIDTH,
    height: ICON_HEIGHT,
    transform: `scale(${scale})`,
    transformOrigin: "0 0",
  } satisfies CSSProperties;
}

export function embeddedStyles(scale: number) {
  const width = ICON_WIDTH * scale;
  const height = ICON_HEIGHT * scale;
  const notice: Style = {
    right: 0,
    bottom: height + 10,
    width: 312,
    maxHeight: 98,
    "--pet-tail-left": `${312 - width / 2 - 7}px`,
    "--pet-bubble-height": "98px",
  };
  return { box: { width, height }, icon: iconStyle(0, 0, scale), notice };
}

export function layoutStyles(layout: PetLayout | undefined, scale: number) {
  const icon = layout?.icon ?? {
    x: 394 - (ICON_WIDTH * scale) / 2,
    y: 496 - (ICON_HEIGHT * scale) / 2,
    width: ICON_WIDTH * scale + 8,
    height: ICON_HEIGHT * scale + 8,
  };
  const bubble = layout?.bubble ?? {
    x: icon.x + icon.width - 312,
    y: icon.y - 108,
    width: 312,
    height: 98,
  };
  const below = layout?.below ?? false;
  const notice: Style = {
    left: bubble.x,
    width: bubble.width,
    ...(below
      ? { top: bubble.y }
      : { bottom: 1000 - bubble.y - bubble.height }),
    maxHeight: bubble.height,
    "--pet-tail-left": `${layout?.tail ?? icon.x + icon.width / 2 - bubble.x - 6}px`,
    "--pet-bubble-height": `${bubble.height}px`,
  };
  return {
    below,
    icon: iconStyle(icon.x + 4, icon.y + 4, (icon.width - 8) / ICON_WIDTH),
    notice,
  };
}
