/**
 * Where a dropdown list opens. Inside a panel that scrolls (the dock, the inspector) it opens below and the panel
 * scrolls to show it, as before. Where nothing may scroll (the canvas: its React Flow container must not move) it opens
 * below when it fits, else on the side with more room, never taller than that room (its own list scrolls). Room is
 * measured against what can show it: the viewport cut down by every ancestor that clips.
 */

const CLIPS = /(auto|scroll|hidden|clip)/;
const SCROLLS = /(auto|scroll)/;
/** a list is never cut shorter than this */
const MIN_HEIGHT = 120;
/** the gap between the button and the list (generate.css .gen-select-menu) */
const GAP = 4;

type Span = { top: number; bottom: number };

/** The visible part of the page around `el` (the viewport, cut by each clipping ancestor), and whether the nearest one scrolls. */
export function visibleBox(el: Element): Span & { scrolls: boolean } {
  let top = 0;
  let bottom = window.innerHeight;
  let scrolls: boolean | undefined;
  for (let p = el.parentElement; p; p = p.parentElement) {
    const s = getComputedStyle(p);
    if (!CLIPS.test(s.overflowY)) continue;
    scrolls ??= SCROLLS.test(s.overflowY);
    const r = p.getBoundingClientRect();
    top = Math.max(top, r.top);
    bottom = Math.min(bottom, r.bottom);
  }
  return { top, bottom, scrolls: scrolls ?? false };
}

export interface Place {
  up: boolean;
  /** cut to the room there is, when the list is taller */
  maxHeight?: number;
}

/** Where a list of `height` px goes beside `button`; `canScroll`: the panel may scroll to show it below. */
export function placeIn(button: Span, visible: Span, height: number, canScroll: boolean): Place {
  const below = visible.bottom - button.bottom - GAP;
  const above = button.top - visible.top - GAP;
  if (below >= height || canScroll) return { up: false };
  const up = above > below;
  const room = Math.floor((up ? above : below) - GAP);
  return { up, ...(room < height ? { maxHeight: Math.max(MIN_HEIGHT, room) } : {}) };
}

/** The place for a list of `height` px under (or over) `button`; `bringIntoView`: the panel may scroll for it. */
export function placeMenu(button: Element, height: number, bringIntoView: boolean): Place {
  const v = visibleBox(button);
  return placeIn(button.getBoundingClientRect(), v, height, bringIntoView && v.scrolls);
}
