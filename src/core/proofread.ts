import { clipEnd, type Clip, type Project, type Word } from "./model.ts";
import type { OpInput } from "./ops.ts";
import { spokenText } from "./script-words.ts";
import { isSpeakingClip } from "./speech-spans.ts";
import { joinWords, wordGap } from "./word-text.ts";

/**
 * AI proofreading of recognized speech: the recognizer writes homophones and names wrong (针 for 帧),
 * the local AI corrects the wrong characters only. A corrected line is put back on the recognized words character by
 * character, so every word keeps its time; what was heard is remembered so each word can be switched back.
 */

/** A word the proofreading changed: where it is in the recording (µs), what was heard, what it says now. */
export interface ProofMark { start: number; end: number; heard: string; fixed: string }

/** One sentence of recognized words for the prompt: words [from, to) of the asset. */
export interface ProofLine { from: number; to: number; text: string }

const LINE_END = /[。！？!?；;…]$/u;
/** a line is cut here even without punctuation, so a mistake stays in a short line */
const MAX_LINE = 60;
const PAUSE = 700_000;
const SPACE = /\s/u;

/** Recognized words as sentences: at sentence-ending punctuation, a long pause, or 60 characters. */
export function proofLines(words: Word[]): ProofLine[] {
  const lines: ProofLine[] = [];
  let from = 0;
  let text = "";
  words.forEach((w, i) => {
    text += wordGap(text, w.text) + w.text;
    const next = words[i + 1];
    if (!next || LINE_END.test(w.text) || next.start - w.end > PAUSE || [...text].length >= MAX_LINE) {
      lines.push({ from, to: i + 1, text });
      from = i + 1;
      text = "";
    }
  });
  return lines;
}

/** Longest common subsequence of two character lists: pairs of matched indexes, in order. */
function lcsPairs(a: string[], b: string[]): Array<[number, number]> {
  const w = b.length + 1;
  const dp = new Uint16Array((a.length + 1) * w);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i * w + j] = a[i - 1] === b[j - 1] ? dp[(i - 1) * w + j - 1]! + 1 : Math.max(dp[(i - 1) * w + j]!, dp[i * w + j - 1]!);
    }
  }
  const pairs: Array<[number, number]> = [];
  for (let i = a.length, j = b.length; i > 0 && j > 0;) {
    if (a[i - 1] === b[j - 1] && dp[i * w + j] === dp[(i - 1) * w + j - 1]! + 1) { pairs.push([i - 1, j - 1]); i--; j--; }
    else if (dp[(i - 1) * w + j]! >= dp[i * w + j - 1]!) i--;
    else j--;
  }
  return pairs.reverse();
}

/**
 * Character steps from `a` to `b` with the fewest edits, a replaced character counted once (so 医疗 → 一聊 is two
 * characters replaced in place, not 聊 matched further on): [old index, new index], -1 for a side that has none.
 */
function editSteps(a: string[], b: string[]): Array<[number, number]> {
  const w = b.length + 1;
  const dp = new Uint16Array((a.length + 1) * w);
  for (let i = 0; i <= a.length; i++) dp[i * w] = i;
  for (let j = 0; j <= b.length; j++) dp[j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i * w + j] = Math.min(dp[(i - 1) * w + j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1), dp[(i - 1) * w + j]! + 1, dp[i * w + j - 1]! + 1);
    }
  }
  const steps: Array<[number, number]> = [];
  // walking back: a kept character first; then an added one, so it lands after what it was added to (现在，把 / AI)
  for (let i = a.length, j = b.length; i > 0 || j > 0;) {
    const here = dp[i * w + j]!;
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1] && here === dp[(i - 1) * w + j - 1]) steps.push([--i, --j]);
    else if (j > 0 && here === dp[i * w + j - 1]! + 1) steps.push([-1, --j]);
    else if (i > 0 && j > 0 && here === dp[(i - 1) * w + j - 1]! + 1) steps.push([--i, --j]);
    else steps.push([--i, -1]);
  }
  return steps.reverse();
}

/**
 * A corrected line put back on its words: a kept or replaced character stays with the word it was in; an added one
 * (a comma, the I of AI) joins the word before. A word left with nothing is dropped. The words' own spacing stays and
 * the spaces between English words in the corrected line are not put into them. Marks are the words whose spoken text
 * changed (punctuation alone is not a mark).
 */
export function rewriteLine(words: Word[], text: string): { words: Word[]; marks: ProofMark[] } {
  const old: Array<{ ch: string; owner: number }> = words.flatMap((w, k) => [...w.text].map((ch) => ({ ch, owner: k })));
  const next = [...text].filter((ch) => !SPACE.test(ch));
  const texts = words.map(() => "");
  let last = old[0]?.owner ?? 0;
  for (const [i, j] of editSteps(old.map((x) => x.ch), next)) {
    if (i >= 0) last = old[i]!.owner;
    if (i >= 0 && SPACE.test(old[i]!.ch)) texts[last] += old[i]!.ch;
    if (j >= 0) texts[last] += next[j]!;
  }
  const out: Word[] = [];
  const marks: ProofMark[] = [];
  words.forEach((w, k) => {
    const t = texts[k]!;
    if (!t.trim()) return;
    out.push(t === w.text ? w : { ...w, text: t });
    if (spokenText(t) !== spokenText(w.text)) marks.push({ start: w.start, end: w.end, heard: w.text, fixed: t });
  });
  return { words: out, marks };
}

/**
 * Whether a corrected line is still the same sentence with some characters fixed, not a rewrite: most of what was
 * heard is kept and only a few characters changed.
 */
export function plausibleFix(heard: string, fixed: string): boolean {
  const a = [...spokenText(heard)];
  const b = [...spokenText(fixed)];
  if (!b.length || spokenText(heard) === spokenText(fixed)) return false;
  const same = lcsPairs(a, b).length;
  const changed = a.length - same + (b.length - same);
  return same / Math.max(a.length, b.length) >= 0.5 && changed <= Math.max(6, a.length * 0.5);
}

/** Places a mark list adds up to: neighbouring changed words (一针一针 → 一帧一帧) are one place. */
export function placeCount(marks: ProofMark[]): number {
  const sorted = [...marks].sort((a, b) => a.start - b.start);
  return sorted.filter((m, i) => i === 0 || m.start - sorted[i - 1]!.end > 300_000).length;
}

/** A word changed on the timeline (µs, timeline time): `from` → `to`, punctuation ignored. */
export interface TextFix { t0: number; t1: number; from: string; to: string }

/** Where recording time of an asset (or a processed copy of it) plays on the timeline, for each speaking clip. */
export function timelineFixes(p: Project, assetId: string, marks: Array<Pick<ProofMark, "start" | "end" | "heard" | "fixed">>): TextFix[] {
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const out: TextFix[] = [];
  const seen = new Set<string>();
  for (const t of p.tracks) {
    for (const c of t.clips) {
      const a = c.assetId ? assets.get(c.assetId) : undefined;
      if (!a || !isSpeakingClip(t, c)) continue;
      const offset = a.id === assetId ? 0 : a.derivedFrom?.assetId === assetId ? a.derivedFrom.offset : null;
      if (offset === null) continue;
      for (const m of marks) {
        const s = m.start - offset;
        const mid = s + (m.end - m.start) / 2;
        if (mid < c.in || mid >= c.in + c.duration * c.speed) continue;
        const t0 = Math.round(c.start + Math.max(0, s - c.in) / c.speed);
        const t1 = Math.round(Math.min(clipEnd(c), c.start + (m.end - offset - c.in) / c.speed));
        // linked tracks play the same speech at the same time: one fix
        const key = `${t0}:${m.heard}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ t0, t1, from: m.heard, to: m.fixed });
      }
    }
  }
  return out;
}

/** punctuation around a word (他。 / 现在， / others,), not the apostrophe inside don't */
const NOT_SPOKEN = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;

/** Where each caption word starts in the line's text (found one after another; -1 when it is not there). */
function wordStarts(text: string, words: NonNullable<Clip["words"]>): number[] {
  let pos = 0;
  return words.map((w) => {
    const at = text.indexOf(w.text, pos);
    if (at < 0) return -1;
    pos = at + w.text.length;
    return at;
  });
}

/**
 * Changed words changed in the caption lines shown while they are spoken: the lines (breaks, emphasis, translations)
 * stay, only those characters change. A line that does not have the old characters is left alone (it was right).
 */
export function captionFixOps(p: Project, fixes: TextFix[]): OpInput[] {
  const todo = fixes
    .map((f) => ({ ...f, from: f.from.replace(NOT_SPOKEN, ""), to: f.to.replace(NOT_SPOKEN, "") }))
    .filter((f) => f.from && f.from !== f.to)
    .sort((a, b) => a.t0 - b.t0);
  if (!todo.length) return [];
  const ops: OpInput[] = [];
  for (const t of p.tracks) {
    if (t.kind !== "caption") continue;
    for (const c of t.clips) {
      const here = todo.filter((f) => c.start < f.t1 && clipEnd(c) > f.t0);
      if (!here.length || !c.text) continue;
      let text = c.text;
      let words = c.words;
      let cursor = 0;
      for (const f of here) {
        const starts = words ? wordStarts(text, words) : [];
        // the caption word playing then, when the line has word timings, says where in the line to look
        const k = words?.findIndex((w) => c.start + w.t < f.t1 && c.start + w.t + w.d > f.t0 && w.text.includes(f.from)) ?? -1;
        const at = text.indexOf(f.from, k >= 0 && starts[k]! >= 0 ? Math.max(cursor, starts[k]!) : cursor);
        if (at < 0) continue;
        text = text.slice(0, at) + f.to + text.slice(at + f.from.length);
        cursor = at + f.to.length;
        // the caption word with those characters: the one playing then, or else the one they are in
        const hit = k >= 0 ? k : starts.findIndex((st, i) => st >= 0 && st <= at && at < st + words![i]!.text.length && words![i]!.text.includes(f.from));
        if (words && hit >= 0) words = words.map((w, i) => (i === hit ? { ...w, text: w.text.replace(f.from, f.to) } : w));
      }
      if (text !== c.text) ops.push({ type: "updateClip", clipId: c.id, patch: { text, ...(words && words !== c.words ? { words } : {}) } });
    }
  }
  return ops;
}

/** Proofreading marks of an asset as its transcript shows them: its own, or its original's moved to a processed copy. */
export function marksFor(marks: Record<string, ProofMark[]>, asset: { id: string; derivedFrom?: { assetId: string; offset: number } }): ProofMark[] {
  if (marks[asset.id]?.length) return marks[asset.id]!;
  const d = asset.derivedFrom;
  return d ? (marks[d.assetId] ?? []).map((m) => ({ ...m, start: m.start - d.offset, end: m.end - d.offset })) : [];
}

/**
 * What changed between two word lists of the same recording, by time: each old word against the new words that fall
 * inside it (their word breaks may differ). Used when a voiceover's recognized words are replaced by its script.
 */
export function wordChanges(before: Word[], after: Word[]): ProofMark[] {
  return before.flatMap((w) => {
    const inside = after.filter((n) => (n.start + n.end) / 2 >= w.start && (n.start + n.end) / 2 < w.end).map((n) => n.text);
    const fixed = joinWords(inside);
    return fixed && spokenText(fixed) !== spokenText(w.text) ? [{ start: w.start, end: w.end, heard: w.text, fixed }] : [];
  });
}
