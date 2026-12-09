import type { Asset, Word } from "./model.ts";

/**
 * Word timings for a known script — an AI voiceover's text — so it reads in the transcript like recognized speech.
 * Two ways: spread the script over the parts of the audio that have sound (instant, no model), or align it to what
 * offline recognition heard (exact to the syllable). Either way the words are the script's own text: the transcript
 * shows what was written, not what the recognizer thought it heard.
 */

/** An AI voiceover: its words come from its script (`code`), not from free recognition. */
export function isVoiceover(a: Pick<Asset, "kind" | "role" | "tags" | "code">): boolean {
  return a.kind === "audio" && a.role === "voice" && a.tags.includes("AI 配音") && Boolean(a.code?.trim());
}

/** A word of the script: `text` as written (punctuation attached), `core` what is spoken (for matching and timing). */
export interface ScriptUnit { text: string; core: string }

/** a letter or digit of a script written with spaces between words (not Chinese, Japanese, Thai…) */
const WORD_CH = String.raw`(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}])[\p{L}\p{N}\p{M}])`;
const TOKEN = new RegExp(String.raw`${WORD_CH}+(?:[.'’+-]${WORD_CH}+)*%?|\S`, "gu");
const SPOKEN = /[\p{L}\p{N}]/u;
const OPENING = /^[“‘（(《「『【[]$/u;

/** Han characters one by one, words of other scripts (perché, Ottavio) and numbers whole, punctuation attached to the word before it. */
export function scriptUnits(text: string): ScriptUnit[] {
  const units: ScriptUnit[] = [];
  let lead = "";
  // the text stays as written (full-width punctuation and all); only the matching form is normalized
  for (const [token] of text.matchAll(TOKEN)) {
    if (!SPOKEN.test(token)) {
      const last = units[units.length - 1];
      if (OPENING.test(token) || !last) lead += token;
      else last.text += token;
      continue;
    }
    units.push({ text: lead + token, core: token.normalize("NFKC").toLowerCase() });
    lead = "";
  }
  if (lead && units.length) units[units.length - 1]!.text += lead;
  return units;
}

/** scripts timed a character at a time (a Han character is a syllable; Thai is written without word breaks) */
const SYLLABIC = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}]/u;

/** Roughly how long a word takes to say, in Han syllables. */
function weight(u: ScriptUnit): number {
  if (!/[\p{L}\p{N}]/u.test(u.core) || SYLLABIC.test(u.core)) return [...u.core].length;
  const letters = u.core.match(/\p{L}/gu)?.length ?? 0;
  const digits = u.core.match(/\p{N}/gu)?.length ?? 0;
  return Math.max(0.8, letters / 3 + digits);
}

/** The pause a reader leaves after a word, in Han syllables. */
function pauseAfter(u: ScriptUnit): number {
  if (/[。！？!?…]$/.test(u.text)) return 1.4;
  if (/[，,、；;：:—]$/.test(u.text)) return 0.7;
  return 0;
}

/**
 * Spread the script over `spans` (µs, where the audio has sound), in proportion to how long each word takes to say.
 * With a single span (no silence found) the punctuation's pauses are spread too.
 */
export function spreadScript(text: string, spans: Array<[number, number]>, durationUs: number): Word[] {
  const units = scriptUnits(text);
  if (!units.length) return [];
  const live = spans.filter(([a, b]) => b > a);
  const ranges: Array<[number, number]> = live.length ? live : [[0, durationUs]];
  const total = ranges.reduce((n, [a, b]) => n + b - a, 0);
  const pauses = ranges.length === 1 ? units.map((u, i) => (i < units.length - 1 ? pauseAfter(u) : 0)) : units.map(() => 0);
  const sum = units.reduce((n, u, i) => n + weight(u) + pauses[i]!, 0);
  // position in "spoken time" (the spans laid end to end) → real time
  const real = (x: number, end: boolean): number => {
    let left = (x / sum) * total;
    for (const [a, b] of ranges) {
      const len = b - a;
      if (left < len || (end && left <= len)) return a + left;
      left -= len;
    }
    return ranges[ranges.length - 1]![1];
  };
  let at = 0;
  return units.map((u, i) => {
    const s = real(at, false);
    at += weight(u);
    const e = real(at, true);
    at += pauses[i]!;
    return { start: Math.round(s), end: Math.max(Math.round(s) + 1, Math.round(e)), text: u.text };
  });
}

/** above this many comparisons the script is too long to align character by character */
const MAX_CELLS = 20_000_000;

/**
 * Align the script to recognized words (µs): match their characters in order (longest common subsequence), take the
 * matched characters' times and share the gaps among the characters in between. Returns null when too little of the
 * script was heard to trust it (then spread it instead).
 */
export function alignScript(text: string, heard: Word[], durationUs: number): Word[] | null {
  const units = scriptUnits(text);
  const script = units.flatMap((u, unit) => [...u.core].map((ch) => ({ ch, unit })));
  const rec = heard.flatMap((w) => {
    const chars = [...w.text.normalize("NFKC").toLowerCase()].filter((c) => SPOKEN.test(c));
    const step = (w.end - w.start) / Math.max(1, chars.length);
    return chars.map((ch, k) => ({ ch, t0: w.start + step * k, t1: w.start + step * (k + 1) }));
  });
  const n = script.length;
  const m = rec.length;
  if (!n || !m || n * m > MAX_CELLS) return null;
  // LCS table, then walk it back to pair script characters with heard ones
  const w = m + 1;
  const dp = new Uint16Array((n + 1) * w);
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      dp[i * w + j] = script[i - 1]!.ch === rec[j - 1]!.ch ? dp[(i - 1) * w + j - 1]! + 1 : Math.max(dp[(i - 1) * w + j]!, dp[i * w + j - 1]!);
    }
  }
  const match = new Int32Array(n).fill(-1);
  for (let i = n, j = m; i > 0 && j > 0;) {
    if (script[i - 1]!.ch === rec[j - 1]!.ch && dp[i * w + j] === dp[(i - 1) * w + j - 1]! + 1) { match[i - 1] = j - 1; i--; j--; }
    else if (dp[(i - 1) * w + j]! >= dp[i * w + j - 1]!) i--;
    else j--;
  }
  const matched = match.reduce((k, x) => k + (x >= 0 ? 1 : 0), 0);
  if (matched / n < 0.3) return null;
  // times per script character: matched ones from the recognizer, the rest evenly between their matched neighbours
  const t0 = new Float64Array(n);
  const t1 = new Float64Array(n);
  const first = rec[0]!.t0;
  const last = Math.min(durationUs, rec[m - 1]!.t1);
  for (let i = 0; i < n;) {
    if (match[i]! >= 0) { t0[i] = rec[match[i]!]!.t0; t1[i] = rec[match[i]!]!.t1; i++; continue; }
    let k = i;
    while (k < n && match[k]! < 0) k++;
    const from = i > 0 ? t1[i - 1]! : first;
    const to = k < n ? rec[match[k]!]!.t0 : last;
    const step = Math.max(0, to - from) / (k - i);
    for (let x = i; x < k; x++) { t0[x] = from + step * (x - i); t1[x] = from + step * (x - i + 1); }
    i = k;
  }
  const out: Word[] = [];
  let ci = 0;
  units.forEach((u, unit) => {
    const from = ci;
    while (ci < n && script[ci]!.unit === unit) ci++;
    const prevEnd = out.length ? out[out.length - 1]!.end : 0;
    const start = Math.max(prevEnd, Math.round(t0[from]!));
    out.push({ start, end: Math.max(start + 1, Math.round(t1[ci - 1]!)), text: u.text });
  });
  return out;
}

/** Spoken text of a word list or script, for comparing the two (punctuation and spaces ignored). */
export function spokenText(s: string): string {
  return [...s.normalize("NFKC").toLowerCase()].filter((c) => SPOKEN.test(c)).join("");
}


/**
 * An AI voiceover whose words came from free recognition, not from its script (done that way before voiceovers were
 * timed from their script, 2026-10-30): the recognizer's own spelling (他 for 它, 针 for 帧) and its own word breaks.
 * Words timed from the script have one word per script unit, so an edit in the transcript does not look like this.
 */
export function misheard(a: Asset): boolean {
  if (!isVoiceover(a) || !a.words?.length) return false;
  return spokenText(a.words.map((w) => w.text).join("")) !== spokenText(a.code!) && a.words.length !== scriptUnits(a.code!).length;
}

/**
 * The script's own words on the times the voiceover already has: matched characters keep their times, the rest share
 * the gaps (no recognition needed). When too little matches, the script is spread over the same stretch.
 */
export function wordsFromScript(script: string, words: Word[], durationUs: number): Word[] {
  const aligned = words.length ? alignScript(script, words, durationUs) : null;
  if (aligned?.length) return aligned;
  const span: Array<[number, number]> = words.length ? [[words[0]!.start, words[words.length - 1]!.end]] : [];
  return spreadScript(script, span, durationUs);
}
