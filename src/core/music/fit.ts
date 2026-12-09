/**
 * Fitting a piece of music to a span of the edit: play it as it is,
 * stop on a bar line, line its ending up with a landing point (backtiming), cut whole bars out of the middle, or
 * repeat whole bars. Pure: times are integer µs from the start of the music (segments) or of the span (offset, land).
 * A plan with one segment is an ordinary clip; the server renders a plan with several segments into one file.
 */

/** A beat grid as the remix workbench's analyzeBeats returns it (src/workbenches/remix/engine/beats.ts). */
export interface MusicGrid {
  bpm: number;
  /** beat times (µs) */
  beats: number[];
  /** indexes into `beats` that start a bar */
  downbeats: number[];
  /** 0..1 loudness of each beat interval */
  energy: number[];
  /** 0..1 how clear the pulse is */
  confidence: number;
  duration: number;
}

export interface MusicShape {
  duration: number;
  /** null when the music was not analysed */
  grid: MusicGrid | null;
  /** the music really ends: `at` is its last hit (where the decay starts), `tail` the decay after it; absent when it just stops */
  ending?: { at: number; tail: number };
  /** one feature vector per bar (bar k starts at downbeat k), for finding places where two bars sound alike */
  barFeatures?: number[][];
}

export type FitMode = "as-is" | "trim" | "backtime" | "cut" | "loop";

export interface FitTarget {
  /** length of the span to fill (µs) */
  length: number;
  /** where in the span the music should end (its last hit, or the bar it stops on); default: the end of the span */
  land?: number;
  mode?: FitMode | "auto";
}

export interface FitPlan {
  mode: FitMode;
  /** pieces of the music played back to back; neighbours overlap by `crossfade` (equal power) */
  segments: Array<{ from: number; to: number }>;
  crossfade: number;
  /** where the music starts in the span */
  offset: number;
  fadeIn: number;
  fadeOut: number;
  /** played length (offset + length ≤ the span) */
  length: number;
  /** one line for the AI and the user */
  why: string;
}

const S = 1_000_000;
/** music within this much of the span plays as it is */
export const AS_IS_TOLERANCE = 500_000;
/** below this pulse clarity bar lines are not trusted */
export const CLEAR = 0.4;
const SHORT_FADE = 300_000;
const ENTRY_FADE = S;
const END_FADE = 1_500_000;

const sec = (us: number) => (Math.round(us / 100_000) / 10).toString();
const beatLength = (g: MusicGrid) => 60e6 / g.bpm;

/** Whether the bar lines of this grid can be trusted. */
export const clearGrid = (g: MusicGrid | null | undefined): g is MusicGrid => Boolean(g && g.bpm > 0 && g.confidence >= CLEAR && g.downbeats.length >= 4);

/** Times (µs) where bars start. */
export const barLines = (g: MusicGrid): number[] => g.downbeats.map((i) => g.beats[i]).filter((t): t is number => t !== undefined);

/** Crossfade at a seam: one beat (120–600 ms) on a clear grid, otherwise 2 s; even, so half of it is whole µs. */
export const seamFade = (g: MusicGrid | null): number => (clearGrid(g) ? 2 * Math.round(Math.min(600_000, Math.max(120_000, beatLength(g))) / 2) : 2 * S);

/** How different two bars sound: 1 − cosine of their feature vectors (0 = the same). */
export function barDistance(a: readonly number[] | undefined, b: readonly number[] | undefined): number {
  if (!a || !b || a.length !== b.length) return 1;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i]! * b[i]!; na += a[i]! * a[i]!; nb += b[i]! * b[i]!; }
  return na && nb ? 1 - dot / Math.sqrt(na * nb) : 1;
}

/** Bar loudness from the grid's per-beat energy, as one-number features when no better ones were measured. */
function energyFeatures(g: MusicGrid): number[][] {
  return g.downbeats.map((d, k) => {
    const next = g.downbeats[k + 1] ?? g.beats.length;
    const e = g.energy.slice(d, next);
    return [e.length ? e.reduce((s, x) => s + x, 0) / e.length : 0, 1];
  });
}

/** Plan how to fit `music` into the span (`mode` "auto" or absent picks the way, §6.2). */
export function planFit(music: MusicShape, target: FitTarget): FitPlan {
  if (!(music.duration > 0) || !(target.length > 0)) throw new Error("音乐和要铺的长度都要大于 0");
  const t: FitTarget = { ...target, land: target.land === undefined ? undefined : Math.min(Math.max(0, target.land), target.length) };
  const mode = t.mode && t.mode !== "auto" ? t.mode : chooseMode(music, t);
  if (mode === "as-is") return whole(asIs(music, t));
  if (mode === "trim") return whole(trim(music, t));
  if (mode === "backtime") return whole(music.ending ? backtime(music, t) : trim(music, t));
  if (mode === "cut") return whole(cut(music, t) ?? (music.ending ? backtime(music, t) : trim(music, t)));
  return whole(loop(music, t));
}

/** Every time of a plan in whole µs (the timeline takes nothing else; a bar is rarely a whole number of µs). */
function whole(p: FitPlan): FitPlan {
  const r = Math.round;
  return { ...p, segments: p.segments.map((s) => ({ from: r(s.from), to: r(s.to) })), crossfade: r(p.crossfade), offset: r(p.offset), fadeIn: r(p.fadeIn), fadeOut: r(p.fadeOut), length: r(p.length) };
}

function chooseMode(m: MusicShape, t: FitTarget): FitMode {
  const D = m.duration, L = t.length;
  if (Math.abs(D - L) <= AS_IS_TOLERANCE && t.land === undefined) return "as-is";
  if (D < L) return "loop";
  if (m.ending) return clearGrid(m.grid) ? "cut" : "backtime";
  return "trim";
}

function asIs(m: MusicShape, t: FitTarget): FitPlan {
  const end = Math.min(m.duration, t.length);
  return { mode: "as-is", segments: [{ from: 0, to: end }], crossfade: 0, offset: 0, fadeIn: SHORT_FADE, fadeOut: m.duration > end ? Math.min(END_FADE, end) : SHORT_FADE, length: end, why: "时长正合适，原样铺上" };
}

/** Stop on the last bar line before the landing point and fade over (at most) one bar. */
function trim(m: MusicShape, t: FitTarget): FitPlan {
  const land = Math.min(t.land ?? t.length, m.duration);
  if (!clearGrid(m.grid)) {
    const end = Math.min(m.duration, t.length, land + END_FADE / 2);
    const fade = Math.min(END_FADE, end);
    return { mode: "trim", segments: [{ from: 0, to: end }], crossfade: 0, offset: 0, fadeIn: SHORT_FADE, fadeOut: fade, length: end, why: `节拍不清楚：在 ${sec(end)} 秒处淡出收尾` };
  }
  const bar = 4 * beatLength(m.grid);
  const fade = Math.min(Math.max(S, bar), 2_500_000);
  const lines = barLines(m.grid).filter((x) => x >= bar && x + S <= land);
  const stop = lines.length ? lines[lines.length - 1]! : Math.max(0, land - fade);
  const end = Math.min(m.duration, t.length, stop + fade);
  return { mode: "trim", segments: [{ from: 0, to: end }], crossfade: 0, offset: 0, fadeIn: SHORT_FADE, fadeOut: Math.max(SHORT_FADE, end - stop), length: end, why: `收在 ${sec(stop)} 秒的小节线上，最后一小节淡出` };
}

/** Line the music's own ending up with the landing point; it comes in mid-way with a fade. */
function backtime(m: MusicShape, t: FitTarget): FitPlan {
  const { at: hit, tail } = m.ending!;
  const land = t.land ?? Math.max(0, t.length - tail);
  let from = hit - land;
  let offset = 0;
  if (from < 0) { offset = -from; from = 0; }
  const end = Math.min(m.duration, from + (t.length - offset));
  const cutTail = end < m.duration;
  return {
    mode: "backtime", segments: [{ from, to: end }], crossfade: 0, offset,
    fadeIn: from > 0 ? ENTRY_FADE : SHORT_FADE, fadeOut: cutTail ? Math.min(END_FADE, Math.max(SHORT_FADE, end - hit)) : SHORT_FADE,
    length: end - from, why: `音乐自己的结尾对准 ${sec(offset + hit - from)} 秒${from > 0 ? `，从曲子的 ${sec(from)} 秒淡入` : ""}`,
  };
}

/**
 * Keep the beginning and the ending, take whole bars out of the middle: the two bar lines of the seam are chosen
 * where the bars before them (and after them) sound most alike. Null when the middle is too short to cut.
 */
function cut(m: MusicShape, t: FitTarget): FitPlan | null {
  if (!clearGrid(m.grid)) return null;
  const g = m.grid;
  const lines = barLines(g);
  const bar = 4 * beatLength(g);
  const x = seamFade(g);
  const features = m.barFeatures?.length === lines.length ? m.barFeatures : energyFeatures(g);
  const D = m.duration;
  const hit = m.ending?.at ?? D;
  // without a landing point the music starts at 0 and may end up to a bar early; with one, its last hit lands on it
  const need = t.land !== undefined && m.ending ? hit - t.land : D - t.length;
  if (need <= 0) return null;
  const keepIntro = 2 * bar, keepOutro = hit - 2 * bar;
  let best: { i: number; j: number; removed: number; cost: number } | null = null;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]! < keepIntro) continue;
    for (let j = i + 1; j < lines.length; j++) {
      const removed = lines[j]! - lines[i]!;
      if (removed < need) continue;
      if (lines[j]! > keepOutro) break;
      const cost = barDistance(features[i - 1], features[j - 1]) + barDistance(features[i], features[j]);
      // the fewest bars removed first (within half a bar), then the best-matching seam
      if (!best || removed < best.removed - bar / 2 || (Math.abs(removed - best.removed) <= bar / 2 && cost < best.cost)) best = { i, j, removed, cost };
      break;
    }
  }
  if (!best) return null;
  const a = lines[best.i]!, b = lines[best.j]!;
  const played = D - best.removed;
  const offset = t.land !== undefined && m.ending ? Math.max(0, t.land - (hit - best.removed)) : 0;
  const length = Math.min(played, t.length - offset);
  const cutTail = length < played;
  return {
    mode: "cut", segments: [{ from: 0, to: a + x / 2 }, { from: b - x / 2, to: D }], crossfade: x, offset,
    fadeIn: SHORT_FADE, fadeOut: cutTail ? Math.min(END_FADE, length) : SHORT_FADE, length,
    why: `剪掉中间 ${sec(best.removed)} 秒（${sec(a)}–${sec(b)} 秒，整小节），开头和结尾都保留`,
  };
}

/**
 * Repeat whole bars: the loop runs from bar line `a` to bar line `b`, chosen where the bars before them sound alike,
 * so jumping from `b` back to `a` is not heard; the music's own ending plays last. On an unclear grid the whole piece
 * repeats with a 2 s crossfade.
 */
function loop(m: MusicShape, t: FitTarget): FitPlan {
  const D = m.duration, L = t.length;
  const g = m.grid;
  if (clearGrid(g)) {
    const lines = barLines(g);
    const bar = 4 * beatLength(g);
    const x = seamFade(g);
    const features = m.barFeatures?.length === lines.length ? m.barFeatures : energyFeatures(g);
    const limit = (m.ending?.at ?? D) - bar;
    // the longest loop whose seam is not clearly worse: long loops repeat less and need fewer pieces
    const pairs: Array<{ i: number; j: number; cost: number }> = [];
    for (let i = 1; i < lines.length; i++) {
      for (let j = i + 2; j < lines.length && lines[j]! <= limit; j++) {
        pairs.push({ i, j, cost: barDistance(features[i - 1], features[j - 1]) + barDistance(features[i], features[j]) });
      }
    }
    let best: { i: number; j: number; cost: number } | null = null;
    if (pairs.length) {
      const longest = Math.max(...pairs.map((q) => q.j - q.i));
      for (const min of [Math.floor(longest / 2), 8, 4, 2]) {
        const tier = pairs.filter((q) => q.j - q.i >= min);
        if (!tier.length) continue;
        const pick = tier.reduce((x, y) => (y.cost < x.cost - 1e-9 || (Math.abs(y.cost - x.cost) <= 1e-9 && y.j - y.i > x.j - x.i) ? y : x));
        if (pick.cost <= 0.6 || min === 2) { best = pick; break; }
      }
    }
    if (best) {
      const a = lines[best.i]!, b = lines[best.j]!, period = b - a;
      const extra = L - D;
      let n = Math.max(1, Math.ceil(extra / period));
      // keep the natural ending when stopping one loop short leaves at most two bars of silence
      if (m.ending && n > 1 && extra - (n - 1) * period <= 2 * bar) n -= 1;
      const segments = [{ from: 0, to: b + x / 2 }];
      for (let k = 1; k < n; k++) segments.push({ from: a - x / 2, to: b + x / 2 });
      segments.push({ from: a - x / 2, to: D });
      const played = D + n * period;
      const length = Math.min(played, L);
      return {
        mode: "loop", segments, crossfade: x, offset: 0, fadeIn: SHORT_FADE, fadeOut: length < played ? Math.min(END_FADE, length) : SHORT_FADE, length,
        why: `把 ${sec(a)}–${sec(b)} 秒这 ${best.j - best.i} 小节循环 ${n} 次${length < played ? "，到片尾淡出" : "，最后用曲子自己的结尾收"}`,
      };
    }
  }
  const x = Math.min(2 * S, Math.floor(D / 4));
  const segments = [{ from: 0, to: D }];
  let played = D;
  while (played < L) { segments.push({ from: 0, to: D }); played += D - x; }
  const length = Math.min(played, L);
  return { mode: "loop", segments, crossfade: x, offset: 0, fadeIn: SHORT_FADE, fadeOut: Math.min(END_FADE, length), length, why: `整首重复 ${segments.length} 遍（接缝交叉淡化 ${sec(x)} 秒），到片尾淡出` };
}

/** Played length of a plan's segments joined with its crossfade (before trimming to `length`). */
export const playedLength = (p: Pick<FitPlan, "segments" | "crossfade">): number =>
  p.segments.reduce((s, x) => s + (x.to - x.from), 0) - p.crossfade * Math.max(0, p.segments.length - 1);
