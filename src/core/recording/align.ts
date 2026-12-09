import type { PageAction } from "./actions.ts";
import type { DeckPage } from "./deck.ts";

/**
 * 按讲话内容定翻页点：讲话的每一句（带时间）对到网页 PPT 的「页 / 步」上，页码只往前走（单调对齐）。
 * 每个画面状态（第几页第几步）的翻页时刻 = 第一句对到它的话开始的时刻，并给一个把握度：
 * 把握低的、一句都没讲到的，放进翻页表让人看一眼再录。
 *
 * 比的是字：中文按相邻两个字、英文按词，越少见的越算数（只在一两页上出现的词最能定位）。
 * 第 0 步用页上不属于分步的字加讲稿备注；第 k 步用第 k 步新出现的字。
 */

export interface SpokenLine {
  /** 秒 */
  start: number;
  end: number;
  text: string;
}

export type FlipLevel = "high" | "medium" | "low" | "unspoken";

export interface Flip {
  page: number;
  /** 0 = 翻到这页，k = 这页的第 k 步 */
  step: number;
  /** 秒 */
  at: number;
  /** 0–1 */
  confidence: number;
  level: FlipLevel;
  /** 落在哪句话上（没讲到的是空） */
  said: string;
}

/** 换一个画面状态的代价、每跳过一个状态再加的代价（和单句的匹配分同一个尺度） */
const MOVE_COST = 0.3;
const SKIP_COST = 1.2;
const FLOOR = 0.5;
/** 讲稿备注的字算几成（备注是讲者要说的话，比页上的字更像讲话，但也可能没照念） */
const NOTES_WEIGHT = 0.8;
/** 看翻页后多少句来定把握度 */
const EVIDENCE_LINES = 3;

interface State { page: number; step: number; grams: Map<string, number> }

function grams(text: string, weight = 1, into = new Map<string, number>()): Map<string, number> {
  const t = text.toLowerCase();
  const add = (g: string) => into.set(g, (into.get(g) ?? 0) + weight);
  for (const m of t.matchAll(/[a-z0-9]+(?:[.'-][a-z0-9]+)*/g)) if (m[0].length > 1) add(m[0]);
  for (const run of t.match(/[一-鿿]+/g) ?? []) {
    if (run.length === 1) add(run);
    for (let i = 0; i + 1 < run.length; i++) add(run.slice(i, i + 2));
  }
  return into;
}

function statesOf(pages: readonly DeckPage[], notesWeight: number): State[] {
  const out: State[] = [];
  for (const p of pages) {
    if (p.hidden) continue;
    let base = p.text;
    for (const s of p.stepTexts) if (s) base = base.split(s).join(" ");
    const g0 = grams(base);
    if (p.notes) grams(p.notes, notesWeight, g0);
    out.push({ page: p.n, step: 0, grams: g0 });
    p.stepTexts.forEach((s, i) => out.push({ page: p.n, step: i + 1, grams: grams(s) }));
  }
  return out;
}

/** 每句对每个状态的分：共有的字按少见程度加权，按句子长短归一 */
function scores(lines: readonly SpokenLine[], states: readonly State[], floor: number): number[][] {
  const df = new Map<string, number>();
  for (const s of states) for (const g of s.grams.keys()) df.set(g, (df.get(g) ?? 0) + 1);
  const n = states.length;
  const idf = (g: string) => Math.log((n + 1) / ((df.get(g) ?? 0) + 0.5));
  return lines.map((l) => {
    const lg = grams(l.text);
    const size = [...lg.values()].reduce((a, b) => a + b, 0);
    const norm = 1 / Math.sqrt(1 + size);
    return states.map((s) => {
      let sum = 0;
      for (const [g, c] of lg) {
        const w = s.grams.get(g);
        if (w) sum += idf(g) * Math.min(c, 2) * Math.min(w, 2);
      }
      return Math.max(0, sum * norm - floor);
    });
  });
}

export interface AlignOptions {
  /** 换一个画面状态的代价 */
  move?: number;
  /** 每跳过一个状态再加的代价 */
  skip?: number;
  /** 讲稿备注的字算几成 */
  notesWeight?: number;
  /** 一句话对一个状态的分低于它就当没对上（只沾一两个常见词的） */
  floor?: number;
}

/** 单调对齐：每句一个状态，状态编号只增不减；返回每句对到的状态 */
function path(m: readonly number[][], n: number, MOVE_COST: number, SKIP_COST: number): number[] {
  const L = m.length;
  const dp: number[][] = [];
  const back: number[][] = [];
  dp[0] = m[0]!.map((v, j) => v - (j > 0 ? MOVE_COST + SKIP_COST * j : 0));
  back[0] = m[0]!.map(() => -1);
  for (let i = 1; i < L; i++) {
    dp[i] = new Array(n);
    back[i] = new Array(n);
    // 从更早的状态跳过来：best = max_{j'<j}(dp[i-1][j'] + SKIP·j')，代价 MOVE + SKIP·(j - j' - 1)
    let best = -Infinity;
    let arg = -1;
    for (let j = 0; j < n; j++) {
      const stay = dp[i - 1]![j]!;
      const jump = arg >= 0 ? best - SKIP_COST * (j - 1) - MOVE_COST : -Infinity;
      // 打平时翻页晚一点：几句话哪页都不沾时，留在当前页，等讲到新内容再翻（讲者常常先说几句过渡）
      if (stay > jump) { dp[i]![j] = stay + m[i]![j]!; back[i]![j] = j; } else { dp[i]![j] = jump + m[i]![j]!; back[i]![j] = arg; }
      const cand = stay + SKIP_COST * j;
      if (cand > best) { best = cand; arg = j; }
    }
  }
  let j = 0;
  for (let k = 1; k < n; k++) if (dp[L - 1]![k]! > dp[L - 1]![j]!) j = k;
  const out = new Array<number>(L);
  for (let i = L - 1; i >= 0; i--) { out[i] = j; j = back[i]![j]!; }
  return out;
}

/**
 * 翻页点有多「尖」：把这页和上一页的分界挪到别的句子上，总分差多少。挪开 FIRM_SECONDS 以上还差不多好，
 * 说明内容对不出到底哪一刻翻，交给人看。返回最小的差（越大越确定）；没有上一页可比时是 Infinity
 */
const FIRM_SECONDS = 5;
function sharpness(m: readonly number[][], lines: readonly SpokenLine[], assigned: readonly number[], i: number, j: number): number {
  const prevState = i > 0 ? assigned[i - 1]! : -1;
  if (prevState < 0) return Infinity;
  let a = i - 1;
  while (a > 0 && assigned[a - 1] === prevState) a--;
  let b = i;
  while (b + 1 < lines.length && assigned[b + 1] === j) b++;
  // gain(x) = 分界在第 x 句时，x..b 归这页、a..x-1 归上一页，比全归上一页多出的分
  const gain = new Array<number>(b + 2).fill(0);
  for (let x = b; x >= a; x--) gain[x] = gain[x + 1]! + m[x]![j]! - m[x]![prevState]!;
  let alt = -Infinity;
  for (let x = a + 1; x <= b; x++) if (Math.abs(lines[x]!.start - lines[i]!.start) > FIRM_SECONDS) alt = Math.max(alt, gain[x]!);
  return alt === -Infinity ? Infinity : gain[i]! - alt;
}

function levelOf(local: number, confidence: number, sharp: number): FlipLevel {
  if (confidence >= 0.6 && local >= 1.2 && sharp >= SHARP_HIGH) return "high";
  if (confidence >= 0.45 && local >= 0.6 && sharp >= SHARP_MEDIUM) return "medium";
  return "low";
}
const SHARP_HIGH = 0.8;
const SHARP_MEDIUM = 0.3;

/** 讲话 → 翻页表（按时间排好；第一页总在 0 秒） */
export function alignDeck(pages: readonly DeckPage[], spoken: readonly SpokenLine[], o: AlignOptions = {}): Flip[] {
  const states = statesOf(pages, o.notesWeight ?? NOTES_WEIGHT);
  if (!states.length) return [];
  const lines = [...spoken].filter((l) => l.text.trim()).sort((a, b) => a.start - b.start);
  if (!lines.length) return [{ page: states[0]!.page, step: states[0]!.step, at: 0, confidence: 1, level: "high", said: "" }];
  const m = scores(lines, states, o.floor ?? FLOOR);
  const assigned = path(m, states.length, o.move ?? MOVE_COST, o.skip ?? SKIP_COST);
  const firstLine = new Map<number, number>();
  assigned.forEach((j, i) => { if (!firstLine.has(j)) firstLine.set(j, i); });
  const flips: Flip[] = states.map((s, j) => {
    const i = firstLine.get(j);
    if (i === undefined) return { page: s.page, step: s.step, at: NaN, confidence: 0, level: "unspoken", said: "" };
    const mine = assigned.map((x, k) => (x === j ? k : -1)).filter((k) => k >= 0).slice(0, EVIDENCE_LINES);
    const local = mine.reduce((a, k) => a + m[k]![j]!, 0);
    const rival = Math.max(0, ...[j - 1, j + 1].filter((r) => r >= 0 && r < states.length).map((r) => mine.reduce((a, k) => a + m[k]![r]!, 0)));
    const confidence = local / (local + rival + 0.5);
    const sharp = sharpness(m, lines, assigned, i, j);
    return { page: s.page, step: s.step, at: lines[i]!.start, confidence: Math.round(confidence * 100) / 100, level: levelOf(local, confidence, sharp), said: lines[i]!.text.slice(0, 60) };
  });
  // 第一页从 0 秒开始放
  flips[0] = { ...flips[0]!, at: 0, ...(flips[0]!.level === "unspoken" ? { level: "high" as const, confidence: 1 } : {}) };
  // 没讲到的状态：排在下一个讲到的状态之前，挨个往前让出一点，不早于上一个
  for (let j = flips.length - 1; j > 0; j--) {
    if (!Number.isNaN(flips[j]!.at)) continue;
    let k = j;
    while (k < flips.length && Number.isNaN(flips[k]!.at)) k++;
    const next = k < flips.length ? flips[k]!.at : lines[lines.length - 1]!.end;
    let prev = j - 1;
    while (prev >= 0 && Number.isNaN(flips[prev]!.at)) prev--;
    const from = prev >= 0 ? flips[prev]!.at : 0;
    const gap = Math.min(0.5, Math.max(0, next - from) / (k - prev + 1));
    flips[j] = { ...flips[j]!, at: Math.max(from, next - gap * (k - j)) };
  }
  return flips;
}

/** 翻页表 → 录制脚本：每页第 0 步跳到那页，之后每步按一次下一步；提前 lead 秒翻，相邻动作至少隔 minGap 秒 */
export function flipsToActions(flips: readonly Flip[], o: { lead?: number; minGap?: number } = {}): PageAction[] {
  const lead = o.lead ?? 0.4;
  const minGap = o.minGap ?? 0.1;
  const out: PageAction[] = [];
  let last = -Infinity;
  for (const f of [...flips].sort((a, b) => a.at - b.at)) {
    const at = Math.round(Math.max(0, f.at - lead, last + minGap) * 1000) / 1000;
    out.push(f.step === 0 ? { kind: "go", at, page: f.page } : { kind: "next", at });
    last = at;
  }
  return out;
}
