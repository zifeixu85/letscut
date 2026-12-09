import type { Clip, FollowPath } from "./model.ts";

/**
 * Where a following clip has moved at `offset` µs into the clip: the path's offset (canvas fractions, added to the
 * clip's own position), straight-line between points, held before the first and after the last.
 */
export function followAt(clip: Pick<Clip, "follow">, offset: number): { x: number; y: number } {
  const pts = clip.follow?.points;
  if (!pts?.length) return { x: 0, y: 0 };
  if (offset <= pts[0]!.t) return { x: pts[0]!.x, y: pts[0]!.y };
  const last = pts[pts.length - 1]!;
  if (offset >= last.t) return { x: last.x, y: last.y };
  // binary search for the segment holding `offset`
  let lo = 0, hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid]!.t <= offset) lo = mid; else hi = mid;
  }
  const a = pts[lo]!, b = pts[hi]!;
  const k = (offset - a.t) / Math.max(1, b.t - a.t);
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
}

/** The path as seen from a clip that now starts `delta` µs later (a start trim or the right half of a split). */
export function shiftFollow(path: FollowPath | undefined, delta: number): FollowPath | undefined {
  if (!path) return undefined;
  const points = path.points.map((p) => ({ ...p, t: p.t - delta }));
  // keep one point before the new start so the position there is still interpolated, drop the rest
  const firstInside = points.findIndex((p) => p.t >= 0);
  const kept = firstInside <= 0 ? points : points.slice(firstInside - 1);
  return kept.length >= 2 ? { ...path, points: kept } : undefined;
}
