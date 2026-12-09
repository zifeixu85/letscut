import { clipEnd, type Clip, type Track } from "../model.ts";

/**
 * Lengthening a clip past the end (or start) of its file: how far the file
 * reaches, how far a drag goes past it, and the two ways to fill the rest — slow the clip down, or have AI make the
 * missing seconds from its last frame.
 */

export type ExtendSide = "start" | "end";

/** A drag that goes past the file by less than this just reaches its end (µs): no menu for a slip of the mouse. */
export const MIN_PAST = 100_000;

/** The slowest a clip is slowed to fill a gap (the inspector's slowest speed): slower than this looks broken. */
export const SLOWEST = 0.5;

/** Where the clip's file runs out on the timeline (µs): the earliest start and the latest end at its speed. */
export function fileReach(clip: Clip, fileUs: number): { start: number; end: number } {
  return { start: clip.start - Math.floor(clip.in / clip.speed), end: clip.start + Math.floor((fileUs - clip.in) / clip.speed) };
}

/** A drag of one edge past the file: where the edge stops with the file, and how much timeline it asks for beyond. */
export interface PastFile {
  side: ExtendSide;
  /** the file's end (or start) on the timeline (µs) */
  reach: number;
  /** what the drag asks for beyond it, up to the next clip on the track (µs; 0 when that clip leaves no room) */
  extra: number;
}

/** Dragging one edge of `clip` to `to` (µs): the part past its file, or null while the drag stays within the file. */
export function pastFile(track: Track, clip: Clip, fileUs: number, side: ExtendSide, to: number): PastFile | null {
  const reach = fileReach(clip, fileUs);
  const others = track.clips.filter((c) => c.id !== clip.id);
  if (side === "end") {
    if (to <= reach.end) return null;
    const next = Math.min(Infinity, ...others.filter((c) => c.start >= clipEnd(clip)).map((c) => c.start));
    return { side, reach: reach.end, extra: Math.max(0, Math.min(to, next) - reach.end) };
  }
  if (to >= reach.start) return null;
  const prev = Math.max(0, ...others.filter((c) => clipEnd(c) <= clip.start).map(clipEnd));
  return { side, reach: reach.start, extra: Math.max(0, reach.start - Math.max(to, prev)) };
}

/** The clip slowed down to fill the gap as well: its new speed and place; ok is false when that is slower than SLOWEST. */
export interface SlowFill { ok: boolean; speed: number; start: number; duration: number; in: number }

/** 「放慢补上」: all of the file from the clip's in-point (end side) or up to its out-point (start side), spread over the clip and the gap. */
export function slowFill(clip: Clip, fileUs: number, past: PastFile): SlowFill {
  if (past.side === "end") {
    const duration = past.reach + past.extra - clip.start;
    const speed = (fileUs - clip.in) / duration;
    return { ok: speed >= SLOWEST, speed, start: clip.start, duration, in: clip.in };
  }
  const end = clipEnd(clip);
  const duration = end - (past.reach - past.extra);
  const speed = (clip.in + Math.round(clip.duration * clip.speed)) / duration;
  return { ok: speed >= SLOWEST, speed, start: end - duration, duration, in: 0 };
}

/** Whole seconds to ask the model for so that the gap is covered (it rounds up again to the lengths it can make). */
export const extendSeconds = (extra: number): number => Math.max(1, Math.ceil((extra - 1_000) / 1e6));

/** 「1.5」 seconds, as titles, notices and undo steps say it. */
export const secondsText = (seconds: number): string => String(Math.round(seconds * 10) / 10);

/** 「0.6」 for a speed, as the menu says it. */
export const speedText = (speed: number): string => String(Math.round(speed * 100) / 100);
