import { clipEnd, sourceToTimeline, type Asset, type Clip, type Project, type Settings, type Track } from "./model.ts";

/**
 * Where on the timeline someone can be heard speaking, and how the music ducks under it. One rule for the
 * transcript, the captions, the preview and the export: only speech the audience hears counts.
 */

/** ducking starts this long before the first word… */
export const SPEECH_LEAD = 250_000;
/** …and lets go this long after the last one */
export const SPEECH_LAG = 350_000;
/** a pause between words shorter than this keeps the music down (1.2 秒) */
export const SPEECH_GAP = 1_200_000;
/** the music goes down over this long, inside SPEECH_LEAD… */
export const DUCK_DOWN = 200_000;
/** …and comes back up over this long */
export const DUCK_UP = 500_000;

export interface Span { start: number; end: number }

/** Track level: unset = 1. */
export const trackVolume = (t: Pick<Track, "volume">) => t.volume ?? 1;

/**
 * A clip the audience hears speaking: on the main or voice track, the track not muted and not turned down to 0,
 * the clip's volume above 0. Footage used only for its picture does not count (transcript, captions, ducking).
 */
export function isSpeakingClip(t: Track, c: Clip): boolean {
  return (t.kind === "video" || t.kind === "voice") && !t.muted && trackVolume(t) > 0 && c.volume > 0 && Boolean(c.assetId);
}

const hasSound = (a: Asset) => a.kind === "audio" || (a.kind === "video" && a.hasAudio);

/** The stretches of one clip with sound in them: its words on the timeline, or the whole clip when it has no transcript. */
function soundOf(c: Clip, a: Asset): Span[] {
  if (!a.words?.length) return [{ start: c.start, end: clipEnd(c) }];
  const srcEnd = c.in + c.duration * c.speed;
  const out: Span[] = [];
  for (const w of a.words) {
    if (w.end <= c.in || w.start >= srcEnd) continue;
    const start = sourceToTimeline(c, Math.max(c.in, w.start))!;
    const end = sourceToTimeline(c, Math.min(srcEnd, w.end))!;
    if (end > start) out.push({ start, end });
  }
  return out;
}

/**
 * Where someone is heard speaking (µs, sorted, not overlapping): spoken words, or whole clips without a transcript,
 * joined across pauses shorter than SPEECH_GAP, then widened by SPEECH_LEAD before and SPEECH_LAG after.
 */
export function speechSpans(p: Pick<Project, "tracks" | "assets">): Span[] {
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const sound: Span[] = [];
  for (const t of p.tracks) {
    for (const c of t.clips) {
      if (!isSpeakingClip(t, c) || c.duck === false) continue;
      const a = assets.get(c.assetId!);
      if (a && hasSound(a)) sound.push(...soundOf(c, a));
    }
  }
  sound.sort((x, y) => x.start - y.start);
  const joined: Span[] = [];
  for (const s of sound) {
    const last = joined[joined.length - 1];
    if (last && s.start - last.end < SPEECH_GAP) last.end = Math.max(last.end, s.end);
    else joined.push({ ...s });
  }
  return joined.map((s) => ({ start: Math.max(0, s.start - SPEECH_LEAD), end: s.end + SPEECH_LAG }));
}

/** How low the music goes under speech: 1 (not at all) when ducking is switched off. */
export const duckLevel = (s: Pick<Settings, "duckTo" | "ducking">) => (s.ducking === false ? 1 : s.duckTo);

/** Whether a music clip follows the ducking. */
export const ducks = (t: Track, c: Clip) => t.kind === "music" && c.duck !== false;

/** Music level at `t` (µs): 1, or down to `duckTo` while someone speaks, with the same ramps in preview and export. */
export function duckGain(spans: readonly Span[], t: number, duckTo: number): number {
  let dip = 0;
  for (const s of spans) {
    if (s.start > t) break;
    if (t > s.end + DUCK_UP) continue;
    const down = Math.min(1, (t - s.start) / DUCK_DOWN);
    const up = Math.min(1, (s.end + DUCK_UP - t) / DUCK_UP);
    dip = Math.max(dip, Math.min(down, up));
  }
  return 1 - (1 - duckTo) * dip;
}

export interface GainPoint { t: number; gain: number }

/**
 * The music level between `from` and `to` as straight lines between these points (drawn on the timeline, and
 * written into the export). Empty when the music never goes down there.
 */
export function duckPoints(spans: readonly Span[], from: number, to: number, duckTo: number): GainPoint[] {
  if (duckTo >= 1) return [];
  const times = new Set<number>();
  for (const s of spans) {
    if (s.end + DUCK_UP < from || s.start > to) continue;
    for (const t of [s.start, s.start + DUCK_DOWN, s.end, s.end + DUCK_UP]) if (t > from && t < to) times.add(t);
  }
  if (!times.size) return duckGain(spans, from, duckTo) < 1 ? [{ t: from, gain: duckGain(spans, from, duckTo) }, { t: to, gain: duckGain(spans, to, duckTo) }] : [];
  return [from, ...[...times].sort((a, b) => a - b), to].map((t) => ({ t, gain: duckGain(spans, t, duckTo) }));
}
