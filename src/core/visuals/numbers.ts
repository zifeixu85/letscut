import { timeAt, type TimedSentence } from "./transcript.ts";

/**
 * Numbers in speech, and which chart would make each one land: a percentage becomes a ring, "from A to B"
 * a before/after comparison, several years a timeline, a big amount a counting number.
 */

export type NumberKind = "percent" | "money" | "multiple" | "year" | "count" | "amount";

export interface NumberMention {
  raw: string;
  value: number;
  /** display unit: %, 万, 亿, 元, 倍, 年, 个… */
  unit: string;
  kind: NumberKind;
  /** character offset in the sentence */
  at: number;
  /** a few words before the number that name it ("去年的用户") */
  label: string;
  /** a few words right after it ("的用户来自抖音" → "用户来自抖音") */
  after: string;
}

const DIGIT: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const SMALL_UNIT: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
const BIG_UNIT: Record<string, number> = { 万: 1e4, 亿: 1e8 };

/** 三千五百万 → 35000000, 一万二 → 12000, 十二 → 12, 二零二三 → 2023. Null when it is not a number. */
export function parseChineseNumber(s: string): number | null {
  if (!s || !/^[零〇一二两三四五六七八九十百千万亿]+$/.test(s)) return null;
  // digit-by-digit years and codes: 二零二三
  if (!/[十百千万亿]/.test(s)) return s.length > 1 ? Number([...s].map((c) => DIGIT[c]).join("")) : DIGIT[s]!;
  let total = 0;
  let section = 0;
  let digit = -1;
  let lastUnit = 1;
  for (const ch of s) {
    if (ch in DIGIT) { digit = DIGIT[ch]!; continue; }
    if (ch in SMALL_UNIT) {
      section += (digit < 0 ? 1 : digit) * SMALL_UNIT[ch]!;
      lastUnit = SMALL_UNIT[ch]!;
      digit = -1;
      continue;
    }
    if (ch in BIG_UNIT) {
      section += Math.max(0, digit);
      total += (section || 1) * BIG_UNIT[ch]!;
      lastUnit = BIG_UNIT[ch]!;
      section = 0;
      digit = -1;
    }
  }
  // a trailing bare digit counts one unit below the last one: 一万二 = 12000, 三千五 = 3500
  if (digit >= 0) section += lastUnit >= 10 && s.length > 1 && !/零/.test(s.slice(-2, -1)) ? digit * (lastUnit / 10) : digit;
  return total + section;
}

const UNIT = "个百分点|%|％|万亿|亿元|万元|亿|万|千|倍|元|块钱|块|美元|美金|岁|年|个月|月|天|小时|分钟|秒|次|人|个|家|款|件|条|种|位|名|台|辆|单|篇|份|节|步|项|倍";
const ARABIC = new RegExp(`(\\d+(?:[.,]\\d+)*)\\s*(${UNIT})?`, "g");
const CHINESE = new RegExp(`(百分之)?([零〇一二两三四五六七八九十百千万亿]+)(${UNIT}|成)?`, "g");
/** 一 + these is grammar, not a quantity */
const IDIOMS = /^(一个|一下|一些|一起|一样|一定|一直|一点|一般|一切|一边|一会|一种|一次|一天|一句|一条|一位|一项|一步|一份|一家|一款|一件|一名|一年|一月|万一)$/;

function kindOf(unit: string, value: number): NumberKind {
  if (unit === "%" || unit === "％" || unit === "个百分点" || unit === "成") return "percent";
  if (unit === "倍") return "multiple";
  if (/元|块|美元|美金/.test(unit)) return "money";
  if (unit === "年" && value >= 1900 && value <= 2100) return "year";
  if (/万|亿|千/.test(unit) || value >= 1000) return "amount";
  return "count";
}

const FILLER = /^(那么|然后|所以|其实|其中|另外|同时|此外|首先|最后|我们|就是|这个|那个|但是|而且|因为|如果|大家|你看|对吧|大概|大约|差不多|将近|嗯|啊|呃|好|的|是|有|了|达到|到|从|为|在|比|约|接近|超过|高达|只有|仅|共|一共|总共|增长|提升|提高|下降|减少|翻了)+/;

/** Numbers and years at the start of a label ("2025年用户突破" → "用户突破"). */
const LEADING_NUMBER = /^[\d零〇一二两三四五六七八九十百千万亿年月日号.%]+/;

/** A short name for a number from the words just before it. */
function labelBefore(text: string, at: number): string {
  const before = text.slice(Math.max(0, at - 14), at);
  const clause = (before.split(/[，。！？、；：,.!?;:\s]/).pop() ?? "").split(/从|到|比|是|在|和|与|跟|对比|相比|变成/).pop() ?? "";
  let s = clause.replace(/(的|是|有|了|达到|到|从|为|在|比|约|大约|接近|超过|高达|只有|仅|共|一共|总共|增长|提升|提高|下降|减少|翻了|变成|涨到|跌到|了)+$/u, "");
  s = s.replace(FILLER, "").replace(LEADING_NUMBER, "");
  return [...s].slice(-6).join("");
}

/** The words right after a number, up to the next pause. */
function labelAfter(text: string, end: number): string {
  const rest = (text.slice(end, end + 14).split(/[，。！？、；：,.!?;:\s]/)[0] ?? "").split(/[\d零〇一二两三四五六七八九十百千万亿]{2,}/)[0] ?? "";
  return [...rest.replace(/^(的|了|是|左右|以上|多)+/u, "").replace(FILLER, "")].slice(0, 6).join("");
}

/** All quantities in a sentence, in order. Grammar like 一个 / 一下 and lone small Chinese numerals are skipped. */
export function findNumbers(text: string): NumberMention[] {
  const out: NumberMention[] = [];
  const taken: Array<[number, number]> = [];
  for (const m of text.matchAll(ARABIC)) {
    const raw = m[0]!.trim();
    const value = Number(m[1]!.replace(/,(?=\d{3}\b)/g, "").replace(",", "."));
    if (!Number.isFinite(value)) continue;
    let unit = m[2] ?? "";
    if (unit === "％") unit = "%";
    if (unit === "块钱" || unit === "块") unit = "元";
    out.push({ raw, value, unit, kind: kindOf(unit, value), at: m.index!, label: labelBefore(text, m.index!), after: labelAfter(text, m.index! + m[0]!.length) });
    taken.push([m.index!, m.index! + m[0]!.length]);
  }
  for (const m of text.matchAll(CHINESE)) {
    const start = m.index!;
    if (taken.some(([a, b]) => start < b && start + m[0]!.length > a)) continue;
    const percentWord = Boolean(m[1]);
    let unit = m[3] ?? "";
    const word = `${m[2]}${unit.slice(0, 1)}`;
    if (!percentWord && (IDIOMS.test(word) || IDIOMS.test(m[2]!))) continue;
    let value = parseChineseNumber(m[2]!);
    if (value === null) continue;
    if (percentWord) unit = "%";
    if (unit === "成") { value *= 10; unit = "%"; }
    if (unit === "块钱" || unit === "块") unit = "元";
    // lone small numbers without a unit ("三" in 三思) are not data
    if (!unit && value < 100) continue;
    if (!percentWord && value <= 2 && !/[%倍万亿元]|小时|分钟|天|秒|个月/.test(unit)) continue;
    // keep 万 / 亿 as the display unit when the number was said that way (三百万元 → 300 万元)
    let display = value;
    if (!percentWord && /[万亿]$/.test(m[2]!) && unit !== "%" && unit !== "倍") {
      const big = m[2]!.endsWith("亿") ? 1e8 : 1e4;
      display = value / big;
      unit = `${m[2]!.endsWith("亿") ? "亿" : "万"}${unit}`;
    }
    out.push({ raw: m[0]!, value: display, unit, kind: kindOf(unit, display), at: start, label: labelBefore(text, start), after: labelAfter(text, start + m[0]!.length) });
  }
  return out.sort((a, b) => a.at - b.at);
}

export interface ChartSuggestion {
  template: "counter" | "bar" | "line" | "donut" | "compare" | "timeline";
  params: { title: string; subtitle?: string; items: Array<{ label: string; value: number; note?: string }>; unit: string; prefix: string };
  reason: string;
}

export interface NumberMoment {
  start: number;
  end: number;
  text: string;
  mentions: NumberMention[];
  score: number;
  suggestion: ChartSuggestion;
}

const COMPARE = /从.{0,12}(到|增长到|变成|涨到|跌到|降到)|增长|提升|提高|下降|减少|翻了|对比|相比|比去年|比上|同比|环比|超过|达到|高达|只有|仅/;

/** What the numbers are about: the words before them, looking back past "从去年的" to "我们的用户". */
function titleFrom(text: string, firstAt: number): string {
  const clauses = text.slice(0, firstAt).split(/[，。！？；,.!?;]/);
  for (let i = clauses.length - 1; i >= 0 && i >= clauses.length - 3; i--) {
    const head = clauses[i]!.split(/从|比|在|和|与/)[0] ?? "";
    const t = head.replace(FILLER, "").replace(/^(把|将|让|对|给)/, "").replace(LEADING_NUMBER, "").replace(/(的|是|有|了|从|为|达到|到)+$/u, "").trim();
    if (t && !/^第[一二三四五六七八九十\d]+(步|点|个|条)$/.test(t)) return [...t].slice(0, 14).join("");
  }
  return "";
}

const TIME_UNIT: Record<string, number> = { 秒: 1, 分钟: 60, 小时: 3600, 天: 86_400, 个月: 2_592_000 };
const TIME_NAME = ["秒", "分钟", "小时", "天", "个月"];

/** Durations said in different units ("两小时 → 15分钟") in the smaller unit, so they can be compared. */
function sameTimeUnit(ms: NumberMention[]): NumberMention[] {
  if (ms.length < 2 || !ms.every((m) => m.unit in TIME_UNIT)) return ms;
  const unit = TIME_NAME.find((u) => ms.some((m) => m.unit === u))!;
  return ms.map((m) => ({ ...m, value: Math.round(((m.value * TIME_UNIT[m.unit]!) / TIME_UNIT[unit]!) * 100) / 100, unit }));
}

/** Mentions that belong on one chart: a run of the same kind (years, same unit, durations). */
function groupMentions(ms: NumberMention[]): NumberMention[][] {
  const groups: NumberMention[][] = [];
  const key = (m: NumberMention) => (m.kind === "year" ? "year" : m.unit in TIME_UNIT ? "time" : m.kind === "multiple" ? "multiple" : `${m.kind}|${m.unit}`);
  for (const m of ms) {
    const last = groups.at(-1);
    if (last && key(last.at(-1)!) === key(m) && m.kind !== "multiple") last.push(m);
    else groups.push([m]);
  }
  return groups.map(sameTimeUnit);
}

function suggest(s: TimedSentence, ms: NumberMention[]): ChartSuggestion {
  const title = titleFrom(s.text, ms[0]!.at);
  const years = ms.filter((m) => m.kind === "year");
  if (years.length >= 2) {
    return { template: "timeline", reason: "提到了几个年份，用时间线依次出现", params: { title, unit: "", prefix: "", items: years.slice(0, 6).map((m) => ({ label: `${m.value}`, value: m.value, note: m.after || m.label || undefined })) } };
  }
  const data = ms.filter((m) => m.kind !== "year");
  const first = data[0] ?? ms[0]!;
  const sameUnit = data.filter((m) => m.unit === first.unit);
  if (sameUnit.length >= 3) {
    return { template: "bar", reason: `${sameUnit.length} 个同类数字，用柱状图比大小`, params: { title, unit: first.unit, prefix: "", items: sameUnit.slice(0, 6).map((m, i) => ({ label: m.label || `第${i + 1}项`, value: m.value })) } };
  }
  if (sameUnit.length === 2 && (COMPARE.test(s.text) || first.kind !== "count")) {
    const [a, b] = sameUnit as [NumberMention, NumberMention];
    return { template: "compare", reason: "前后两个数字，用对比柱把差距放大", params: { title, unit: first.unit === "个百分点" ? "%" : first.unit, prefix: "", items: [{ label: a.label || "之前", value: a.value }, { label: b.label || "之后", value: b.value }] } };
  }
  if (first.kind === "multiple") {
    return { template: "counter", reason: "提到了倍数，用大数字强调", params: { title: title || first.label, unit: "倍", prefix: "", items: [{ label: first.label, value: first.value }] } };
  }
  if (first.kind === "percent" && first.value > 0 && first.value <= 100) {
    return { template: "donut", reason: "百分比用环形图最直观", params: { title, unit: "%", prefix: "", items: [{ label: first.label || first.after || title, value: first.value }] } };
  }
  return { template: "counter", reason: first.kind === "money" ? "金额用滚动大数字" : "关键数字用滚动大数字", params: { title: title || first.label, unit: first.unit, prefix: "", items: [{ label: first.after || first.label, value: first.value }] } };
}

function scoreOf(s: TimedSentence, ms: NumberMention[]): number {
  let score = ms.some((m) => m.kind === "year") && ms.filter((m) => m.kind === "year").length < 2 ? -1 : 0;
  for (const m of ms) {
    score += { percent: 3, money: 3, multiple: 3, amount: 2.5, year: 1, count: m.value >= 3 ? 1.2 : 0.4 }[m.kind];
    if (m.raw.includes(".")) score += 0.5;
  }
  if (COMPARE.test(s.text)) score += 1.5;
  return score;
}

/** Moments where a chart would help, strongest first within `maxCount`, at least `gap` µs apart, returned in time order. */
export function numberMoments(list: TimedSentence[], opts: { minScore?: number; gap?: number; maxCount?: number } = {}): NumberMoment[] {
  const minScore = opts.minScore ?? 2.4;
  const gap = opts.gap ?? 2_500_000;
  const all: NumberMoment[] = [];
  for (const s of list) {
    const found = findNumbers(s.text);
    for (const ms of groupMentions(found)) {
      const score = scoreOf(s, ms) + (ms.length >= 2 && ms.every((m) => m.unit in TIME_UNIT) ? 2 : 0);
      if (score < minScore) continue;
      // the chart comes in when its first number is said
      all.push({ start: timeAt(s, ms[0]!.at), end: s.end, text: s.text, mentions: ms, score, suggestion: suggest(s, ms) });
    }
  }
  const chosen: NumberMoment[] = [];
  for (const m of [...all].sort((a, b) => b.score - a.score)) {
    if (opts.maxCount && chosen.length >= opts.maxCount) break;
    if (chosen.some((c) => Math.abs(c.start - m.start) < gap)) continue;
    chosen.push(m);
  }
  return chosen.sort((a, b) => a.start - b.start);
}

/** "第一步 / 第二点 / 首先 / 最后": structure markers that suit chapter cards or a list. */
export function structureMarkers(list: TimedSentence[]): Array<{ start: number; end: number; index: string; title: string; text: string }> {
  const out: Array<{ start: number; end: number; index: string; title: string; text: string }> = [];
  const RE = /^(?:那么|然后|好|接下来|下面)?[，,]?\s*(第([一二三四五六七八九十\d]+)(?:步|点|个|条|部分|章|阶段|招|课))[，,：:]?(.*)$/;
  // the first clause of the rest; "把…" is only dropped when that clause is cut short ("把客服响应时间，从…")
  const clean = (t: string) => {
    const parts = t.replace(/^[，,：:\s]+/, "").replace(FILLER, "").replace(/[，。！？,.!?]+$/, "").split(/[，,。]/);
    const head = parts.length > 1 ? parts[0]!.replace(/^(把|将|让|对|给)/, "") : parts[0]!;
    return [...head].slice(0, 14).join("");
  };
  list.forEach((s, i) => {
    const m = RE.exec(s.text);
    if (!m) return;
    const n = /^\d+$/.test(m[2]!) ? Number(m[2]) : parseChineseNumber(m[2]!) ?? 0;
    if (!n || n > 20) return;
    // "第二步，" said on its own: the title is the next sentence
    const next = list[i + 1];
    const title = clean(m[3] ?? "") || (next && next.start - s.end < 2_500_000 ? clean(next.text) : "");
    out.push({ start: s.start, end: s.end, index: String(n).padStart(2, "0"), title: title || m[1]!, text: s.text });
  });
  return out;
}
