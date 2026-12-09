import type { Word } from "./model.ts";

/**
 * Where a cut in speech may really fall. The transcript's word bounds are not enough: recognised words are
 * narrower than the sound (it goes on after a word's end and starts before its start), so a cut at a word bound
 * keeps the onset or the tail of the word it removes. Every cut point is therefore checked against the audio's
 * loudness and moved into silence when there is some within reach.
 *
 * Three tiers for a cut point:
 * - silence: inside a stretch quiet enough and long enough for the seam fade to happen in silence;
 * - valley: no such stretch, but a clear dip between syllables close by (much quieter than the speech around it);
 * - speech: neither, the words run into each other here. Automatic cuts leave such a point alone and ask a person.
 *
 * Levels are relative to each file's own noise floor: a fixed level in dBFS reads soft words as silence in a
 * quiet room and finds no silence at all under a music bed.
 */

/** Loudness over time: one value per frame, in dB (full scale). */
export interface Envelope {
  /** frame step (µs); frame i covers [i·hop, i·hop + win) */
  hop: number;
  win: number;
  db: ArrayLike<number>;
  /** the file's noise floor (dB): the level 10% of the frames are below */
  floor: number;
  /** the level that best separates sound from no sound in this file (dB) */
  split: number;
}

export type CutTier = "silence" | "valley" | "speech";

export const ENVELOPE_HOP_US = 5_000;
export const ENVELOPE_WIN_US = 15_000;
/** quiet = less than this above the floor (and never above the file's sound / no-sound split) */
const QUIET_ABOVE_FLOOR_DB = 9;
/** a cut point stays this far inside a quiet stretch: the seam fade (src/core/seams.ts) then happens in silence */
export const CUT_MARGIN_US = 20_000;
/** how far a cut may reach into a word that is kept: a stop consonant inside a word is quiet too */
const INTO_KEPT_WORD_US = 40_000;
/** a cut moves at most this far, so the pauses around it keep their length */
const MAX_MOVE_US = 300_000;
/** without silence, a dip between syllables is looked for only this close to the cut */
const VALLEY_REACH_US = 120_000;
/** a dip counts when it is this much below the loudest sound near it */
const VALLEY_DEPTH_DB = 15;
const PEAK_SPAN_US = 150_000;
/** a tightened pause must remove at least this much, or it is left as it is */
const MIN_TIGHTEN_US = 100_000;

/** Frame levels of mono PCM samples (−1…1) and the file's floor and sound / no-sound split. */
export function measureEnvelope(samples: ArrayLike<number>, sampleRate: number): Envelope {
  const hop = Math.round((ENVELOPE_HOP_US / 1e6) * sampleRate);
  const win = Math.round((ENVELOPE_WIN_US / 1e6) * sampleRate);
  const frames = samples.length >= win ? Math.floor((samples.length - win) / hop) + 1 : 0;
  // running sum of squares, so each frame costs two lookups
  const sq = new Float64Array(samples.length + 1);
  for (let i = 0; i < samples.length; i++) sq[i + 1] = sq[i]! + samples[i]! * samples[i]!;
  const db = new Float32Array(frames);
  for (let k = 0; k < frames; k++) {
    const a = k * hop;
    db[k] = 10 * Math.log10((sq[a + win]! - sq[a]!) / win + 1e-10);
  }
  return { hop: ENVELOPE_HOP_US, win: ENVELOPE_WIN_US, db, ...levels(db) };
}

/** The floor (10th percentile of the frames) and the sound / no-sound split (Otsu's threshold over the frames). */
export function levels(db: ArrayLike<number>): { floor: number; split: number } {
  if (!db.length) return { floor: -100, split: -100 };
  const sorted = Float32Array.from(db).sort();
  const floor = sorted[Math.floor(0.1 * (sorted.length - 1))]!;
  const lo = sorted[0]!;
  const hi = sorted[sorted.length - 1]!;
  if (hi - lo < 1e-6) return { floor, split: hi };
  const bins = 200;
  const hist = new Float64Array(bins);
  for (const v of sorted) hist[Math.min(bins - 1, Math.floor(((v - lo) / (hi - lo)) * bins))]! += 1;
  const centre = (i: number) => lo + ((i + 0.5) * (hi - lo)) / bins;
  let total = 0;
  let sum = 0;
  for (let i = 0; i < bins; i++) { total += hist[i]!; sum += hist[i]! * centre(i); }
  let w0 = 0;
  let s0 = 0;
  const between = new Float64Array(bins);
  for (let i = 0; i < bins - 1; i++) {
    w0 += hist[i]!;
    s0 += hist[i]! * centre(i);
    const w1 = total - w0;
    if (w0 && w1) between[i] = w0 * w1 * (s0 / w0 - (sum - s0) / w1) ** 2;
  }
  // when the two groups are far apart every threshold between them scores the same: take the middle of that span
  const best = Math.max(...between);
  let first = -1;
  let last = -1;
  between.forEach((v, i) => { if (v >= best * (1 - 1e-9)) { if (first < 0) first = i; last = i; } });
  return { floor, split: centre((first + last) / 2) };
}

/** The level below which a frame counts as quiet. */
export const quietLevel = (env: Envelope): number => Math.min(env.floor + QUIET_ABOVE_FLOOR_DB, env.split);

const frameOf = (env: Envelope, t: number) => Math.round((t - env.win / 2) / env.hop);
const timeOf = (env: Envelope, frame: number) => frame * env.hop + Math.round(env.win / 2);
const clampFrame = (env: Envelope, i: number) => Math.max(0, Math.min(env.db.length - 1, i));

function quietAround(env: Envelope, frame: number, margin: number): boolean {
  if (frame - margin < 0 || frame + margin >= env.db.length) return false;
  const level = quietLevel(env);
  for (let i = frame - margin; i <= frame + margin; i++) if (env.db[i]! >= level) return false;
  return true;
}

function peakNear(env: Envelope, frame: number): number {
  const span = Math.round(PEAK_SPAN_US / env.hop);
  let peak = -Infinity;
  for (let i = clampFrame(env, frame - span); i <= clampFrame(env, frame + span); i++) peak = Math.max(peak, env.db[i]!);
  return peak;
}

/** Quiet stretches between two frames (inclusive), as [first, last] frame pairs. */
function quietRuns(env: Envelope, from: number, to: number): Array<[number, number]> {
  const level = quietLevel(env);
  const out: Array<[number, number]> = [];
  let start = -1;
  for (let i = from; i <= to; i++) {
    const quiet = env.db[i]! < level;
    if (quiet && start < 0) start = i;
    if (!quiet && start >= 0) { out.push([start, i - 1]); start = -1; }
  }
  if (start >= 0) out.push([start, to]);
  return out;
}

/** The words just before and just after a moment (the kept neighbours of a cut point). */
function neighbours(words: readonly Word[], t: number): { before?: Word; after?: Word } {
  let before: Word | undefined;
  let after: Word | undefined;
  for (const w of words) {
    if (w.end <= t + 1_000) before = w;
    if (w.start >= t - 1_000 && !after) after = w;
  }
  return { before, after };
}

/** How far a cut point may move: the gap between the words around it, reaching a little into each. */
function reach(words: readonly Word[], t: number): [number, number] {
  const { before, after } = neighbours(words, t);
  const lo = before ? before.end - INTO_KEPT_WORD_US : t - MAX_MOVE_US;
  const hi = after ? after.start + INTO_KEPT_WORD_US : t + MAX_MOVE_US;
  return [Math.min(lo, t), Math.max(hi, t)];
}

export interface PlacedPoint {
  at: number;
  tier: CutTier;
}

/** Where one cut point should be (source time, µs), and which tier that is. */
export function placePoint(env: Envelope, words: readonly Word[], t: number): PlacedPoint {
  if (!env.db.length) return { at: t, tier: "speech" };
  const margin = Math.ceil(CUT_MARGIN_US / env.hop);
  const here = frameOf(env, t);
  if (quietAround(env, here, margin)) return { at: t, tier: "silence" };
  const [lo, hi] = reach(words, t);
  const from = clampFrame(env, frameOf(env, lo));
  const to = clampFrame(env, frameOf(env, hi));
  const maxMove = Math.round(MAX_MOVE_US / env.hop);
  let best: number | null = null;
  for (const [a, b] of quietRuns(env, from, to)) {
    if (b - a + 1 < 2 * margin + 1) continue;
    const candidate = Math.min(Math.max(here, a + margin), b - margin);
    if (Math.abs(candidate - here) > maxMove) continue;
    if (best === null || Math.abs(candidate - here) < Math.abs(best - here)) best = candidate;
  }
  if (best !== null) return { at: timeOf(env, best), tier: "silence" };
  // no silence: the quietest moment close to the cut, never deep into a kept word
  const near = Math.round(VALLEY_REACH_US / env.hop);
  let low = clampFrame(env, Math.max(from, here - near));
  for (let i = low; i <= clampFrame(env, Math.min(to, here + near)); i++) if (env.db[i]! < env.db[low]!) low = i;
  const tier: CutTier = peakNear(env, low) - env.db[low]! >= VALLEY_DEPTH_DB ? "valley" : "speech";
  return { at: timeOf(env, low), tier };
}

/** Which tier a point already is, without moving it (for seams already on the timeline). */
export function tierAt(env: Envelope, t: number): CutTier {
  if (!env.db.length) return "speech";
  const here = clampFrame(env, frameOf(env, t));
  if (quietAround(env, here, Math.ceil(CUT_MARGIN_US / env.hop))) return "silence";
  return peakNear(env, here) - env.db[here]! >= VALLEY_DEPTH_DB ? "valley" : "speech";
}

export interface PlacedCut {
  start: number;
  end: number;
  tiers: [CutTier, CutTier];
}

/**
 * A cut [start, end) of an asset's source moved to where its ends sound clean. Ends that land in running speech
 * stay where they were (only a person can judge those); a cut that would vanish keeps its original ends.
 */
export function placeCut(env: Envelope, words: readonly Word[], start: number, end: number): PlacedCut {
  const a = placePoint(env, words, start);
  const b = placePoint(env, words, end);
  const s = a.tier === "speech" ? start : a.at;
  const e = b.tier === "speech" ? end : b.at;
  if (e <= s) return { start, end, tiers: [a.tier, b.tier] };
  return { start: s, end: e, tiers: [a.tier, b.tier] };
}

/**
 * A long pause tightened by its sound: only inside the longest quiet stretch of the gap, keeping half of `keep`
 * at each end of it, so a breath or a soft word in the gap is never cut through. Null when that stretch is too
 * short to remove a meaningful amount.
 */
export function tightenPause(env: Envelope, words: readonly Word[], start: number, end: number, keep: number): { start: number; end: number } | null {
  if (!env.db.length) return null;
  const before = neighbours(words, start).before;
  const after = neighbours(words, end).after;
  const from = clampFrame(env, frameOf(env, (before?.end ?? start) - INTO_KEPT_WORD_US));
  const to = clampFrame(env, frameOf(env, (after?.start ?? end) + INTO_KEPT_WORD_US));
  let longest: [number, number] | null = null;
  for (const run of quietRuns(env, from, to)) if (!longest || run[1] - run[0] > longest[1] - longest[0]) longest = run;
  if (!longest) return null;
  const s = timeOf(env, longest[0]) + Math.round(keep / 2);
  const e = timeOf(env, longest[1]) - Math.round(keep / 2);
  return e - s >= MIN_TIGHTEN_US ? { start: s, end: e } : null;
}
