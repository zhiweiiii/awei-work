import { useLayoutEffect, useRef } from "react";

/** Selected-item highlight that slides between siblings. The parent must be
 *  positioned and mark the selected child with `data-pill-active`. */
export function SlidingPill({ active }: { active: string | null }) {
  const ref = useRef<HTMLSpanElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: The selected sibling changes with `active`.
  useLayoutEffect(() => {
    const pill = ref.current;
    const parent = pill?.parentElement;
    if (!pill || !parent) return;
    const place = () => {
      const target = parent.querySelector<HTMLElement>("[data-pill-active]");
      const shown = pill.style.opacity === "1";
      pill.style.opacity = target ? "1" : "0";
      if (!target) return;
      if (!shown) pill.style.transition = "opacity var(--dur-fast)";
      pill.style.transform = `translateX(${target.offsetLeft}px)`;
      pill.style.width = `${target.offsetWidth}px`;
      if (!shown) {
        void pill.offsetWidth;
        pill.style.transition = "";
      }
    };
    place();
    const observer = new ResizeObserver(place);
    for (const child of parent.children)
      if (child !== pill) observer.observe(child);
    return () => observer.disconnect();
  }, [active]);

  return (
    <span
      ref={ref}
      aria-hidden
      className="terax-sliding-pill pointer-events-none absolute top-0 left-0 h-full rounded-md bg-foreground/[0.09]"
      style={{ opacity: 0 }}
    />
  );
}
