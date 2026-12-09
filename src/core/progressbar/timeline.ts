import { clipEnd, type Clip, type Project, type Track } from "../model.ts";
import { BAR_TRACK, ProgressBar } from "./model.ts";

/**
 * The bar on the timeline. Its segments are clips on their own track, so ripple cuts, undo and dragging need nothing
 * special: a cut inside a segment shortens it and moves the later ones up. Everything here is derived from those clips.
 */

export interface BarSegment {
  clipId: string;
  title: string;
  /** timeline µs */
  start: number;
  end: number;
  /** where it sits on the bar, 0–1 */
  from: number;
  to: number;
}

export interface BarTimeline {
  start: number;
  end: number;
  duration: number;
  /** when the progress is at the bar's left and right edge; the bar's own start and end unless it has a timing */
  axisStart: number;
  axisEnd: number;
  segments: BarSegment[];
}

/** Shortest run of the progress: a timing never squeezes it into nothing. */
const MIN_AXIS = 500_000;

export const barTrack = (p: Pick<Project, "tracks">): Track | undefined => p.tracks.find((t) => t.id === BAR_TRACK);

/** What is saved in the project, if anything. */
export const savedBar = (p: Pick<Project, "settings">): unknown => (p.settings as { progressBar?: unknown }).progressBar;

export const barSpec = (p: Pick<Project, "settings">): ProgressBar => ProgressBar.parse(savedBar(p) ?? {});

/** The bar's clips in time order. */
export function barClips(p: Pick<Project, "tracks">): Clip[] {
  return (barTrack(p)?.clips ?? []).filter((c) => !c.assetId).sort((a, b) => a.start - b.start);
}

/**
 * The bar as it stands, shown or not; null when there is none. A gap between clips belongs to the segment before it, and
 * nothing runs past the end of the video (a locked track does not follow cuts).
 */
export function barLayout(p: Project): BarTimeline | null {
  if (!savedBar(p) || !barTrack(p)) return null;
  const stop = contentEnd(p);
  const clips = barClips(p).filter((c) => c.start < stop);
  if (!clips.length) return null;
  const start = clips[0]!.start;
  const end = Math.min(clipEnd(clips[clips.length - 1]!), stop);
  const duration = end - start;
  if (duration <= 0) return null;
  const timing = barSpec(p).timing;
  const axisStart = start - (timing?.lead ?? 0);
  const axisEnd = Math.max(axisStart + MIN_AXIS, end - (timing?.rest ?? 0));
  const along = (us: number) => Math.min(1, Math.max(0, (us - axisStart) / (axisEnd - axisStart)));
  // the first segment reaches the bar's left edge and the last its right one, whatever the timing
  const segments = clips.map((c, i) => {
    const to = i + 1 < clips.length ? clips[i + 1]!.start : end;
    return { clipId: c.id, title: c.text ?? "", start: c.start, end: to, from: i === 0 ? 0 : along(c.start), to: i + 1 < clips.length ? along(to) : 1 };
  });
  return { start, end, duration, axisStart, axisEnd, segments };
}

/** The bar as it is drawn: none while its track is hidden. */
export const barTimeline = (p: Project): BarTimeline | null => (barTrack(p)?.hidden ? null : barLayout(p));

/** Where the video ends, not counting the bar: the bar never makes it longer. */
export function contentEnd(p: Pick<Project, "tracks">): number {
  let end = 0;
  for (const t of p.tracks) if (t.id !== BAR_TRACK) for (const c of t.clips) end = Math.max(end, clipEnd(c));
  return end;
}

const REACHES = 1_000;

/**
 * After an edit: the bar stops where the video stops, and a bar that ran to the end keeps running to the end when the
 * video grows. A change to the bar itself stays as it was made. Run at the end of applyOps, so it is part of the same undo.
 */
export function followTimeline(before: Project, after: Project): Project {
  const clips = barClips(after);
  if (!clips.length || barTrack(after)?.locked) return after;
  const now = contentEnd(after);
  const was = contentEnd(before);
  if (now === was && clipEnd(clips[clips.length - 1]!) <= now) return after;
  const last = barClips(before).at(-1);
  const reachedEnd = last !== undefined && clipEnd(last) >= was - REACHES;
  const kept = clips.filter((c) => c.start < now);
  const final = kept.at(-1);
  if (!final) return { ...after, tracks: after.tracks.map((t) => (t.id === BAR_TRACK ? { ...t, clips: [] } : t)) };
  const end = reachedEnd && now > was ? now : Math.min(clipEnd(final), now);
  if (kept.length === clips.length && end === clipEnd(final)) return after;
  const fitted = kept.map((c) => (c === final ? { ...c, duration: end - c.start } : c));
  return { ...after, tracks: after.tracks.map((t) => (t.id === BAR_TRACK ? { ...t, clips: fitted } : t)) };
}
