import { clipEnd, type Asset, type Clip, type Project, type Track } from "./model.ts";

/**
 * Short fades at hard seams in speech. A clip that starts or ends inside its source joins two sounds that were
 * never next to each other; without a fade the waveform jumps there and clicks. 10 ms removes most clicks, 20 ms
 * nearly all of them; longer fades only eat into the short silences cut points are placed in
 * (src/core/cut-points.ts keeps every cut point at least this far inside silence).
 *
 * These fades are not stored on the clip: `fadeIn` / `fadeOut` are the user's own, shown and edited in the
 * inspector and in 剪映, and a stored seam fade would go stale when clips move. Preview, export and the 剪映 draft
 * all ask `audioFades`, so they agree.
 */
export const SEAM_FADE_US = 20_000;

/** edges this close count as touching / as the source's own start or end */
const TOUCH_US = 1_000;
const SPEECH_TRACKS = new Set<Track["kind"]>(["video", "voice"]);

export interface AudioFades {
  fadeIn: number;
  fadeOut: number;
}

const sourceEnd = (c: Clip) => c.in + Math.round(c.duration * c.speed);
const touches = (a: Clip, b: Clip) => Math.abs(clipEnd(a) - b.start) <= TOUCH_US;
/** b carries on exactly where a stopped in the same source: a split, not a cut */
const continues = (a: Clip, b: Clip) => a.assetId === b.assetId && a.speed === b.speed && touches(a, b) && Math.abs(sourceEnd(a) - b.in) <= TOUCH_US;
/** a transition into the next clip handles that seam itself */
const bridged = (a: Clip, b: Clip) => Boolean(a.transition && !a.transition.disabled && touches(a, b));
const audible = (a: Asset | undefined): a is Asset => Boolean(a && a.kind !== "image" && (a.kind === "audio" || a.hasAudio));

/** The fades every clip of a track plays its sound with: the user's own, raised to SEAM_FADE_US at hard seams. */
export function trackAudioFades(p: Project, track: Track): Map<string, AudioFades> {
  const out = new Map<string, AudioFades>();
  const playing = track.clips.filter((c) => !c.disabled).sort((a, b) => a.start - b.start);
  for (const c of track.clips) out.set(c.id, { fadeIn: c.fadeIn, fadeOut: c.fadeOut });
  playing.forEach((c, i) => {
    const asset = c.assetId ? p.assets.find((a) => a.id === c.assetId) : undefined;
    if (!audible(asset) || !(SPEECH_TRACKS.has(track.kind) || c.sync)) return;
    const prev = playing[i - 1];
    const next = playing[i + 1];
    const seam = Math.min(SEAM_FADE_US, Math.floor(c.duration / 2));
    const startsInside = c.in > TOUCH_US && !(prev && (continues(prev, c) || bridged(prev, c)));
    const endsInside = sourceEnd(c) < asset.duration - TOUCH_US && !(next && (continues(c, next) || bridged(c, next)));
    out.set(c.id, {
      fadeIn: startsInside ? Math.max(c.fadeIn, seam) : c.fadeIn,
      fadeOut: endsInside ? Math.max(c.fadeOut, seam) : c.fadeOut,
    });
  });
  return out;
}

/** Where clips of a track meet with a jump in their sound: speech that was never next to each other (a cut). */
export function hardSeams(p: Project, track: Track): Array<{ at: number; left: Clip; right: Clip }> {
  const playing = track.clips.filter((c) => !c.disabled).sort((a, b) => a.start - b.start);
  const out: Array<{ at: number; left: Clip; right: Clip }> = [];
  for (let i = 1; i < playing.length; i++) {
    const left = playing[i - 1]!;
    const right = playing[i]!;
    if (!(SPEECH_TRACKS.has(track.kind) || (left.sync && right.sync))) continue;
    if (!touches(left, right) || continues(left, right) || bridged(left, right)) continue;
    const audibleBoth = [left, right].every((c) => audible(c.assetId ? p.assets.find((a) => a.id === c.assetId) : undefined));
    if (audibleBoth) out.push({ at: right.start, left, right });
  }
  return out;
}

/** The fades one clip plays its sound with (see trackAudioFades). */
export function audioFades(p: Project, track: Track, clip: Clip): AudioFades {
  return trackAudioFades(p, track).get(clip.id) ?? { fadeIn: clip.fadeIn, fadeOut: clip.fadeOut };
}

/** How loud a clip's sound is at a timeline moment under its fades (0–1), as the preview applies them. */
export function fadeGain(fades: AudioFades, clip: Clip, at: number): number {
  const fadeIn = fades.fadeIn ? Math.min(1, (at - clip.start) / fades.fadeIn) : 1;
  const fadeOut = fades.fadeOut ? Math.min(1, (clipEnd(clip) - at) / fades.fadeOut) : 1;
  return Math.max(0, Math.min(fadeIn, fadeOut));
}
