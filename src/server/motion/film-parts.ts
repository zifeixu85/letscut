import { z } from "zod";
import { READ_RATE } from "../../core/storyboard/model.ts";
import { runStructured } from "../structured.ts";
import type { OneThing } from "./craft-ai.ts";
import { finishScript, ScriptShotAnswer, userFirst, type ScriptShot, type VibeDirection, type VibeShot } from "./film-ai.ts";
import { COPY_RULES, PICTURE_RULES, type PolishReport } from "./film-copy.ts";

/**
 * 长片（分镜的分段长片，docs/requests/storyboard-parts.md）：先写大纲分 3—8 段，再一段一段写镜头。同一个主角、世界、画风、
 * 音乐都来自方向，一段的写法、文案和画面规矩都和一整条短片（writeVibeScript）一样，只是每段有自己的小问题和小答案，
 * 第一镜接住上一段、画面上写「02 / 段名」，全片的钩子只在第一段、全片的落点在最后一段。
 */

/** 大纲里的一段（分镜那边再给它 id） */
export interface OutlinePart { title: string; goal: string; seconds: number; bridge: string; takeaway: string }

const OutlineAnswer = z.object({
  parts: z.array(z.object({
    title: z.string().describe("段名，2–8 个字，像章节名（「先问需求」「做个最小交付」）；画面上会写成「02 / 段名」"),
    goal: z.string().describe("这一段讲清什么：一句大白话，40 字以内"),
    seconds: z.number().describe("这一段多长（秒），10–120"),
    bridge: z.string().describe("这一段开头怎么接住上一段：主角从哪儿走过来、观众带着什么问题进来；第一段写全片开头 3 秒的钩子"),
    takeaway: z.string().describe("这一段看完记住的一句"),
  })).max(8),
});

/** 一段的长度不出这个范围（秒） */
const PART_MIN = 10;
const PART_MAX = 120;
/** 一段最多几镜（和一次写整条的上限一样） */
const PART_SHOTS = 12;

const head = (topic: string, one: OneThing, d: VibeDirection): string => `题目：${topic}
一件事：${one.core}；看完记住：${one.takeaway}；贯穿的例子：${one.example}
创意方向「${d.name}」：${d.oneLine}
主角：${d.protagonist}
前 3 秒：${d.firstTwoSeconds}
节拍：${d.beats}
音乐：${d.music.bpm} bpm，${d.mood}
${d.emotion ? `情绪：${d.emotion}\n` : ""}`;

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/**
 * 写大纲：3—8 段，每段的长度加起来约等于 seconds（AI 给的长度按比例拉齐，每段仍在 10–120 秒）。少于三段算没写成；
 * 多于八段只留前八段。
 */
export async function writeVibeOutline(topic: string, one: OneThing, d: VibeDirection, o: { seconds: number; usage?: { projectDir: string; label: string }; signal?: AbortSignal; userBrief?: string }): Promise<OutlinePart[]> {
  const seconds = o.seconds;
  const prompt = `${head(topic, one, d)}
${userFirst(o.userBrief)}${COPY_RULES}

这是一条约 ${Math.round(seconds / 60 * 2) / 2} 分钟（约 ${seconds} 秒）的长片。先写大纲：分 3–8 段（一般 ${clamp(Math.round(seconds / 45), 3, 8)} 段左右），之后会一段一段写镜头。
- 第一段：开头的案例或现象，和全片要回答的问题（全片的钩子），一般 20–40 秒。
- 中间每段讲清一件事：一个小问题、一个答案、一个身边的例子。题目本身有几步、几条的，一步一段，按它的顺序。
- 最后一段：全片的落点，和看完能带走的用法。
- 每段 ${PART_MIN}–${PART_MAX} 秒，加起来约 ${seconds} 秒（差不超过一成）。
- 同一个主角、同一个世界贯穿全片；段和段之间靠主角走到下一个地方接上，bridge 写清怎么接。
- 段名像章节名，2–8 个字，不起文艺名、不用比喻。
- 人名、年份、数字只用确定无疑的。

只回答 JSON：{ "parts": [...] }。`;
  const a = await runStructured(prompt, OutlineAnswer, { signal: o.signal, usage: o.usage });
  const parts = a.parts.slice(0, 8).map((p) => ({
    title: (p.title ?? "").trim().slice(0, 12) || "这一段",
    goal: (p.goal ?? "").trim().slice(0, 200),
    seconds: clamp(Number(p.seconds) || 30, PART_MIN, PART_MAX),
    bridge: (p.bridge ?? "").trim().slice(0, 200),
    takeaway: (p.takeaway ?? "").trim().slice(0, 200),
  }));
  if (parts.length < 3) throw new Error("AI 写的大纲少于三段");
  // the lengths scaled to the whole film's (each still within one part's range)
  const sum = parts.reduce((t, p) => t + p.seconds, 0);
  return parts.map((p) => ({ ...p, seconds: Math.round(clamp((p.seconds * seconds) / sum, PART_MIN, PART_MAX)) }));
}

/**
 * 写一段时顺带要的一份回答（分镜的已讲账本）：text 放进提示，answer 是回答里多出来的 said 字段，拿到就交给 onAnswer。
 */
export interface PartSaid<S extends z.ZodTypeAny> { text: string; answer: S; onAnswer: (said: z.infer<S>) => void }

/**
 * 写第 k 段（0 起）的镜头：最多 12 镜。prev：上一段最后两镜（第一镜从那里接着走）。said：顺带要的账（不给就只要镜头）。
 * 写完照整条那样念一遍。
 */
export async function writeVibePart<S extends z.ZodTypeAny>(topic: string, one: OneThing, d: VibeDirection, outline: readonly OutlinePart[], k: number, o: { prev?: readonly VibeShot[]; said?: PartSaid<S>; usage?: { projectDir: string; label: string }; signal?: AbortSignal; userBrief?: string; onPolish?: (r: PolishReport) => void } = {}): Promise<ScriptShot[]> {
  const part = outline[k];
  if (!part) throw new Error("大纲里没有这一段");
  const n = k + 1;
  const label = `${String(n).padStart(2, "0")} / ${part.title}`;
  const first = k === 0;
  const last = k === outline.length - 1;
  const shots = clamp(Math.round(part.seconds / 6), 3, PART_SHOTS);
  const prompt = `${head(topic, one, d)}
${userFirst(o.userBrief)}${COPY_RULES}

${PICTURE_RULES}

这是一条分 ${outline.length} 段的长片，全片大纲：
${outline.map((p, i) => `${i + 1}. ${p.title}（约 ${p.seconds} 秒）：${p.goal}${p.takeaway ? `｜记住：${p.takeaway}` : ""}`).join("\n")}

现在只写第 ${n} 段「${part.title}」的分镜，约 ${part.seconds} 秒，分 ${shots} 镜左右（最多 ${PART_SHOTS} 镜）。这一段要讲清：${part.goal}
${part.bridge ? `开头：${part.bridge}\n` : ""}${o.prev?.length ? `上一段最后两镜（JSON，第一镜的画面从这里接着走：主角在哪、镜头往哪去）：\n${JSON.stringify(o.prev.map((s) => ({ narration: s.narration, picture: s.picture, lines: s.lines })))}\n` : ""}${o.said ? `\n${o.said.text}\n` : ""}
- 第一镜画面上的字第一行写「${label}」，让观众知道到了哪一段；旁白接住上一段，${first ? "也就是全片的开头：开头 3 秒就是钩子，按文案规矩开头（案例里先问观众会怎么选，或亮出一个他见过的现象），观众一看就知道这条片讲什么" : "不再重新开场、不重复上一段讲过的"}。
- 这一段有自己的一个小问题和一个答案；至少一镜 role 是「落点」${last ? "，这是全片的落点：最后一镜给一个能带走的用法，一句话收住，画面停住留 2 秒" : "，落点之后留一个往下一段走的悬念"}。
- hook：每一镜留给观众的悬念，下一镜接住它；不一定是问句${last ? "；最后一镜写空字符串" : ""}。
- flair：这一段最多标一镜放科幻色彩和炫的动效（${first ? "就是第一镜" : "这一段的落点那一镜"}），画面说明里把炫的写在这一镜。
- 读得完，再给新东西：旁白会变成字幕一直在画面上，lines 只放旁白正在说的关键词或数字（每行 8 个字以内，每镜最多 2 行，第一镜的段名算一行）；每镜 2–4 个节拍，每个节拍一个新东西，靠画面和动作，不靠加字。
- 每个节拍一个新构图（镜头在同一个世界里移动、钻进物件、形状变形），不在同一张图上叠加；主角每一镜都在，和别的段是同一个主角、同一个世界。
- narration：旁白，口语，每镜 12–22 个字；这一段旁白读完不超过 ${Math.round(part.seconds * 0.8)} 秒（一秒约 ${READ_RATE} 个字），这一段长度在 ${Math.round(part.seconds * 0.75)}–${Math.round(part.seconds * 1.25)} 秒之间。
- role：标出每一镜在这一段里的位置（钩子 / 铺垫 / 反差 / 悬念 / 落点 / 收尾）。energy：这一段里开头低、落点最高、结尾回落${first ? "" : "，整体不低于上一段的结尾太多"}。
- 人名、年份、数字只用确定无疑的，拿不准就不写具体数字。

只回答 JSON：{ "shots": [...]${o.said ? ', "said": {...}' : ""} }。`;
  const shotsAnswer = z.array(ScriptShotAnswer).max(PART_SHOTS);
  const a = o.said
    ? await runStructured(prompt, z.object({ shots: shotsAnswer, said: o.said.answer }), { signal: o.signal, usage: o.usage })
    : await runStructured(prompt, z.object({ shots: shotsAnswer }), { signal: o.signal, usage: o.usage });
  if (a.shots.length < 2) throw new Error(`AI 写的第 ${n} 段少于两镜`);
  // runStructured checked it against o.said.answer: it is that schema's type
  if (o.said && "said" in a) o.said.onAnswer(a.said as z.infer<S>);
  return finishScript(topic, a.shots.slice(0, PART_SHOTS), o);
}
