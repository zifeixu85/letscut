import type { Word } from "./model.ts";

export type CleanKind = "filler" | "pause" | "retake";

export interface CleanSuggestion {
  kind: CleanKind;
  /** source range (µs) */
  start: number;
  end: number;
  text: string;
  reason: string;
  /** delete = safe to remove; check = needs a human decision */
  action: "delete" | "check";
}

export interface CleanOptions {
  /** pauses longer than this are tightened (µs) */
  pauseOver?: number;
  /** how much silence to keep at a tightened pause (µs) */
  keepPause?: number;
  fillers?: string[];
  detectRetakes?: boolean;
}

export const DEFAULT_FILLERS = ["嗯", "呃", "额", "啊", "唔", "那个", "这个这个", "就是说", "然后呢", "对吧对吧"];
const PURE_FILLER = new Set(["嗯", "呃", "额", "唔"]);
const SENTENCE_END = /[。！？!?；;，,]$/;

const strip = (s: string) => s.replace(/[\s，。！？、；：,.!?;:…"“”']/g, "");

/** Find filler words, overlong pauses and repeated takes in a word-level transcript. */
export function analyzeSpeech(words: Word[], opts: CleanOptions = {}): CleanSuggestion[] {
  const pauseOver = opts.pauseOver ?? 700_000;
  const keepPause = opts.keepPause ?? 250_000;
  const fillers = opts.fillers ?? DEFAULT_FILLERS;
  const out: CleanSuggestion[] = [];

  // fillers may span several tokens (e.g. 就是 + 说); match up to 3 consecutive tokens
  for (let i = 0; i < words.length; i++) {
    for (let n = 3; n >= 1; n--) {
      if (i + n > words.length) continue;
      const span = words.slice(i, i + n);
      const t = strip(span.map((w) => w.text).join(""));
      if (!t || !fillers.includes(t)) continue;
      const first = span[0]!;
      const last = span[n - 1]!;
      const prevGap = i > 0 ? first.start - words[i - 1]!.end : Infinity;
      const nextGap = i + n < words.length ? words[i + n]!.start - last.end : Infinity;
      const endsWithComma = /[，,、]$/.test(last.text);
      // pure hesitation sounds are always safe; word-like fillers only when set off by a pause or comma
      if (PURE_FILLER.has(t) || prevGap > 120_000 || nextGap > 120_000 || endsWithComma) {
        out.push({ kind: "filler", start: first.start, end: last.end, text: span.map((w) => w.text).join(""), reason: `口癖「${t}」`, action: PURE_FILLER.has(t) ? "delete" : "check" });
        i += n - 1;
        break;
      }
    }
  }

  for (let i = 0; i < words.length - 1; i++) {
    const gap = words[i + 1]!.start - words[i]!.end;
    if (gap > pauseOver) {
      const s = words[i]!.end + Math.round(keepPause / 2);
      const e = words[i + 1]!.start - Math.round(keepPause / 2);
      out.push({ kind: "pause", start: s, end: e, text: `停顿 ${(gap / 1e6).toFixed(1)}s`, reason: `停顿超过 ${(pauseOver / 1e6).toFixed(1)}s，收紧到 ${(keepPause / 1e6).toFixed(2)}s`, action: "delete" });
    }
  }

  if (opts.detectRetakes !== false) out.push(...findRetakes(words));
  return out.sort((a, b) => a.start - b.start);
}

interface Sentence { start: number; end: number; text: string }

export function sentences(words: Word[], gapBreak = 600_000): Sentence[] {
  const out: Sentence[] = [];
  let cur: Sentence | null = null;
  words.forEach((w, i) => {
    const gap = i > 0 ? w.start - words[i - 1]!.end : 0;
    if (cur && gap > gapBreak) { out.push(cur); cur = null; }
    if (!cur) cur = { start: w.start, end: w.end, text: "" };
    cur.text += w.text;
    cur.end = w.end;
    if (SENTENCE_END.test(w.text)) { out.push(cur); cur = null; }
  });
  if (cur) out.push(cur);
  return out;
}

function bigrams(s: string): Set<string> {
  const t = strip(s);
  const set = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) set.add(t.slice(i, i + 2));
  return set;
}

/** Dice coefficient over character bigrams (symmetric; short clauses no longer score 1.0 against long ones). */
export function similarity(a: string, b: string): number {
  const x = bigrams(a);
  const y = bigrams(b);
  if (!x.size || !y.size) return 0;
  let inter = 0;
  for (const g of x) if (y.has(g)) inter++;
  return (2 * inter) / (x.size + y.size);
}

/** A sentence that is re-said shortly after (similar or a false start) is a retake: keep the last take. */
function findRetakes(words: Word[]): CleanSuggestion[] {
  const ss = sentences(words);
  const out: CleanSuggestion[] = [];
  for (let i = 0; i < ss.length - 1; i++) {
    const a = ss[i]!;
    for (let j = i + 1; j <= Math.min(i + 2, ss.length - 1); j++) {
      const b = ss[j]!;
      const ta = strip(a.text);
      const tb = strip(b.text);
      if (ta.length < 4) continue;
      // false start: the next clause restarts with the same opening and goes further
      const falseStart = ta.length >= 4 && tb.startsWith(ta.slice(0, Math.min(6, ta.length))) && ta.length < tb.length;
      const lengthRatio = Math.min(ta.length, tb.length) / Math.max(ta.length, tb.length);
      const sim = similarity(a.text, b.text);
      if (falseStart || (sim >= 0.7 && lengthRatio >= 0.6)) {
        out.push({
          kind: "retake",
          start: a.start,
          end: j === i + 1 ? b.start : ss[i + 1]!.start,
          text: a.text,
          reason: falseStart ? "说到一半重新开始，保留后一遍" : `与后面一句相似度 ${(sim * 100).toFixed(0)}%，疑似重录，保留最后一遍`,
          action: falseStart || (sim >= 0.9 && lengthRatio >= 0.8) ? "delete" : "check",
        });
        break;
      }
    }
  }
  return out;
}
