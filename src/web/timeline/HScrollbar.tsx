import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Horizontal scrollbar pinned to the bottom of the timeline, always drawn (macOS hides overlay scrollbars
 * until you scroll, and the lanes' own bar sat below the last track, out of sight with many tracks). It
 * mirrors the lanes' scroll position both ways, 1:1. Its range is set on the DOM before every sync: sized a
 * render late (after a zoom), the bar clamped the lanes' new position and pulled them back.
 */
export function HScrollbar({ target, contentWidth }: { target: RefObject<HTMLDivElement | null>; contentWidth: number }) {
  const bar = useRef<HTMLDivElement>(null);
  const spacer = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = target.current;
    const b = bar.current;
    if (!t || !b) return;
    const measure = () => fitRange(t, b, spacer.current);
    // the bar's scroll event for a position we gave it arrives a frame later: by then the lanes may have moved
    // on (a quick zoom), so it must not be copied back
    let echo = -1;
    const fromLanes = () => { measure(); if (Math.abs(b.scrollLeft - t.scrollLeft) > 1) { b.scrollLeft = t.scrollLeft; echo = b.scrollLeft; } };
    const fromBar = () => {
      if (Math.abs(b.scrollLeft - echo) <= 1) return;
      echo = -1;
      if (Math.abs(t.scrollLeft - b.scrollLeft) > 1) t.scrollLeft = b.scrollLeft;
    };
    measure();
    fromLanes();
    const ro = new ResizeObserver(measure);
    ro.observe(t);
    ro.observe(b);
    t.addEventListener("scroll", fromLanes, { passive: true });
    b.addEventListener("scroll", fromBar, { passive: true });
    return () => {
      ro.disconnect();
      t.removeEventListener("scroll", fromLanes);
      b.removeEventListener("scroll", fromBar);
    };
  }, [target]);

  // zooming changes the content width without resizing either box
  useLayoutEffect(() => fitRange(target.current, bar.current, spacer.current), [target, contentWidth]);

  return (
    <div className="tl-hbar" ref={bar} aria-hidden="true">
      <div ref={spacer} style={{ height: 1 }} />
    </div>
  );
}

/** Same scroll range as the lanes, whatever the two widths are. */
function fitRange(t: HTMLElement | null, b: HTMLElement | null, spacer: HTMLElement | null) {
  if (!t || !b || !spacer) return;
  const width = `${Math.max(0, t.scrollWidth - t.clientWidth) + b.clientWidth}px`;
  if (spacer.style.width !== width) spacer.style.width = width;
}
