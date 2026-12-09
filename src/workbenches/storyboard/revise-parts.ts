import { z } from "zod";
import { editShot, keepMade, newId, shotFromVibe, vibeOf, type RedoItem, type Shot, type Storyboard } from "../../core/storyboard/model.ts";
import { LONG_SECONDS, MAX_PARTS, MIN_PARTS, PART_SHOTS, Part, outlineSeconds, outlineText, partLabel, partsOf } from "../../core/storyboard/parts.ts";
import { VibeShot } from "../../server/motion/film-ai.ts";
import type { Services } from "../../server/services.ts";
import { runStructured } from "../../server/structured.ts";
import { SaidAnswer, ledgerPrompt, saidFrom, withSaid, type Said } from "../../core/storyboard/ledger.ts";
import { aboutLong, headOf, markSpoken, usage, writeDirectionOutline, writeDirectionPart, type PartsChanged, type Revised, type Revising } from "./vibe.ts";

/**
 * 长片的一句话改。整条几十镜一次改不动，也不该全改：
 * 1. 先认出改哪几段、要不要动大纲（一次调用，只给大纲和每段前两镜的旁白）；
 * 2. 要动大纲（加一段、删一段、调顺序、改某段长短）就先改大纲，留下的段沿用原来的 id，镜头还是它的；
 * 3. 要改的段一段一段重写（照一句话改整条的写法，一段最多 12 镜），每段接着前一段（前一段改过就用改过的），
 *    结尾接得上后一段；新加的段照写长片那样新写。没改到的段一字不动，做好的东西留着（keepMade）。
 * 写和改都带着前面各段的账（ledger.ts），写完换上这一段的新账；没改的段账不动。
 * AI 全写完才一次写回分镜（一步可撤销）：中途哪一段没写成，分镜原样不动，重试从头再来一次。
 * 前面加了、删了段的，后面各段第一镜画面上的「03 / 段名」跟着改，这一镜重出示意图。
 */

const PickParts = z.object({
  parts: z.array(z.number()).describe("要重写哪几段（大纲里的第几段，1 起）；只列真的要动的段，说的是整条的语气、风格才列所有段"),
  outline: z.enum(["keep", "change"]).describe("要加一段、删一段、调顺序或改某段的长短时 change，不然 keep"),
  what: z.string().describe("一句话：这句话要改什么"),
});

const NewOutline = z.object({
  parts: z.array(z.object({
    from: z.number().describe("原来是第几段（1 起）；新加的段填 0"),
    title: z.string().describe("段名，2–8 个字，像章节名"),
    goal: z.string().describe("这一段讲清什么：一句大白话，40 字以内"),
    seconds: z.number().describe("这一段多长（秒），10–120"),
    bridge: z.string().describe("这一段开头怎么接住上一段；第一段写全片开头 3 秒的钩子"),
    takeaway: z.string().describe("这一段看完记住的一句"),
  })).max(MAX_PARTS),
  note: z.string().describe("一句话：大纲改了什么"),
});

const NewPart = z.object({
  shots: z.array(VibeShot).max(PART_SHOTS),
  note: z.string().describe("一句话：这一段改了什么"),
  changed: z.array(z.number()).describe("这一段改了哪几镜（这一段里的第几镜，1 起）"),
  said: SaidAnswer,
});

/** 一段的长度不出这个范围（秒），和写大纲时一样 */
const PART_MIN = 10;
const PART_MAX = 120;
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
/** 一段第一镜画面上的段号：「03 / 段名」 */
const LABEL = /^\d{1,2}\s*\/\s*/;

/** 改完以后的一段：原样留下、按这句话重写、新写（新加的段，或原来还没有镜头的段） */
type How = "keep" | "revise" | "write";
interface Step {
  /** 改完以后的这一段（写过、改过的带着新账） */
  part: Part;
  /** 原来的哪一段（新加的没有） */
  was?: Part;
  how: How;
  /** 写回的镜头（keep：原来的） */
  shots: Shot[];
  /** 这一段里改了的第几镜（0 起） */
  changed: number[];
  note?: string;
}

function pickPrompt(b: Storyboard, text: string): string {
  const firsts = partsOf(b).map((g, i) => `${i + 1}.「${g.part!.title}」：${g.shots.slice(0, 2).map((s) => s.narration).join(" / ") || "（这一段还没有镜头）"}`);
  return `${headOf(b)}
${outlineText(b.parts)}
每段开头两镜的旁白：
${firsts.join("\n")}

用户说：${text}

先认出这句话要改哪几段：parts 只列真的要动的段（说的是整条的语气、风格才列所有段）。要加一段、删一段、调顺序或改某段的长短，outline 填 change，不然 keep。what 用一句话说要改什么。
只回答 JSON：{ "parts": [...], "outline": "keep", "what": "..." }。`;
}

/** 改大纲：留下的段沿用原来的 id（from：原来是第几段，0 起；新加的 null） */
async function changeOutline(services: Services, b: Storyboard, text: string, what: string, signal?: AbortSignal): Promise<{ outline: Part[]; from: Array<number | null>; note: string }> {
  const prompt = `${headOf(b)}
${outlineText(b.parts)}

用户说：${text}
要改的是：${what}

改这条长片的大纲。没改的段原样照抄（段名、讲什么、长度一个字都不改），from 填它原来是第几段；新加的段 from 填 0；删掉的段不写。按播放的顺序排。
- 一共 ${MIN_PARTS}–${MAX_PARTS} 段，每段 ${PART_MIN}–${PART_MAX} 秒；全片现在约 ${outlineSeconds(b.parts)} 秒，用户没说改总长就差不多这么长，最长 ${LONG_SECONDS} 秒。
- 第一段是全片的钩子和问题，最后一段是全片的落点；新加的段讲清一件事，和别的段是同一个主角、同一个世界，bridge 写清怎么接上前一段。
- 段名 2–8 个字，像章节名，不起文艺名、不用比喻。
只回答 JSON：{ "parts": [...], "note": "..." }。`;
  const a = await runStructured(prompt, NewOutline, { signal, usage: usage(services, b.projectId, "改大纲") });
  const used = new Set<number>();
  const rows = a.parts.slice(0, MAX_PARTS).map((x) => {
    const k = Math.round(Number(x.from)) - 1;
    // each part before is kept once: a second row claiming it is a new part
    const was = k >= 0 && k < b.parts.length && !used.has(k) ? b.parts[k] : undefined;
    if (was) used.add(k);
    const part = Part.parse({
      id: was?.id ?? newId("part"),
      title: (x.title ?? "").trim().slice(0, 12) || was?.title || "这一段",
      goal: (x.goal ?? "").trim().slice(0, 200) || was?.goal || "",
      seconds: clamp(Math.round(Number(x.seconds)) || was?.seconds || 30, PART_MIN, PART_MAX),
      bridge: (x.bridge ?? "").trim().slice(0, 200),
      takeaway: (x.takeaway ?? "").trim().slice(0, 200),
      // a part kept keeps its books (rewritten, it gets new ones)
      ...(was?.said ? { said: was.said } : {}),
    });
    return { part, from: was ? k : null };
  });
  if (rows.length < MIN_PARTS) throw new Error("AI 改出来的大纲少于三段，没用它");
  // longer than a long film can be: every part shortened in the same proportion
  const sum = rows.reduce((t, r) => t + r.part.seconds, 0);
  const fit = sum > LONG_SECONDS ? rows.map((r) => ({ ...r, part: { ...r.part, seconds: Math.max(PART_MIN, Math.round((r.part.seconds * LONG_SECONDS) / sum)) } })) : rows;
  return { outline: fit.map((r) => r.part), from: fit.map((r) => r.from), note: a.note.trim() };
}

function revisePartPrompt(b: Storyboard, outline: readonly Part[], k: number, cur: readonly Shot[], prev: readonly Shot[], next: Shot | undefined, text: string, what: string, books: string): string {
  const part = outline[k]!;
  const first = k === 0;
  const last = k === outline.length - 1;
  return `${headOf(b)}
${outlineText(outline)}

用户说：${text}
要改的是：${what}
${prev.length ? `上一段最后两镜（JSON，这一段第一镜从这里接着走）：\n${JSON.stringify(prev.map((s) => vibeOf(s)))}\n` : ""}${next ? `下一段第一镜（JSON，这一段的结尾要接得上它）：\n${JSON.stringify(vibeOf(next))}\n` : ""}
${books}

现在只改第 ${k + 1} 段「${part.title}」（约 ${part.seconds} 秒，要讲清：${part.goal}）。这一段现在的分镜（JSON）：
${JSON.stringify(cur.map((s, i) => ({ n: i + 1, ...vibeOf(s) })))}

按这句话改这一段。没被这句话影响的镜头原样照抄（一个字都不改），改了哪几镜写进 changed（这一段里的第几镜）。镜头数可以增减（最多 ${PART_SHOTS} 镜），但别为了改而改。
- 第一镜画面上的字第一行是「${partLabel(k, part)}」。${first ? "这是全片的开头：前 3 秒要点题。" : "第一镜接住上一段，不重新开场、不重复上一段讲过的。"}
- 这一段至少一镜 role 是「落点」${last ? "，这是全片的落点：最后一镜给一个能带走的用法，画面停住" : ""}。
- lines 只放旁白正在说的关键词（每行 8 个字以内，最多 2 行，第一镜的段名算一行）；narration 口语，12–22 个字；2–4 个节拍，每拍给观众一个新东西（靠画面和动作，不靠加字）；每个节拍一个新构图，主角每一镜都在，和别的段是同一个主角、同一个世界。
- 人名、年份、数字只用确定无疑的。
只回答 JSON：{ "shots": [...], "note": "...", "changed": [...], "said": {...} }。`;
}

/** 段号跟着段的新位置：第一镜画面上写着段号、又对不上的，改成「0k / 段名」（这一镜标要重出示意图） */
function relabel(b: Storyboard): { board: Storyboard; redo: RedoItem[] } {
  return partsOf(b).reduce((acc, g) => {
    const first = g.shots[0];
    const line = first?.lines[0];
    const want = g.part ? partLabel(g.index, g.part) : "";
    if (!first || !g.part || !line || !LABEL.test(line) || line === want) return acc;
    const r = editShot(acc.board, first.id, { lines: [want, ...first.lines.slice(1)] });
    return { board: r.board, redo: [...acc.redo, ...r.redo] };
  }, { board: b, redo: [] as RedoItem[] });
}

/** 每一段改完以后怎么来：要改的、新加的、长度或讲什么变了的重写，别的原样 */
function planSteps(b: Storyboard, outline: readonly Part[], from: ReadonlyArray<number | null>, picked: ReadonlySet<number>): Step[] {
  const groups = partsOf(b);
  return outline.map((part, k) => {
    const j = from[k] ?? null;
    const was = j === null ? undefined : b.parts[j];
    const shots = j === null ? [] : groups[j]!.shots;
    const how: How = !was || !shots.length ? "write" : picked.has(j!) || was.goal !== part.goal || was.seconds !== part.seconds ? "revise" : "keep";
    return { part, ...(was ? { was } : {}), how, shots, changed: [] };
  });
}

/** 要改的段按顺序写：每段接着前一段（前一段改过就用改过的，账也是），结尾接得上后一段原来的第一镜 */
async function writeSteps(services: Services, b: Storyboard, index: number, outline: readonly Part[], steps: readonly Step[], c: { text: string; what: string; signal?: AbortSignal; say: (s: string) => void }): Promise<Step[]> {
  const todo = steps.filter((s) => s.how !== "keep").length;
  const out: Step[] = [];
  for (const [k, st] of steps.entries()) {
    const before = out.flatMap((x) => x.shots);
    const n = out.filter((x) => x.how !== "keep").length + 1;
    // the outline as it is by now: the parts before this one as written in this change, with their books
    const live = [...out.map((x) => x.part), ...outline.slice(k)];
    if (st.how === "write") {
      c.say(`AI 在写第 ${k + 1} 段「${st.part.title}」（${n}/${todo}）`);
      const w = await writeDirectionPart(services, b, index, live, k, before, c.signal);
      out.push({ ...st, part: saidOn(st.part, w.said), shots: w.shots, changed: w.shots.map((_, i) => i) });
    } else if (st.how === "revise") {
      c.say(`AI 在改第 ${k + 1} 段「${st.part.title}」（${n}/${todo}）`);
      const books = ledgerPrompt(live.slice(0, k), { last: k === outline.length - 1, own: st.part.said });
      const a = await runStructured(revisePartPrompt(b, outline, k, st.shots, before.slice(-2), steps[k + 1]?.shots[0], c.text, c.what, books.text), NewPart, { signal: c.signal, usage: usage(services, b.projectId, `改第 ${k + 1} 段`) });
      if (a.shots.length < 2) throw new Error(`AI 改出来的第 ${k + 1} 段少于两镜，没用它`);
      const shots = a.shots.map((v) => ({ ...shotFromVibe(v), partId: st.part.id }));
      out.push({ ...st, part: saidOn(st.part, saidFrom(a.said, books.table, shots)), shots, changed: a.changed.map((x) => Math.round(Number(x)) - 1).filter((i) => i >= 0 && i < shots.length), note: a.note.trim() });
    } else {
      out.push(st);
    }
  }
  return out;
}

/** 一段换上新账（没交账：去掉旧账，它说的是改掉以前的镜头） */
const saidOn = (p: Part, said: Said | undefined): Part => withSaid([p], p.id, said)[0]!;

/** 写好的各段放回写回时的分镜：没改的段用它那时的镜头，改了的段留下做好的东西和新账；段号跟着新位置 */
function applySteps(now: Storyboard, out: readonly Step[], note: string, parts: PartsChanged): Revised {
  const mine = new Map(partsOf(now).flatMap((g) => (g.part ? [[g.part.id, g.shots] as const] : [])));
  const each = out.map((st) => {
    const cur = st.was ? mine.get(st.was.id) ?? [] : [];
    if (st.how === "keep") return { shots: cur, redo: [] as RedoItem[] };
    return markSpoken(cur, keepMade(cur, st.shots).map((s) => ({ ...s, partId: st.part.id })));
  });
  const r = relabel({ ...now, parts: out.map((st) => st.part), shots: each.flatMap((x) => x.shots) });
  const groups = partsOf(r.board);
  const changed = out.flatMap((st, k) => (st.how === "keep" ? [] : st.changed.map((i) => groups[k]!.from + i + 1)));
  return { board: r.board, note, redo: [...each.flatMap((x) => x.redo), ...r.redo], changed, parts };
}

/**
 * 长片按一句话改（不带 shotId 的那种）。only：用户点名的那一段（0 起），不用 AI 认段、不动大纲。onStep：做到哪一步了
 * （任务上的那一行）。返回的 apply 用写回时的分镜（AI 写的时候分镜可能被别处改过：每段按 id 取它那时的镜头）。
 */
export async function reviseParts(services: Services, b: Storyboard, ask: string, o: { signal?: AbortSignal; onStep?: (text: string) => void; only?: number } = {}): Promise<Revising> {
  const text = ask.trim();
  if (!text) throw new Error("说一句要怎么改");
  const index = b.chosen;
  if (index === undefined || !b.parts.length) throw new Error("这条分镜没有分段");
  const say = o.onStep ?? (() => undefined);
  if (o.only !== undefined && !b.parts[o.only]) throw new Error(`没有第 ${o.only + 1} 段：这条分镜分 ${b.parts.length} 段`);
  if (o.only === undefined) say("AI 在认要改哪几段");
  const pick = o.only !== undefined
    ? { parts: [o.only + 1], outline: "keep" as const, what: text }
    : await runStructured(pickPrompt(b, text), PickParts, { signal: o.signal, usage: usage(services, b.projectId, "认出改哪几段") });
  const picked = new Set(pick.parts.map((n) => Math.round(Number(n)) - 1).filter((k) => k >= 0 && k < b.parts.length));
  const what = pick.what.trim() || text;
  if (pick.outline === "change") say("AI 在改大纲");
  const o2 = pick.outline === "change" ? await changeOutline(services, b, text, what, o.signal) : { outline: b.parts, from: b.parts.map((_, k) => k), note: "" };
  const steps = planSteps(b, o2.outline, o2.from, picked);
  const removed = b.parts.filter((p) => !o2.outline.some((x) => x.id === p.id));
  const keptOrder = steps.flatMap((s) => (s.was ? [b.parts.indexOf(s.was)] : []));
  const moved = keptOrder.some((x, i) => i > 0 && x < keptOrder[i - 1]!);
  if (steps.every((s) => s.how === "keep") && !removed.length && !moved && o2.outline.every((p, k) => p.title === b.parts[k]?.title)) {
    throw new Error("没认出要改哪一段：说具体一点，比如「第 2 段开头换个例子」");
  }
  const out = await writeSteps(services, b, index, o2.outline, steps, { text, what, signal: o.signal, say });
  const parts: PartsChanged = {
    revised: out.flatMap((s, k) => (s.how !== "keep" && s.was ? [k + 1] : [])),
    added: out.filter((s) => !s.was).map((s) => s.part.title),
    removed: removed.map((p) => p.title),
    moved,
    // more than half the parts rewritten or taken out (a new part loses nothing)
    big: (out.filter((s) => s.how === "revise").length + removed.length) * 2 > b.parts.length,
  };
  const note = [o2.note, ...out.map((s) => s.note ?? "")].filter(Boolean).slice(0, 3).join("；") || what;
  return { apply: (now) => applySteps(now, out, note, parts) };
}

/**
 * 短片按一句话改成长片（要的长度超过短片，分段长片开着）：按要的长度写大纲（和开长片时写大纲一样），现在的镜头当第 1 段的
 * 底子改（开头能用的留着、做好的东西留着），后面几段照写长片那样新写。全写完才一次写回（一步可撤销）；原来的短片收进之前的
 * 版本（flow.ts writeAsked），换回来又是短片。
 */
export async function growLong(services: Services, b: Storyboard, ask: string, seconds: number, o: { signal?: AbortSignal; onStep?: (text: string) => void } = {}): Promise<Revising> {
  const index = b.chosen;
  if (index === undefined || !b.shots.length) throw new Error("还没有分镜：先选一个方向");
  const say = o.onStep ?? (() => undefined);
  const want = Math.min(Math.round(seconds), LONG_SECONDS);
  const grown: Storyboard = { ...b, brief: { ...b.brief, seconds: want, long: true } };
  say("AI 在写大纲");
  const outline = await writeDirectionOutline(services, grown, index, o.signal);
  // the short film as one part, so the steps of a change by parts carry it: its shots are part 1's ground
  const seed = Part.parse({ id: newId("part"), title: outline[0]!.title, goal: "", seconds: PART_MIN });
  const asLong = (x: Storyboard): Storyboard => ({ ...x, parts: [seed], shots: x.shots.map((s) => ({ ...s, partId: seed.id })) });
  const steps = planSteps(asLong(grown), outline, outline.map((_, k) => (k === 0 ? 0 : null)), new Set([0]));
  const what = `把现在这条短片收成长片的第 1 段「${outline[0]!.title}」：开头能用的镜头原样留着，只讲到这一段要讲清的为止，后面的内容留给后面几段`;
  const out = await writeSteps(services, asLong(grown), index, outline, steps, { text: ask.trim(), what, signal: o.signal, say });
  const total = outlineSeconds(outline);
  const parts: PartsChanged = { revised: [1], added: outline.slice(1).map((p) => p.title), removed: [], moved: false, big: true, grown: { parts: outline.length, seconds: total } };
  const note = `改成了${aboutLong(total)}的长片，分 ${outline.length} 段：${outline.map((p) => p.title).join("、")}。`;
  return {
    apply: (now) => {
      const r = applySteps(asLong(now), out, note, parts);
      return { ...r, board: { ...r.board, brief: { ...now.brief, seconds: want, long: true } } };
    },
  };
}
