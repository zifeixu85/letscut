import { z } from "zod";

/**
 * 长片的已讲账本：每段写完记下这一段用过的比喻、出场的东西、报过的数字，抛出还没回答的问题，以及回答了前面哪几个。
 * 写下一段时带着前面各段的账：用过的比喻不再拿来讲别的，同一件事的数字照前面说的，前面的问题能答就答，最后一段全答掉。
 * 账记在每一段上（Part.said），整条的账是按段的顺序叠起来的：重写一段只换这一段的账，别的段不动。
 * 账是 AI 写这一段时顺带交的（不多花一次调用）；代码只记能对上分镜的（数字要在这一段的旁白或画面上的字里出现），
 * 并且自己查：同一件事前后数字不一样、整条写完还有没回答的问题、同一个比喻两段都用了。纯函数，有测试。
 */

/** 一段每一类最多记几条（多了是 AI 把什么都记上了：只留前面的） */
const MAX_EACH = 10;

/** 一段报的一个数字：说的是什么、照原样怎么说 */
export const SaidNumber = z.object({ id: z.string(), what: z.string().max(40), value: z.string().max(30) });
/** 一段抛出、留给后面回答的问题 */
export const SaidQuestion = z.object({ id: z.string(), text: z.string().max(80) });

/** 一段的账 */
export const Said = z.object({
  /** 这一段用的比喻：「把预算比作油箱」 */
  metaphors: z.array(z.string().max(40)).max(MAX_EACH).default([]),
  /** 这一段出场的东西和角色（主角也算）：后面可以接着用 */
  props: z.array(z.string().max(20)).max(MAX_EACH).default([]),
  numbers: z.array(SaidNumber).max(MAX_EACH).default([]),
  opens: z.array(SaidQuestion).max(MAX_EACH).default([]),
  /** 这一段回答了的问题（前面某段 opens 里的 id） */
  closes: z.array(z.string()).max(MAX_EACH * 4).default([]),
});
export type Said = z.infer<typeof Said>;

/** AI 写一段时顺带交的账（编号是提示里给的 N1、Q1，代码换回 id）。不限条数：多了在代码里截，不让整段因为账没写成 */
export const SaidAnswer = z.object({
  metaphors: z.array(z.string()).describe("这一段新用的比喻，每条写成「把什么比作什么」；没用比喻写空数组"),
  props: z.array(z.string()).describe("这一段出场的东西和角色（主角也算），每条几个字"),
  numbers: z.array(z.object({
    ref: z.string().describe("账上已有的同一件事填它的编号（N1）；新说的填空字符串"),
    what: z.string().describe("这个数字说的是什么，几个字（「回本要多久」）"),
    value: z.string().describe("旁白或画面上的字里怎么写的，照原样抄（「18 个月」）"),
  })).describe("这一段旁白和画面上的字里的每一个数字或量"),
  opens: z.array(z.object({
    ref: z.string().describe("账上这一段原来就有的同一个问题填它的编号（Q1）；新的填空字符串"),
    text: z.string().describe("问题，一句"),
  })).describe("这一段抛出、这一段没回答、留给后面的问题或悬念"),
  closes: z.array(z.string()).describe("这一段回答了账上哪几个问题，填编号（Q1）"),
});
export type SaidAnswer = z.infer<typeof SaidAnswer>;

/** 提示里的编号 → 账上的 id */
export interface LedgerTable { numbers: Record<string, string>; questions: Record<string, string> }

/** 给 AI 看的账：放进提示的一段话，和编号表（读回答时用） */
export interface LedgerPrompt { text: string; table: LedgerTable }

/** 一件事前后两个数、一个问题到最后没回答、一个比喻两段都用了 */
export interface LedgerIssue { kind: "number" | "open" | "metaphor"; text: string }

interface Spoken { said?: Said | undefined }

/** 比较用：全角半角一样，去掉空白和标点 */
const key = (s: string): string => s.normalize("NFKC").replace(/[\s\p{P}]/gu, "").toLowerCase();
/** 数字照原样比：全角半角一样，空白不算 */
const flat = (s: string): string => s.normalize("NFKC").replace(/\s/g, "");
const clean = (s: string, max: number): string => s.replace(/\s+/g, " ").trim().slice(0, max);

let seq = 0;
/** 账上的 id：不同段、重写过的同一段都不会撞（N1、Q1 这些编号只在一次提示里用） */
const freshId = (kind: "n" | "q"): string => `${kind}_${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

interface Folded {
  metaphors: string[];
  props: string[];
  /** 每件事第一次报的数（id → 那时的说法、第几段） */
  numbers: Map<string, { what: string; value: string; part: number }>;
  /** 还没回答的问题（id → 问题、哪一段问的） */
  open: Map<string, { text: string; part: number }>;
}

/** 按段的顺序把账叠起来（没有账的段跳过） */
function fold(parts: readonly Spoken[]): Folded {
  const f: Folded = { metaphors: [], props: [], numbers: new Map(), open: new Map() };
  parts.forEach((p, i) => {
    const s = p.said;
    if (!s) return;
    f.metaphors.push(...s.metaphors);
    for (const x of s.props) if (!f.props.some((y) => key(y) === key(x))) f.props.push(x);
    for (const n of s.numbers) if (!f.numbers.has(n.id)) f.numbers.set(n.id, { what: n.what, value: n.value, part: i });
    for (const id of s.closes) f.open.delete(id);
    for (const q of s.opens) if (!s.closes.includes(q.id)) f.open.set(q.id, { text: q.text, part: i });
  });
  return f;
}

/** 给账上的条目编号：N1、N2……，Q1、Q2……，记下编号对应的 id */
function labeler(table: Record<string, string>, letter: "N" | "Q"): (id: string) => string {
  return (id) => {
    const label = `${letter}${Object.keys(table).length + 1}`;
    table[label] = id;
    return label;
  };
}

/**
 * 写（或改）一段时给 AI 看的账。before：这一段前面的各段（改过的用改过的）；last：这是最后一段；
 * own：改一段时这一段原来的账（后面的段可能接着用它的数字、回答它的问题：没改到的照原样记，编号照抄）。
 */
export function ledgerPrompt(before: readonly Spoken[], o: { last: boolean; own?: Said | undefined }): LedgerPrompt {
  const f = fold(before);
  const table: LedgerTable = { numbers: {}, questions: {} };
  const n = labeler(table.numbers, "N");
  const q = labeler(table.questions, "Q");
  const numbers = [...f.numbers].map(([id, x]) => `${n(id)} ${x.what}：${x.value}`);
  const open = [...f.open].map(([id, x]) => `${q(id)} 第 ${x.part + 1} 段问的「${x.text}」`);
  const books = before.some((p) => p.said) ? [
    "已经讲过的（前面各段记的账，写这一段照着它）：",
    `- 用过的比喻：${f.metaphors.join("；") || "没有"}。同一个比喻不再拿来讲别的事，讲过的事也不换个说法再讲一遍。`,
    ...(f.props.length ? [`- 出场过的东西：${f.props.slice(0, 24).join("、")}。可以接着用，别换成新的东西讲同一件事。`] : []),
    `- 报过的数字：${numbers.join("；") || "没有"}。再提到同一件事，数字和说法照账上的，不给同一件事另报一个数。`,
    `- 还没回答的问题：${open.join("；") || "没有"}。${o.last ? "这是最后一段：还没回答的每一个都要在这一段回答掉，closes 填全，也不再抛新问题。" : "这一段讲到的就回答，回答了在 closes 里填编号。"}`,
  ] : [before.length ? "前面的段没有记账。" : "这是第一段，前面没有账。"];
  const own = o.own;
  const mine = own ? [
    `这一段原来记的账（后面的段可能接着用）：比喻 ${own.metaphors.join("；") || "没有"}；数字 ${own.numbers.filter((x) => !f.numbers.has(x.id)).map((x) => `${n(x.id)} ${x.what}：${x.value}`).join("；") || "没有"}；问题 ${own.opens.map((x) => `${q(x.id)}「${x.text}」`).join("；") || "没有"}。没改到的照原样记进 said，ref 填原来的编号。`,
  ] : [];
  const how = [
    "写完把这一段的账记进 said：",
    "- metaphors：这一段新用的比喻；props：这一段出场的东西和角色；",
    "- numbers：这一段旁白和画面上的字里的每一个数字或量，value 照原样抄，what 写它说的是什么；账上已有的同一件事 ref 填编号，新的填空字符串；",
    `- opens：这一段抛出、这一段没回答、留给后面的问题，一句一条${own ? "（原来就有的 ref 填编号）" : "，ref 填空字符串"}；closes：这一段回答了账上哪几个问题，填编号。`,
  ];
  return { text: [...books, ...mine, ...how].join("\n"), table };
}

/**
 * AI 交的账 → 这一段的账：编号换回 id（认不出的编号当新的），数字只留这一段的旁白和画面上的字里真有的，每类截到上限。
 * shots：这一段写好的镜头。
 */
export function saidFrom(a: SaidAnswer, table: LedgerTable, shots: ReadonlyArray<{ narration: string; lines: readonly string[] }>): Said {
  const text = flat(shots.map((s) => [s.narration, ...s.lines].join(" ")).join(" "));
  const known = (labels: Record<string, string>, ref: string): string | undefined => labels[ref.trim().toUpperCase()];
  const numbers = a.numbers
    .map((x) => ({ id: known(table.numbers, x.ref) ?? freshId("n"), what: clean(x.what, 40), value: clean(x.value, 30) }))
    // only what this part really says: a number the AI listed but did not write is not on the books
    .filter((x) => flat(x.value) !== "" && text.includes(flat(x.value)))
    .slice(0, MAX_EACH);
  const opens = a.opens.map((x) => ({ id: known(table.questions, x.ref) ?? freshId("q"), text: clean(x.text, 80) })).filter((x) => x.text).slice(0, MAX_EACH);
  const closes = [...new Set(a.closes.map((c) => known(table.questions, c)).filter((x): x is string => Boolean(x)))].slice(0, MAX_EACH * 4);
  return Said.parse({
    metaphors: a.metaphors.map((m) => clean(m, 40)).filter(Boolean).slice(0, MAX_EACH),
    props: a.props.map((p) => clean(p, 20)).filter(Boolean).slice(0, MAX_EACH),
    numbers, opens, closes,
  });
}

/**
 * 查整条的账（段号从 1 起，说成大白话）。同一件事（同一个 id，或说的是同一件事）后面的段说了另一个数；同一个比喻
 * 两段都用了；finished（每一段都写好了）时还没回答的问题：有一段没有账就不查这一条，那一段可能答了只是没记。
 */
export function ledgerIssues(parts: readonly Spoken[], o: { finished: boolean }): LedgerIssue[] {
  const issues: LedgerIssue[] = [];
  const first = new Map<string, { what: string; value: string; part: number }>();
  const byWhat = new Map<string, string>();
  const metaphors = new Map<string, number>();
  parts.forEach((p, i) => {
    for (const x of p.said?.numbers ?? []) {
      const id = first.has(x.id) ? x.id : byWhat.get(key(x.what));
      const was = id ? first.get(id) : undefined;
      if (!was) {
        first.set(x.id, { what: x.what, value: x.value, part: i });
        if (key(x.what)) byWhat.set(key(x.what), x.id);
      } else if (was.part !== i && flat(was.value) !== flat(x.value)) {
        issues.push({ kind: "number", text: `「${was.what}」第 ${was.part + 1} 段说 ${was.value}，第 ${i + 1} 段说 ${x.value}，前后不一样` });
      }
    }
    for (const m of p.said?.metaphors ?? []) {
      const at = metaphors.get(key(m));
      if (at === undefined) { if (key(m)) metaphors.set(key(m), i); }
      else if (at !== i) issues.push({ kind: "metaphor", text: `比喻「${m}」第 ${at + 1} 段和第 ${i + 1} 段都用了` });
    }
  });
  if (o.finished && parts.length && parts.every((p) => p.said)) {
    for (const x of fold(parts).open.values()) issues.push({ kind: "open", text: `第 ${x.part + 1} 段问的「${x.text}」到最后没回答` });
  }
  return issues;
}

/** 这一段的账换成新的（没有新账就去掉旧的：旧账说的是改掉以前的镜头） */
export function withSaid<P extends { id: string; said?: Said | undefined }>(parts: readonly P[], id: string, said: Said | undefined): P[] {
  return parts.map((p) => {
    if (p.id !== id) return p;
    const { said: _old, ...rest } = p;
    return (said ? { ...rest, said } : rest) as P;
  });
}
