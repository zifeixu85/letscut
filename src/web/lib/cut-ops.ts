import { clipEnd, findClip, type Clip, type Project, type Track } from "../../core/model.ts";
import { mergeRanges, type OpInput } from "../../core/ops.ts";
import { BAR_TRACK } from "../../core/progressbar/model.ts";

/** What a cut at the playhead works from. */
export interface CutState {
  project: Project;
  playhead: number;
  selection: readonly string[];
}

type SplitOp = Extract<OpInput, { type: "splitClip" }>;

/** Deleting from these closes the gap (the rest of the timeline follows the picture and the voice). */
const RIPPLE_KINDS: ReadonlySet<string> = new Set(["video", "voice"]);

const under = (c: Clip, at: number) => at > c.start && at < clipEnd(c);

/** The selected clips under the playhead, or everything under it; `all` (⌘⇧B) leaves the selection out of it. */
export function splitOps(s: CutState, all = false): SplitOp[] {
  const { project: p, playhead: at } = s;
  const targets = s.selection.length && !all
    ? s.selection.map((id) => findClip(p, id)?.clip).filter((c): c is Clip => Boolean(c && under(c, at)))
    : p.tracks.filter((t) => !t.locked && t.kind !== "caption" && t.id !== BAR_TRACK).flatMap((t) => t.clips.filter((c) => under(c, at)));
  return targets.map((c) => ({ type: "splitClip", clipId: c.id, at }));
}

/**
 * Whose right part is selected after a split: it is most likely what goes next. With nothing selected
 * that is the main picture's, since deleting it closes the gap on every track anyway.
 */
export function selectAfterSplit(s: CutState, ops: readonly SplitOp[]): string[] {
  const parents = ops.map((o) => o.clipId);
  if (s.selection.length) return parents;
  const main = parents.filter((id) => findClip(s.project, id)?.track.kind === "video");
  return main.length ? main : parents;
}

/** The clips a split left to the right of `at`; short of `parents` until the new project has arrived. */
export function rightParts(p: Project, parents: readonly string[], at: number): string[] {
  return parents.flatMap((id) => {
    const part = findClip(p, id)?.track.clips.find((c) => c.start === at && c.id !== id);
    return part ? [part.id] : [];
  });
}

export function deleteOps(s: CutState, invertRipple: boolean): OpInput[] {
  if (!s.selection.length) return [];
  const hits = s.selection.map((id) => findClip(s.project, id)).filter(Boolean);
  const ripple = hits.every((h) => RIPPLE_KINDS.has(h!.track.kind)) !== invertRipple;
  return [{ type: "removeClips", clipIds: [...s.selection], ripple }];
}

/** 剪映's 向左裁剪 (Q) and 向右裁剪 (W): the selected clips, or the main picture, lose what is on that side of the playhead. */
export function trimOps(s: CutState, side: "left" | "right"): OpInput[] {
  const { project: p, playhead: at } = s;
  const hits: Array<{ track: Track; clip: Clip }> = s.selection.length
    ? s.selection.flatMap((id) => findClip(p, id) ?? [])
    : p.tracks.filter((t) => t.kind === "video").flatMap((track) => track.clips.map((clip) => ({ track, clip })));
  const cut = hits.filter((h) => !h.track.locked && under(h.clip, at));
  if (!cut.length) return [];
  if (!cut.every((h) => RIPPLE_KINDS.has(h.track.kind))) return cut.map((h) => ({ type: "trimClip", clipId: h.clip.id, side: side === "left" ? "start" : "end", to: at }));
  const ranges = cut.map((h): [number, number] => (side === "left" ? [h.clip.start, at] : [at, clipEnd(h.clip)]));
  return mergeRanges(ranges).reverse().map(([start, end]) => ({ type: "rippleDelete", range: { start, end } }));
}

/** Where the cut is after a trim: closing the gap on the left pulls it back to where the range began. */
export function playheadAfterTrim(ops: readonly OpInput[], at: number): number {
  return Math.min(at, ...ops.flatMap((o) => (o.type === "rippleDelete" && o.range.end <= at ? [o.range.start] : [])));
}

/** The nearest edge of a clip before or after `at` (上一 / 下一分割点); captions have too many to be worth stopping at. */
export function cutPoint(p: Project, at: number, direction: -1 | 1): number | null {
  const edges = p.tracks.filter((t) => t.kind !== "caption").flatMap((t) => t.clips.flatMap((c) => [c.start, clipEnd(c)]));
  const ahead = edges.filter((e) => (direction > 0 ? e > at : e < at));
  if (!ahead.length) return null;
  return direction > 0 ? Math.min(...ahead) : Math.max(...ahead);
}
