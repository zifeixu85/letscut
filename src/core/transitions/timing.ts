import { BAR_TRACK } from "../progressbar/model.ts";
import { clipEnd, type Asset, type Clip, type Project, type Track } from "../model.ts";
import { MAX_DURATION, MIN_DURATION, directionOf, transitionType, type TransitionType } from "./catalog.ts";
import { Transition, type Direction } from "./model.ts";

/**
 * Where transitions are and how much of each clip they take (centred on the cut, the timeline
 * keeps its length). A transition shows the outgoing clip for half its duration past its out-point and the
 * incoming clip half its duration before its in-point, using the frames the edit cut away; where the file has
 * none the edge frame is held. Sound is not part of it: it stays a hard cut.
 */

/** The clip's transition to the next clip, if it carries a known one. */
export function transitionOf(c: Clip): Transition | undefined {
  const raw = (c as { transition?: unknown }).transition;
  if (raw === undefined) return undefined;
  const parsed = Transition.safeParse(raw);
  return parsed.success && transitionType(parsed.data.type) ? parsed.data : undefined;
}

/** The progress bar is not a picture: its segments touch, but nothing can cross between them. */
export const visualTrack = (t: Track): boolean => (t.kind === "video" || t.kind === "overlay") && t.id !== BAR_TRACK;

/** Two clips touch when the gap between them is under a frame. */
export const touches = (a: Clip, b: Clip, fps: number): boolean => Math.abs(b.start - clipEnd(a)) < 1e6 / fps;

/** Two neighbouring clips on a visual track that touch: a place a transition can go. */
export interface Cut {
  track: Track;
  a: Clip;
  b: Clip;
  /** the cut on the timeline (µs) */
  at: number;
}

export interface TransitionPair extends Cut {
  type: TransitionType;
  direction?: Direction;
  /** what is stored on the clip */
  set: Transition;
  /** the duration it plays with: the stored one, shortened to fit both clips */
  duration: number;
  /** the window on the timeline, centred on the cut */
  from: number;
  to: number;
  /** switched off: shown on the timeline, never played (only listed with `withDisabled`) */
  disabled: boolean;
}

function sorted(track: Track): Clip[] {
  return [...track.clips].sort((x, y) => x.start - y.start);
}

/** Every place on a visual track where two clips touch. */
export function trackCuts(track: Track, fps: number): Cut[] {
  if (!visualTrack(track)) return [];
  const clips = sorted(track);
  const out: Cut[] = [];
  for (let i = 0; i + 1 < clips.length; i++) {
    const a = clips[i]!;
    const b = clips[i + 1]!;
    if (touches(a, b, fps)) out.push({ track, a, b, at: Math.round((clipEnd(a) + b.start) / 2) });
  }
  return out;
}

export const projectCuts = (p: Project): Cut[] => p.tracks.flatMap((t) => trackCuts(t, p.settings.fps));

/** At most 2 s and at most half of the shorter clip (as in 剪映), so each clip still plays on its own for half its length. */
export const fitDuration = (d: number, a: Clip, b: Clip): number =>
  Math.min(Math.max(d, MIN_DURATION), MAX_DURATION, Math.floor(Math.min(a.duration, b.duration) / 2));

/**
 * The transitions that play on a track, in time order. Switched-off ones (停用) are left out, so the preview, the
 * export and the 剪映 draft skip them; the timeline and the inspector ask for them too with `withDisabled`.
 */
export function trackTransitions(track: Track, fps: number, opts: { withDisabled?: boolean } = {}): TransitionPair[] {
  return trackCuts(track, fps).flatMap((cut) => {
    const set = transitionOf(cut.a);
    if (!set || (set.disabled && !opts.withDisabled)) return [];
    const type = transitionType(set.type)!;
    const d = fitDuration(set.duration, cut.a, cut.b);
    const from = cut.at - Math.floor(d / 2);
    return [{ ...cut, type, direction: directionOf(type, set.direction), set, duration: d, from, to: from + d, disabled: Boolean(set.disabled) }];
  });
}

export const projectTransitions = (p: Project, opts: { withDisabled?: boolean } = {}): TransitionPair[] =>
  p.tracks.flatMap((t) => trackTransitions(t, p.settings.fps, opts));

/** How far past its own start and end a clip is shown because of the transitions into and out of it (µs). */
export function clipReach(pairs: readonly TransitionPair[], clipId: string): { lead: number; trail: number } {
  const into = pairs.find((x) => x.b.id === clipId);
  const out = pairs.find((x) => x.a.id === clipId);
  return {
    lead: into ? Math.max(0, into.b.start - into.from) : 0,
    trail: out ? Math.max(0, out.to - clipEnd(out.a)) : 0,
  };
}

/** Timeline µs of source left after the clip's out-point (images and HTML-less stills never run out). */
export function roomAfter(c: Clip, a: Asset | undefined): number {
  if (!a || a.kind === "image") return Number.POSITIVE_INFINITY;
  return Math.max(0, Math.floor((a.duration - (c.in + c.duration * c.speed)) / c.speed));
}

/** Timeline µs of source before the clip's in-point. */
export function roomBefore(c: Clip, a: Asset | undefined): number {
  if (!a || a.kind === "image") return Number.POSITIVE_INFINITY;
  return Math.max(0, Math.floor(c.in / c.speed));
}

/**
 * The source time (µs) a clip shows at timeline time `t`, also before its start and after its end (for a
 * transition), held at the file's first or last frame where the file has nothing there.
 */
export function sourceAt(c: Clip, a: Asset | undefined, t: number, fps: number): number {
  const src = c.in + Math.round((t - c.start) * c.speed);
  if (!a || a.kind === "image") return src;
  const last = Math.max(0, a.duration - Math.round(1e6 / (a.fps ?? fps)));
  return Math.min(Math.max(src, 0), last);
}

/** 0 at the start of the window, 1 at its end. */
export const progressAt = (pair: TransitionPair, t: number): number => Math.min(1, Math.max(0, (t - pair.from) / (pair.to - pair.from)));

/**
 * The cut a transition from the library goes to: the selected transition's, else the selected clip's end nearest
 * the playhead, else the cut nearest the playhead (upper tracks first on a tie).
 */
export function targetCut(p: Project, opts: { transition?: string | null; selection: readonly string[]; playhead: number }): Cut | null {
  const cuts = projectCuts(p);
  if (!cuts.length) return null;
  if (opts.transition) {
    const hit = cuts.find((c) => c.a.id === opts.transition);
    if (hit) return hit;
  }
  const near = (list: Cut[]) => list.reduce<Cut | null>((best, c) => (!best || Math.abs(c.at - opts.playhead) < Math.abs(best.at - opts.playhead) ? c : best), null);
  if (opts.selection.length === 1) {
    const id = opts.selection[0];
    const own = cuts.filter((c) => c.a.id === id || c.b.id === id);
    if (own.length) return near(own);
  }
  return near(cuts);
}
