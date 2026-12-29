import type { KeyboardEvent } from "react";

/** Enter commits a draft field through its blur handler, but not mid-IME. */
export function blurOnEnter(event: KeyboardEvent<HTMLInputElement>): void {
  if (
    event.key === "Enter" &&
    !event.nativeEvent.isComposing &&
    event.keyCode !== 229
  )
    event.currentTarget.blur();
}
