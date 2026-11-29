const active = new WeakMap<HTMLElement, Animation>();

export function flashSurface(element: HTMLElement | null | undefined) {
  if (!element || window.matchMedia("(prefers-reduced-motion: reduce)").matches)
    return;
  active.get(element)?.cancel();
  const resting = getComputedStyle(element).boxShadow;
  const animation = element.animate(
    [
      {
        boxShadow:
          "inset 0 0 0 2px color-mix(in oklab, var(--color-primary) 63%, transparent)",
      },
      { boxShadow: resting },
    ],
    { duration: 420, easing: "ease-out" },
  );
  active.set(element, animation);
}
