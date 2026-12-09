import { US, sourceToTimeline, type Project } from "../model.ts";
import type { OpInput } from "../ops.ts";
import { addBarOps, type SegmentInput } from "./ops.ts";
import { contentEnd } from "./timeline.ts";

/**
 * Our bar over one burned into the footage: the same place (through the picture's own geometry), the same colours and
 * lines, the titles as read, all of it an ordinary bar the user can change. Times of the footage become timeline times
 * through the clips that play it.
 */

/** What was read from the footage: seconds and px of the file. */
export interface BurnedInput {
  box: { x: number; y: number; w: number; h: number };
  /** when it is on screen */
  start: number;
  end: number;
  /** when its progress is at its left and right edge */
  axis: { start: number; end: number };
  segments: Array<{ start: number; title: string }>;
  colors: { fill: string; track: string; text: string };
}

/** The timeline time (µs) of a moment of the footage, through the first clip that plays it; null when cut out. */
export function footageToTimeline(p: Project, assetId: string, seconds: number): number | null {
  const us = Math.round(seconds * US);
  for (const t of p.tracks) {
    if (t.kind !== "video" && t.kind !== "overlay") continue;
    for (const c of [...t.clips].sort((a, b) => a.start - b.start)) {
      if (c.assetId !== assetId) continue;
      const at = sourceToTimeline(c, us);
      if (at !== null) return at;
    }
  }
  return null;
}

/** The first and last moment the footage is on the timeline. */
function footageSpan(p: Project, assetId: string): { start: number; end: number } | null {
  const clips = p.tracks.filter((t) => t.kind === "video" || t.kind === "overlay").flatMap((t) => t.clips).filter((c) => c.assetId === assetId);
  if (!clips.length) return null;
  return { start: Math.min(...clips.map((c) => c.start)), end: Math.max(...clips.map((c) => c.start + c.duration)) };
}

/** Speed of the first clip of the footage: footage seconds become fewer timeline seconds when it plays faster. */
const speedOf = (p: Project, assetId: string) => p.tracks.flatMap((t) => t.clips).find((c) => c.assetId === assetId)?.speed ?? 1;

/**
 * Edits that put the cover on: the segments that are still on the timeline, the bar's look read from the footage.
 * `titles` (in order, one per segment read) puts other words in, a translation for one.
 */
export function coverOps(p: Project, assetId: string, read: BurnedInput, titles?: readonly string[]): OpInput[] {
  if (titles && titles.length !== read.segments.length) throw new Error(`原进度条有 ${read.segments.length} 段，给了 ${titles.length} 个段名`);
  const found = titles ? { ...read, segments: read.segments.map((s, i) => ({ ...s, title: titles[i]!.trim() })) } : read;
  const span = footageSpan(p, assetId);
  if (!span) throw new Error("这段画面不在时间线上");
  const speed = speedOf(p, assetId);
  const place = (s: number, fallback: number) => footageToTimeline(p, assetId, s) ?? fallback;
  const start = place(found.start, span.start);
  const end = Math.min(place(found.end, span.end), contentEnd(p));
  const segments: SegmentInput[] = found.segments.flatMap((s, i) => {
    const at = i === 0 ? start : footageToTimeline(p, assetId, s.start);
    return at === null || at >= end ? [] : [{ start: at, title: s.title }];
  });
  if (!segments.length) throw new Error("原进度条所在的那段已经剪掉了");
  return addBarOps(p, {
    style: "band",
    anchor: "cover",
    places: undefined,
    cover: { assetId, ...found.box },
    fill: found.colors.fill,
    colors: { track: found.colors.track, label: found.colors.text, ink: found.colors.text },
    timing: { lead: Math.round(((found.start - found.axis.start) * US) / speed), rest: Math.round(((found.end - found.axis.end) * US) / speed) },
  }, [{ ...segments[0]!, start }, ...segments.slice(1)], end);
}
