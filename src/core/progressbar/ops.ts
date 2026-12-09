import { clipEnd, type Project } from "../model.ts";
import type { OpInput } from "../ops.ts";
import { BAR_TRACK, BAR_TRACK_NAME, MAX_SEGMENTS, ProgressBar } from "./model.ts";
import { barClips, barLayout, barSpec, barTrack, contentEnd } from "./timeline.ts";

/** Everything that changes the bar is an ordinary edit, built here: the panel, the toolbar and the AI share these. */

export interface SegmentInput {
  /** timeline µs */
  start: number;
  title?: string;
}

/** Thinner than this a segment is a sliver nobody can read or grab. */
const MIN_SEGMENT = 500_000;
/** A segment boundary this close to a sentence start moves onto it. */
const SENTENCE_REACH = 1_500_000;

const segmentClip = (start: number, end: number, title: string | undefined) => ({ start, duration: end - start, label: BAR_TRACK_NAME, ...(title !== undefined ? { text: title } : { text: "" }) });

const specOp = (p: Project, patch: Partial<ProgressBar>): OpInput => ({
  type: "updateSettings",
  patch: { progressBar: ProgressBar.parse({ ...barSpec(p), ...patch }) } as never,
});

/** Change how the bar looks or where it sits; the segments stay. */
export const setBarSpecOps = (p: Project, patch: Partial<ProgressBar>): OpInput[] => [specOp(p, patch)];

/** Above the other pictures, under the words. */
function trackIndex(p: Project): number {
  const i = p.tracks.findIndex((t) => t.kind === "overlay" || t.kind === "video");
  return i < 0 ? 0 : i;
}

/**
 * Put the bar on the timeline, or replace its segments. The last segment runs to `end`, by default the end of the video.
 * Segments that start at the same time or past the end are dropped.
 */
export function addBarOps(p: Project, spec: Partial<ProgressBar>, segments: SegmentInput[], end?: number): OpInput[] {
  const stop = end ?? contentEnd(p);
  const sorted = [...segments].sort((a, b) => a.start - b.start).filter((s, i, all) => s.start < stop && (i === 0 || s.start >= all[i - 1]!.start + MIN_SEGMENT));
  if (!sorted.length) throw new Error("进度条至少要有一段，而且要落在片子时长以内");
  if (sorted.length > MAX_SEGMENTS) throw new Error(`进度条最多分 ${MAX_SEGMENTS} 段`);
  const ops: OpInput[] = [];
  const track = barTrack(p);
  if (!track) ops.push({ type: "addTrack", kind: "overlay", name: BAR_TRACK_NAME, index: trackIndex(p), id: BAR_TRACK });
  else {
    if (track.clips.length) ops.push({ type: "removeClips", clipIds: track.clips.map((c) => c.id) });
    if (track.hidden) ops.push({ type: "updateTrack", trackId: BAR_TRACK, patch: { hidden: false } });
  }
  ops.push(specOp(p, spec));
  sorted.forEach((s, i) => {
    const to = i + 1 < sorted.length ? sorted[i + 1]!.start : stop;
    ops.push({ type: "addClip", trackId: BAR_TRACK, clip: segmentClip(s.start, to, s.title) });
  });
  return ops;
}

export const removeBarOps = (): OpInput[] => [{ type: "removeTrack", trackId: BAR_TRACK }];

export const renameSegmentOps = (clipId: string, title: string): OpInput[] => [{ type: "updateClip", clipId, patch: { text: title } }];

/** Cut the segment under `at` in two; the new one starts without a title. Nothing when `at` is at a boundary. */
export function splitSegmentOps(p: Project, at: number): OpInput[] {
  const clips = barClips(p);
  if (clips.length >= MAX_SEGMENTS) return [];
  const hit = clips.find((c) => at > c.start && at < clipEnd(c));
  if (!hit || at - hit.start < MIN_SEGMENT || clipEnd(hit) - at < MIN_SEGMENT) return [];
  return [
    { type: "updateClip", clipId: hit.id, patch: { duration: at - hit.start } },
    { type: "addClip", trackId: BAR_TRACK, clip: segmentClip(at, clipEnd(hit), "") },
  ];
}

/** Take away the boundary before a segment (the first one: after it): its time goes to its neighbour, whose title stays. */
export function mergeSegmentOps(p: Project, clipId: string): OpInput[] {
  const clips = barClips(p);
  const i = clips.findIndex((c) => c.id === clipId);
  if (i < 0 || clips.length < 2) return [];
  const gone = clips[i]!;
  if (i === 0) {
    const next = clips[1]!;
    return [{ type: "removeClips", clipIds: [gone.id] }, { type: "updateClip", clipId: next.id, patch: { start: gone.start, duration: clipEnd(next) - gone.start } }];
  }
  const before = clips[i - 1]!;
  return [{ type: "removeClips", clipIds: [gone.id] }, { type: "updateClip", clipId: before.id, patch: { duration: clipEnd(gone) - before.start } }];
}

/** Move the boundary at the start of a segment: the segments either side give and take, the bar keeps its length. */
export function moveSeamOps(p: Project, clipId: string, at: number): OpInput[] {
  const clips = barClips(p);
  const i = clips.findIndex((c) => c.id === clipId);
  if (i < 1) return [];
  const left = clips[i - 1]!;
  const right = clips[i]!;
  // cuts can leave two neighbours too short to have a boundary to move
  if (clipEnd(right) - left.start < MIN_SEGMENT * 2) return [];
  const seam = Math.round(Math.min(clipEnd(right) - MIN_SEGMENT, Math.max(left.start + MIN_SEGMENT, at)));
  if (seam === right.start) return [];
  const end = clipEnd(right);
  // the one that shrinks goes first: clips on a track may not overlap, even for a moment
  const shrinkLeft: OpInput = { type: "updateClip", clipId: left.id, patch: { duration: seam - left.start } };
  const moveRight: OpInput = { type: "updateClip", clipId: right.id, patch: { start: seam, duration: end - seam } };
  return seam < right.start ? [shrinkLeft, moveRight] : [moveRight, shrinkLeft];
}

/** The bar's end, earlier than the video's or back at it. Segments that would start after it go. Nothing when it would leave no bar. */
export function setBarEndOps(p: Project, end: number): OpInput[] {
  const clips = barClips(p);
  const kept = clips.filter((c) => c.start + MIN_SEGMENT <= end);
  const last = kept.at(-1);
  if (!last) return [];
  const gone = clips.filter((c) => !kept.includes(c)).map((c) => c.id);
  const fit: OpInput = { type: "updateClip", clipId: last.id, patch: { duration: Math.round(end - last.start) } };
  return gone.length ? [{ type: "removeClips", clipIds: gone }, fit] : [fit];
}

interface Span { start: number; end: number }

/** The nearest sentence start, when one is close enough. */
export function snapToSentence(at: number, sentences: readonly Pick<Span, "start">[]): number {
  let best = at;
  let gap = SENTENCE_REACH;
  for (const s of sentences) {
    const d = Math.abs(s.start - at);
    if (d < gap) { gap = d; best = s.start; }
  }
  return best;
}

/** `count` segments of about the same length, the boundaries on sentence starts. */
export function evenSegments(span: Span, count: number, sentences: readonly Pick<Span, "start">[]): SegmentInput[] {
  const n = Math.max(1, Math.min(MAX_SEGMENTS, Math.round(count)));
  const step = (span.end - span.start) / n;
  return Array.from({ length: n }, (_, i) => ({ start: i === 0 ? span.start : snapToSentence(Math.round(span.start + i * step), sentences), title: "" }));
}

/** The chapter cards on the timeline, as segments. */
export function chapterSegments(p: Project): SegmentInput[] {
  const cards = new Map(p.assets.filter((a) => a.visual?.template === "chapter").map((a) => [a.id, String(a.visual!.params.title ?? "")]));
  return p.tracks.flatMap((t) => t.clips).flatMap((c) => {
    const title = c.assetId ? cards.get(c.assetId) : undefined;
    return title === undefined ? [] : [{ start: c.start, title }];
  }).sort((a, b) => a.start - b.start);
}

/** The whole video, or the bar as it stands. */
export function barSpan(p: Project): Span {
  const t = barLayout(p);
  return t ? { start: t.start, end: t.end } : { start: 0, end: contentEnd(p) };
}
