import { readingUnits } from "../caption-timing.ts";
import { SILENT_CPS, VOICED_CPS } from "../checkup/reading.ts";

/**
 * 配音是时钟：先配音，拿到旁白里每个字的时间，画面钉在关键词上。
 *
 * 转写出来的字和旁白不完全一样（「三十二」会写成「32」、同音字、漏字），所以按字对齐：能对上的字直接用转写的时间，
 * 对不上的一段在前后对上的字之间均匀分开。标点跟前一个字。
 */

/** 一个字的时间（秒，从这段配音开头算） */
export interface CharTime {
  start: number;
  end: number;
}

export interface TimedWord {
  text: string;
  start: number;
  end: number;
}

const SKIP = /[\s，。！？、；：,.!?;:…—\-“”"'‘’（）()《》〈〉【】\[\]·]/u;
const isSkip = (c: string) => SKIP.test(c);

/** 旁白里每个字的时间（数组长度 = 旁白的字数，按 Array.from 计） */
export function alignNarration(text: string, words: TimedWord[], total?: number): CharTime[] {
  const chars = Array.from(text);
  // 转写的字：一个词按字均分它的时间
  const heard: Array<{ c: string; start: number; end: number }> = [];
  for (const w of words) {
    const cs = Array.from(w.text).filter((c) => !isSkip(c));
    cs.forEach((c, k) => {
      const d = (w.end - w.start) / Math.max(1, cs.length);
      heard.push({ c, start: w.start + d * k, end: w.start + d * (k + 1) });
    });
  }
  const want = chars.map((c, i) => ({ c, i })).filter((x) => !isSkip(x.c));
  // 最长公共子序列：哪些字对得上
  const n = want.length;
  const m = heard.length;
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let a = n - 1; a >= 0; a--) {
    for (let b = m - 1; b >= 0; b--) {
      dp[a]![b] = same(want[a]!.c, heard[b]!.c) ? dp[a + 1]![b + 1]! + 1 : Math.max(dp[a + 1]![b]!, dp[a]![b + 1]!);
    }
  }
  const match = new Map<number, { start: number; end: number }>();
  for (let a = 0, b = 0; a < n && b < m;) {
    if (same(want[a]!.c, heard[b]!.c)) { match.set(want[a]!.i, heard[b]!); a++; b++; }
    else if (dp[a + 1]![b]! >= dp[a]![b + 1]!) a++;
    else b++;
  }
  const end = total ?? (heard.length ? heard[heard.length - 1]!.end : 0);
  const out: CharTime[] = new Array(chars.length);
  // 对不上的字：在前后对上的字之间均分
  let prevIdx = -1;
  let prevEnd = 0;
  const fill = (from: number, to: number, t0: number, t1: number) => {
    const span = to - from;
    for (let k = 0; k < span; k++) {
      const s = t0 + ((t1 - t0) * k) / span;
      out[from + k] = { start: s, end: t0 + ((t1 - t0) * (k + 1)) / span };
    }
  };
  for (let i = 0; i < chars.length; i++) {
    const hit = match.get(i);
    if (!hit) continue;
    if (i - prevIdx > 1) fill(prevIdx + 1, i, prevEnd, hit.start);
    out[i] = { start: hit.start, end: hit.end };
    prevIdx = i;
    prevEnd = hit.end;
  }
  if (prevIdx < chars.length - 1) fill(prevIdx + 1, chars.length, prevEnd, Math.max(prevEnd, end));
  // 标点不占时间：贴着前一个字的结尾
  for (let i = 0; i < chars.length; i++) {
    if (isSkip(chars[i]!)) {
      const t = i > 0 ? out[i - 1]!.end : out[i]!.start;
      out[i] = { start: t, end: t };
    }
  }
  return out.map((c) => ({ start: round(c.start), end: round(c.end) }));
}

const round = (v: number) => Math.round(v * 1000) / 1000;

const DIGITS: Record<string, string> = { 零: "0", 〇: "0", 一: "1", 二: "2", 两: "2", 三: "3", 四: "4", 五: "5", 六: "6", 七: "7", 八: "8", 九: "9" };
/** 同一个字（也认「七」和「7」） */
function same(a: string, b: string): boolean {
  return a === b || DIGITS[a] === b || DIGITS[b] === a;
}

/** 旁白里某个词说出来的时间；after 秒之后的第一次 */
export function phraseTime(text: string, chars: CharTime[], phrase: string, after = 0): CharTime | null {
  const all = Array.from(text);
  const p = Array.from(phrase);
  for (let i = 0; i + p.length <= all.length; i++) {
    if (p.every((c, k) => all[i + k] === c) && chars[i]!.start >= after - 1e-6) {
      return { start: chars[i]!.start, end: chars[i + p.length - 1]!.end };
    }
  }
  return null;
}

const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter("zh", { granularity: "word" }) : null;
const BREAK_AFTER = /[，。！？；：,.!?;:]$/u;

/**
 * 把旁白按时间切成几行字幕：只在词和词之间断（不把「告别仪式」断成「告别仪 / 式」），遇到标点就换行，
 * 每行不超过 max 个字；不留一两个字的孤行（并到前一行）。每行一直显示到下一行开始（读完再换）。
 */
export function captionLines(text: string, chars: CharTime[], max = 14): Array<{ text: string; start: number; end: number }> {
  const all = Array.from(text);
  // 词的起止（按字算，不按 UTF-16）
  const words: Array<{ from: number; to: number }> = [];
  if (segmenter) {
    let at = 0;
    for (const w of segmenter.segment(text)) {
      const n = Array.from(w.segment).length;
      words.push({ from: at, to: at + n });
      at += n;
    }
  } else all.forEach((_, i) => words.push({ from: i, to: i + 1 }));
  const spans: Array<{ from: number; to: number }> = [];
  let from = 0;
  const body = (a: number, b: number) => all.slice(a, b).join("").replace(/[，。！？、；：,.!?;:\s]+/gu, "");
  for (const w of words) {
    const len = body(from, w.to).length;
    if (len > max && w.from > from) { spans.push({ from, to: w.from }); from = w.from; }
    if (BREAK_AFTER.test(all.slice(w.from, w.to).join("")) && body(from, w.to).length >= 4) { spans.push({ from, to: w.to }); from = w.to; }
  }
  if (from < all.length) spans.push({ from, to: all.length });
  // 孤行（不到 3 个字）并到前一行；第一行是孤行就并到下一行
  const merged: Array<{ from: number; to: number }> = [];
  for (const sp of spans) {
    const n = body(sp.from, sp.to).length;
    if (!n) { if (merged.length) merged[merged.length - 1]!.to = sp.to; continue; }
    if (n < 3 && merged.length && body(merged[merged.length - 1]!.from, sp.to).length <= max + 4) merged[merged.length - 1]!.to = sp.to;
    else merged.push({ ...sp });
  }
  if (merged.length > 1 && body(merged[0]!.from, merged[0]!.to).length < 3) { merged[1]!.from = merged[0]!.from; merged.shift(); }
  const lines = merged.map((sp) => ({ text: all.slice(sp.from, sp.to).join("").replace(/[，。！？、；：,.!?;:\s]+$/u, "").replace(/^[，。！？、；：\s]+/u, ""), start: chars[sp.from]!.start, end: chars[sp.to - 1]!.end })).filter((l) => l.text);
  return lines.map((l, k) => ({ ...l, end: k + 1 < lines.length ? lines[k + 1]!.start : l.end }));
}

/**
 * 读完一段屏幕上的字至少要多久（秒）。和整片体检用同一把尺子（src/core/checkup/reading.ts，实测本机 2792 句字幕）：
 * 正在被念出来的字每秒 9 个，没人念的标题和图形里的字每秒 4.5 个（每秒约 4–5 个字）；英文一个词算 2.5 个字。
 * 不到 4 个字的单词、标签不要求读完（一闪而过是故意的），给 0.4 秒。
 */
export function readSeconds(text: string, voiced = false): number {
  const u = readingUnits(text);
  if (u < 4) return 0.4;
  return u / (voiced ? VOICED_CPS : SILENT_CPS);
}

/** 这段字是不是正在被念出来：一半以上的字在旁白里 */
export function isVoiced(text: string, narration: string): boolean {
  const mine = Array.from(text.replace(/[\s，。！？、；：,.!?;:]/gu, ""));
  if (!mine.length) return false;
  return mine.filter((c) => narration.includes(c)).length / mine.length >= 0.5;
}
