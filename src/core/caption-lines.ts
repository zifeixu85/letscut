import { endsWithFullStop } from "./word-text.ts";

/**
 * How speech becomes caption lines: one whole sentence per caption, nearly always on one line. A
 * sentence too long for a line is split at its punctuation, or between words — never inside a word — and never
 * leaves a scrap of a few characters; when there is no good place, it stays one caption on two lines. Parallel
 * phrases (排比) go one per line.
 */

/** A spoken word on the timeline (µs); `text` already carries the space a Latin word needs after another. */
export interface LineWord { s: number; e: number; text: string }

export interface LineOptions {
  /** what one line holds, in Han characters (captionChars) */
  maxChars: number;
  /** the shortest piece a split may leave */
  minChars?: number;
  /** a silence this long (µs) ends a sentence */
  pauseUs?: number;
}

/** What one caption line holds, by canvas shape (横屏 16、竖屏 12). */
export function captionChars(s: { width: number; height: number }): number {
  return s.height > s.width ? 12 : 16;
}

const SENTENCE_END = /[。！？!?；;]["”’」』）)]*$/u;
const CLAUSE_END = /[，,、：:—…]["”’」』）)]*$/u;
const TRAILING = /[，。、；：,.;:\s]+$/u;
const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u;

/** On-screen width in Han characters (Latin letters and digits are about half as wide); a line's trailing punctuation is not shown. */
export function lineWidth(text: string): number {
  let w = 0;
  for (const ch of text.replace(TRAILING, "")) w += WIDE.test(ch) ? 1 : /\s/.test(ch) ? 0.3 : 0.55;
  return w;
}

const widthOf = (ws: readonly LineWord[]) => lineWidth(ws.map((w) => w.text).join(""));

/** Sentences: after 。！？；, a full stop after an English word, or a long silence. */
function sentences(words: readonly LineWord[], pauseUs: number): LineWord[][] {
  const out: LineWord[][] = [];
  let cur: LineWord[] = [];
  words.forEach((w, i) => {
    if (cur.length && w.s - words[i - 1]!.e > pauseUs) { out.push(cur); cur = []; }
    cur.push(w);
    if (SENTENCE_END.test(w.text) || endsWithFullStop(w.text)) { out.push(cur); cur = []; }
  });
  if (cur.length) out.push(cur);
  return out;
}

const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter("zh", { granularity: "word" }) : null;

/** Character offsets inside `text` where a word starts (Chinese word segmentation; every character without it). */
function wordStarts(text: string): Set<number> {
  if (!segmenter) return new Set([...text].map((_, i) => i));
  return new Set([...segmenter.segment(text)].map((s) => s.index));
}

/** What a split costs: at punctuation nothing, between words more than an extra line, inside a word (a last resort) a lot. */
const CUT = { clause: 0, word: 12, inside: 60 } as const;
const LINE = 10;
/** words that lean on what follows (挺|完善, 一个|团队, 把|经验…): a cut right after them splits a phrase */
const LEANS_RIGHT = /[挺很太最更真好非都也就还又才把被给向从对在和与跟及或之每各个套种位些条本件次的地得]$/u;
/** particles that lean on what precedes (…|的, …|了, …|吗) */
const LEANS_LEFT = /^\s?[的地得了着过吗呢吧啊嘛们个些]/u;
/** a natural place to pause: after 了 / 着 / 过, or before a new subject or a connective */
const OPENS = /^\s?(?:我|你|他|她|它|这|那|但|而|所以|因为|如果|可是|然后|于是|结果|后来|其实)/u;

type Cut = keyof typeof CUT;

/** The kind of each place a run can be cut (before word i, 1…n-1). */
function cuts(ws: readonly LineWord[]): Cut[] {
  const starts = wordStarts(ws.map((w) => w.text).join(""));
  const out: Cut[] = ["clause"];
  let offset = 0;
  for (let i = 1; i < ws.length; i++) {
    offset += ws[i - 1]!.text.length;
    const latin = /[A-Za-z0-9]$/.test(ws[i - 1]!.text) && /^[A-Za-z0-9]/.test(ws[i]!.text);
    out.push(CLAUSE_END.test(ws[i - 1]!.text) ? "clause" : !latin && (starts.has(offset) || /^\s/.test(ws[i]!.text)) ? "word" : "inside");
  }
  return out;
}

/** What cutting before word i costs: the kind of place, and whether it splits a phrase or falls where one pauses. */
function cutCost(ws: readonly LineWord[], kind: readonly Cut[], i: number): number {
  const k = kind[i]!;
  // a clause of a character or two is a label for what follows (「找，是定位正确的资料」): keep them together
  if (k === "clause") return lineWidth(clauseBefore(ws, kind, i)) <= 2 ? 8 : 0;
  if (k !== "word") return CUT[k];
  const left = ws[i - 1]!.text;
  const right = ws.slice(i, i + 2).map((w) => w.text).join("");
  if (LEANS_RIGHT.test(left) || LEANS_LEFT.test(right)) return CUT.word + 15;
  return /[了着过]$/u.test(left) || OPENS.test(right) ? CUT.word - 4 : CUT.word;
}

/** The clause that ends just before word i. */
function clauseBefore(ws: readonly LineWord[], kind: readonly Cut[], i: number): string {
  let from = i - 1;
  while (from > 0 && kind[from] !== "clause") from--;
  return ws.slice(from, i).map((w) => w.text).join("");
}

/**
 * Lines for one sentence, chosen together (a split at the middle comma could leave a half that then had to be cut
 * inside a phrase): as few lines as fit, cut at punctuation before between words, and never a scrap — a short line
 * is fine only as a whole clause (「然后呢？」), not as the end of a broken phrase. Among equals, even lines win. A
 * sentence with no good cut may stay one caption on two lines.
 */
function breakLines(ws: readonly LineWord[], o: Required<LineOptions>): LineWord[][] {
  const n = ws.length;
  const kind = cuts(ws);
  const clauseEnd = (j: number) => j === n || CLAUSE_END.test(ws[j - 1]!.text);
  const best = new Array<number>(n + 1).fill(Infinity);
  const from = new Array<number>(n + 1).fill(-1);
  best[0] = 0;
  for (let j = 1; j <= n; j++) {
    for (let i = j - 1; i >= 0; i--) {
      const w = widthOf(ws.slice(i, j));
      const whole = i === 0 && j === n;
      if (w > o.maxChars * 2) break;
      if (w > o.maxChars && !whole) continue;
      const clause = kind[i] === "clause" && clauseEnd(j);
      const short = w >= o.minChars ? 0 : clause ? (w < 3 ? 12 : 4) : 25;
      const cost = best[i]! + LINE + (j < n ? cutCost(ws, kind, j) : 0) + short + (w > o.maxChars ? 25 : 2 * ((o.maxChars - w) / o.maxChars) ** 2);
      if (cost < best[j]!) { best[j] = cost; from[j] = i; }
    }
  }
  if (!Number.isFinite(best[n]!)) return [ws.slice()];
  const out: LineWord[][] = [];
  for (let j = n; j > 0; j = from[j]!) out.unshift(ws.slice(from[j]!, j));
  return out;
}

/**
 * 排比: three or more clauses in a row built alike (the same character in the same place near their start), each a
 * few characters at least — one per line, however short. Whatever comes before or after them is split as usual.
 * Returns null when the sentence has no such run.
 */
function parallel(ws: LineWord[], o: Required<LineOptions>): LineWord[][] | null {
  const clauses: LineWord[][] = [[]];
  for (const w of ws) {
    clauses[clauses.length - 1]!.push(w);
    if (CLAUSE_END.test(w.text) && w !== ws[ws.length - 1]) clauses.push([]);
  }
  const heads = clauses.map((c) => [...c.map((w) => w.text).join("").trim()].slice(0, 3));
  const fits = (c: LineWord[]) => { const w = widthOf(c); return w >= 3 && w <= o.maxChars; };
  const alike = (k: number) => [0, 1, 2].some((x) => heads[k]![x] && [1, 2].every((d) => heads[k + d]?.[x] === heads[k]![x])) && [0, 1, 2].every((d) => fits(clauses[k + d]!));
  const first = clauses.findIndex((_, k) => k + 2 < clauses.length && alike(k));
  if (first < 0) return null;
  let last = first + 2;
  while (last + 1 < clauses.length && fits(clauses[last + 1]!) && heads[last + 1]!.some((ch, x) => ch === heads[first]![x])) last++;
  const before = clauses.slice(0, first).flat();
  const after = clauses.slice(last + 1).flat();
  return [...(before.length ? breakLines(before, o) : []), ...clauses.slice(first, last + 1), ...(after.length ? breakLines(after, o) : [])];
}

/** Caption lines from the words of one clip, in order: each a run of words. */
export function captionLines(words: readonly LineWord[], options: LineOptions): LineWord[][] {
  const o: Required<LineOptions> = {
    maxChars: options.maxChars,
    minChars: options.minChars ?? Math.min(5, Math.ceil(options.maxChars / 3)),
    pauseUs: options.pauseUs ?? 800_000,
  };
  return sentences(words, o.pauseUs).flatMap((s) => (widthOf(s) > o.maxChars ? parallel(s, o) ?? breakLines(s, o) : [s]));
}

/**
 * Emphasis carried to re-split lines (重新生成字幕): a keyword of an old caption shown at the same time that the new
 * line still says. Translations are not carried: a new line needs translating again.
 */
export function carryKeywords(old: ReadonlyArray<{ start: number; end: number; keywords?: string[] }>, start: number, end: number, text: string): string[] | undefined {
  const kept = new Set<string>();
  for (const c of old) {
    if (c.end <= start || c.start >= end) continue;
    for (const k of c.keywords ?? []) if (text.includes(k)) kept.add(k);
  }
  return kept.size ? [...kept].slice(0, 4) : undefined;
}
