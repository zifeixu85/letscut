/**
 * Lining a layer up while it is dragged in the preview (拖的时候有吸附和参考线): its left edge, centre
 * and right edge (top, middle, bottom) snap to the canvas edges and centre lines and to the other layers on screen, and
 * the lines it snapped to are shown. Everything is in canvas pixels.
 */
export interface Box { x: number; y: number; w: number; h: number }
export interface Lines { x: number[]; y: number[] }

/** How close, in screen pixels, a line has to be to catch the layer. */
export const SNAP_PX = 6;

/** The lines a dragged layer can snap to: the canvas edges and centre lines, and the edges and centres of `others`. */
export function snapLines(canvas: { width: number; height: number }, others: Box[]): Lines {
  return {
    x: [0, canvas.width / 2, canvas.width, ...others.flatMap((b) => [b.x, b.x + b.w / 2, b.x + b.w])],
    y: [0, canvas.height / 2, canvas.height, ...others.flatMap((b) => [b.y, b.y + b.h / 2, b.y + b.h])],
  };
}

/** The smallest shift that puts one of `points` on one of `lines`, within `tol`; every line reached by that shift. */
function nearest(points: number[], lines: number[], tol: number): { d: number; at: number[] } | null {
  let best: { d: number; at: number[] } | null = null;
  for (const p of points) {
    for (const l of lines) {
      const d = l - p;
      if (Math.abs(d) > tol) continue;
      if (!best || Math.abs(d) < Math.abs(best.d) - 0.25) best = { d, at: [l] };
      // a line within half a pixel of one already found is the same line (a text centred on the canvas centre)
      else if (Math.abs(d - best.d) < 0.25 && !best.at.some((x) => Math.abs(x - l) < 0.5)) best.at.push(l);
    }
  }
  return best;
}

/** Where a moved box snaps: the shift to add, and the lines to show. */
export function snapMove(box: Box, lines: Lines, tol: number): { dx: number; dy: number; guides: Lines } {
  const sx = nearest([box.x, box.x + box.w / 2, box.x + box.w], lines.x, tol);
  const sy = nearest([box.y, box.y + box.h / 2, box.y + box.h], lines.y, tol);
  return { dx: sx?.d ?? 0, dy: sy?.d ?? 0, guides: { x: sx?.at ?? [], y: sy?.at ?? [] } };
}

/** Where a dragged edge snaps (one side of a text box). */
export function snapEdge(at: number, lines: number[], tol: number): { at: number; guide: number | null } {
  const s = nearest([at], lines, tol);
  return s ? { at: at + s.d, guide: s.at[0]! } : { at, guide: null };
}
