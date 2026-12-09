import type { Clip, Project, Track } from "../model.ts";
import { clipGeometry } from "../visuals/layout.ts";
import { clockOf, findingOf, type Finding, type Hit } from "./model.ts";

/**
 * 卡点: a sound effect or a graphic that pops in on a word should land on that word. People notice sound off the
 * picture from about a tenth of a second; here a hit is off when it is OFF_MS to WINDOW_MS away from the nearest
 * spoken word (further away it was not meant for a word). Which word it was meant for is worked out (the nearest),
 * the milliseconds are measured.
 */

const US = 1_000_000;
/** closer than this (seconds) is on the word */
export const OFF_S = 0.08;
/** a picture may come in a little before its word (the eye leads the ear); this much early is still on it */
export const MOTION_EARLY_S = 0.15;
/** further than this it is not aimed at a word at all */
export const WINDOW_S = 0.35;

/** a word heard at `t` seconds for `d` seconds */
export interface Spoken { t: number; text: string; d?: number }

const heard = (t: Track) => !t.muted && (t.volume ?? 1) > 0;

/** Clips whose sound is a voice that is heard: the voice track, and footage with its own sound on (not a muted copy). */
function speakingClips(p: Project): Clip[] {
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  return p.tracks.filter((t) => (t.kind === "voice" || t.kind === "video") && heard(t)).flatMap((t) => t.clips).filter((c) => {
    const a = c.assetId ? assets.get(c.assetId) : undefined;
    return Boolean(a) && c.volume > 0 && !c.sync && a!.role !== "graphic" && (a!.kind === "audio" || a!.hasAudio);
  });
}

/**
 * When each word is heard on the timeline (seconds): from the voice's transcript; when a voice is heard but not
 * transcribed yet, from the captions' word timings (they follow that voice). Nothing heard speaking (no voice, or its
 * track muted: a music-and-text version) means no words, even when the captions carry timings.
 */
export function spokenWords(p: Project): Spoken[] {
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const speaking = speakingClips(p);
  if (!speaking.length) return [];
  const voice = speaking.flatMap((c) => {
    const a = c.assetId ? assets.get(c.assetId) : undefined;
    if (!a?.words?.length) return [];
    const from = c.in;
    const to = c.in + c.duration * c.speed;
    return a.words.filter((w) => w.start >= from && w.start < to).map((w) => ({ t: (c.start + (w.start - from) / c.speed) / US, text: w.text, d: (w.end - w.start) / c.speed / US }));
  });
  if (voice.length) return voice.sort((a, b) => a.t - b.t);
  return p.tracks.filter((t) => t.kind === "caption" && !t.hidden).flatMap((t) => t.clips)
    .flatMap((c) => (c.words ?? []).map((w) => ({ t: (c.start + w.t) / US, text: w.text, d: w.d / US }))).sort((a, b) => a.t - b.t);
}

export interface Beat { t: number; what: string; kind: "sound" | "motion" }

/**
 * The beats held to words. In an explainer (storyboard-direction.md「第三轮」) sound effects follow what happens in the
 * picture and the music's beat, not the words, so only pops are held to words there.
 */
export const heldToWords = (all: readonly Beat[], film: "explainer" | "talking" | null | undefined): Beat[] =>
  film === "explainer" ? all.filter((b) => b.kind === "motion") : [...all];

/**
 * Moments meant to hit something: sound effects (where the sound really starts: `onsets` gives seconds into each
 * file before it is heard) and graphics or titles popping in.
 */
export function beats(p: Project, onsets: ReadonlyMap<string, number> = new Map()): Beat[] {
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const name = (c: Clip) => c.label ?? (c.assetId ? assets.get(c.assetId)?.name : undefined) ?? c.text ?? "";
  const sounds = p.tracks.filter((t) => t.kind === "sfx" && heard(t)).flatMap((t) => t.clips).filter((c) => c.volume > 0).map((c) => {
    const into = Math.max(0, (onsets.get(c.assetId ?? "") ?? 0) * US - c.in) / c.speed;
    return { t: (c.start + Math.min(into, c.duration)) / US, what: name(c), kind: "sound" as const };
  });
  const canvas = { width: p.settings.width, height: p.settings.height };
  // a graphic filling most of the frame is a new scene, not something popping in on a word
  const pops = (t: Track, c: Clip) => {
    const a = c.assetId ? assets.get(c.assetId) : undefined;
    if (a?.role !== "graphic") return false;
    const { box } = clipGeometry(canvas, t.kind, c, a);
    const w = Math.max(0, Math.min(box.x + box.w, canvas.width) - Math.max(box.x, 0));
    const h = Math.max(0, Math.min(box.y + box.h, canvas.height) - Math.max(box.y, 0));
    return (w * h) / (canvas.width * canvas.height) < 0.5;
  };
  const motion = p.tracks.filter((t) => (t.kind === "overlay" || t.kind === "text") && !t.hidden).flatMap((t) => t.clips.map((c) => ({ t, c })))
    .filter(({ t, c }) => t.kind === "text" || pops(t, c))
    .map(({ c }) => ({ t: c.start / US, what: name(c), kind: "motion" as const }));
  return [...sounds, ...motion].filter((b) => b.t > 0.05);
}

const shortName = (s: string) => {
  const base = s.replace(/\.[a-z0-9]{2,4}$/i, "").trim();
  return base.length > 10 ? `${base.slice(0, 10)}…` : base;
};

export function syncFindings(words: readonly Spoken[], hits: readonly Beat[]): Finding[] {
  if (!words.length) return [];
  const off: Hit[] = [];
  for (const b of hits) {
    let best: Spoken | undefined;
    for (const w of words) if (!best || Math.abs(w.t - b.t) < Math.abs(best.t - b.t)) best = w;
    if (!best) continue;
    const d = b.t - best.t;
    const early = b.kind === "motion" ? MOTION_EARLY_S : OFF_S;
    if ((d < 0 ? -d < early : d < OFF_S) || Math.abs(d) > WINDOW_S) continue;
    const ms = Math.round(Math.abs(d) * 1000);
    const what = b.kind === "sound" ? `音效「${shortName(b.what)}」` : `「${shortName(b.what)}」出现`;
    off.push({ t: b.t, note: `${clockOf(b.t)} ${what}比「${best.text.trim()}」${d > 0 ? "晚" : "早"} ${ms} 毫秒` });
  }
  return findingOf("suggest", "sync", "卡点没对上", off, { how: "把它挪到对应那个字开始的时刻", basis: "inferred" });
}
