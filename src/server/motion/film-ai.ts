import { z } from "zod";
import { MusicSpec, Palette, PALETTES, SCALES } from "../../core/motion/music.ts";
import { BANNED_EVERYWHERE, styleFromTheme, type StyleSpec } from "../../core/motion/style.ts";
import { motionTheme } from "../../core/motion/themes.ts";
import { READ_RATE } from "../../core/storyboard/model.ts";
import { runStructured } from "../structured.ts";
import { LOCAL_FONTS, toStyle, type Direction, type OneThing } from "./craft-ai.ts";
import { COPY_RULES, PICTURE_RULES, polishNarration, type PolishReport } from "./film-copy.ts";
import { motionLog } from "./motion-log.ts";

/**
 * 第三轮（声音先行、画面转换不叠加、要有质感）的片子级 AI：出创意方向（带主角和音乐数字）、写分镜（画面上的字、
 * 旁白、每个节拍的构图、强度）。每一镜的页面还是 craft-ai 的 writePage 写、strictReview 查。
 */

const LooseSound = z.object({
  palette: Palette.describe(Object.entries(PALETTES).map(([k, v]) => `${k}：${v}`).join("；")),
  bpm: z.number().describe("60–140"),
  root: z.string().describe("调的主音：C、C#、D … B"),
  scale: z.string().describe(Object.keys(SCALES).join(" / ")),
  progression: z.array(z.number()).describe("和弦级数 1–7，四个或八个，一小节一个"),
  mood: z.string().describe("一句话：这段音乐给人什么感觉"),
});

const LooseVibeDirection = z.object({
  name: z.string().describe("方向名：12 个字以内，一眼知道讲什么，可以是一个问题；不起文艺名、不用比喻"),
  oneLine: z.string().describe("一句大白话：观众会看到什么具体的东西和结果，30 个字以内；不写比喻、不写意义"),
  protagonist: z.string().describe("贯穿全片的主角：一个具体的东西（一架飞机、一块冰、一张联系人卡……），每一镜都在，转场跟着它走"),
  emotion: z.string().describe("先设计情绪：用的是哪种情绪钩子（判断错再翻过来、反常的现象、悬念……），情绪曲线怎么走，翻过来或揭晓在哪一镜"),
  firstTwoSeconds: z.string().describe("前 3 秒：有反直觉的点就先让观众下判断（问他会怎么选）；没有就亮出一个观众见过的具体现象，问出他想知道的；屏幕上一句大白话"),
  beats: z.string().describe("一行节拍：开头的案例或现象 → 判断错、翻过来（有的话）→ 概念名和原因 → 身边的例子 → 带走的用法"),
  aspect: z.enum(["9:16", "16:9", "1:1", "3:4"]),
  look: z.string().describe("一句大白话的画风，给用户在卡片上看：什么颜色、什么材质、什么空间，20 个字以内，比如「黑色机库里，一架顶光照着的金属飞机」"),
  style: z.any(),
  sound: LooseSound,
  why: z.string(),
});

/** 画幅：竖屏、横屏、方形 */
export type VibeAspect = "9:16" | "16:9" | "1:1";
const ASPECT_NAME: Record<VibeAspect, string> = { "9:16": "竖屏", "16:9": "横屏", "1:1": "方形" };

export interface VibeDirection extends Omit<Direction, "aspect"> {
  aspect: VibeAspect;
  protagonist: string; music: MusicSpec; mood: string; emotion?: string;
  /** 一句大白话的画风（颜色、材质、空间），卡片上的画风说明用；style.world 是给写页面的 AI 看的长描述 */
  look?: string;
}

const NOTE = /^(C#?|D#?|E|F#?|G#?|A#?|B)$/;

function toMusic(x: z.infer<typeof LooseSound>, seed: number): MusicSpec {
  return MusicSpec.parse({
    bpm: Math.round(Math.min(140, Math.max(60, Number(x.bpm) || 96))),
    root: NOTE.test(x.root?.trim()) ? x.root.trim() : "D",
    scale: x.scale in SCALES ? x.scale : "minor",
    progression: (x.progression?.length ? x.progression : [1, 6, 3, 7]).map((n) => Math.min(7, Math.max(1, Math.round(n)))).slice(0, 8),
    palette: x.palette,
    seed,
  });
}

/** 片子的结构：two-act 是两幕式反差（同一个开头、一点点差别、结局完全不同） */
export type VibeStructure = "two-act";

const TWO_ACT = "这一支必须用两幕式反差：第一幕和第二幕的开头一模一样（同一个场景、同一个镜头、同一段音乐动机），只差一点（一个条件、一个数、一种材料），结局完全不同；观众一眼看出是同一个实验重跑了一次。开头 3 秒先亮出反常的那个结局、问出问题，再回头重跑两幕；每一幕都要快，不要用 20 秒演第一幕。最后一句话解释为什么。";

/** 用户自己的要求（来自他在对话里说的、或别的 Skill 定的做法）：优先于这里所有默认做法 */
export const userFirst = (userBrief?: string): string => (userBrief?.trim() ? `用户自己的要求（来自他的对话或他用的别的 Skill），优先于下面所有默认做法，冲突时照用户的来：\n${userBrief.trim()}\n\n` : "");

export async function proposeVibeDirections(topic: string, o: { usage?: { projectDir: string; label: string }; signal?: AbortSignal; avoid?: string; structure?: VibeStructure; userBrief?: string; /** 用户自己选的画幅（选了横屏，三个方向不能各提各的）：给了三个方向都用它；不给（自动）才让方向自己选 */ aspect?: VibeAspect; /** 长片（分镜的分段长片）：多长，方向要撑得起；不给是一两分钟的短片，和以前一样 */ long?: { seconds: number } } = {}): Promise<{ oneThing: OneThing; directions: VibeDirection[] }> {
  // 风格的结构和第二轮一样（色值、字体、字号、缓动……），只把格式写在说明里，拿到后校正
  const prompt = `题目：${topic}
观众：刷手机信息流的普通人，第一眼决定看不看。

${userFirst(o.userBrief)}${COPY_RULES}

${PICTURE_RULES}

你在为一条「vibe 知识大赏」式的讲解片想创意。做得好的这类片子有这些共同点：
- 声音先行：从头到尾有背景音乐，给人沉浸感；人声可有可无，很多只靠画面上的字讲。
- 一个贯穿全片的主角（一个光点、一个小物件、一个指针……）在一个连贯的世界里走，镜头跟着它推近、平移、钻进去、变形，每个节拍换一个新构图，不在同一张图上叠加。
- 每一帧只讲一件事，字很少，字本身是构图的一部分。
- 有质感：光、辉光、影子、景深、有体积感的小物件（黏土、纸片、金属、玻璃），不是课本线图。
- 开头 3 秒点题：观众在 3 秒内就知道这条片要回答什么问题、为什么值得看。按上面的文案规矩开头（案例里让他先下判断，或一个他见过的现象加一个问题）；不要从铺垫、定义或一个看不出用意的物件开始。
- 信息增量但读得完：短视频每一秒都要给新东西，但新东西主要靠画面（新画面、动作、镜头去到下一个地方、音乐或音效的变化），不靠加字。字幕已经占满观众的读速，画面上的字只放旁白正在说的关键词；字多的画面要停到读完再换。
- 中段说出概念名和原因，再接两三个身边的例子；结尾给一个能带走的用法。
- 先设计情绪，再设计画面：每个方向写清它的情绪钩子和情绪曲线，哪里是反差、哪里是落点；落点之后画面停一停，留给观众感受。
${o.structure === "two-act" ? `- ${TWO_ACT}三个方向都用这个结构，差别在世界、主角和风格。\n` : "- 「两幕式反差」适合有反直觉的点的题目：同一个开头、一点点差别，结局完全不同；没有反直觉的点就用别的结构，别硬套。\n"}
先写「一件事」：core 一句大白话讲清核心概念；takeaway 看完能带走的用法（下次遇到时先做什么、先问什么）；example 开头用的那个真实案例或具体现象。

${o.aspect ? `画幅：用户自己选了 ${o.aspect}（${ASPECT_NAME[o.aspect]}），三个方向都用这个画幅，构图按它设计，aspect 一律填 ${o.aspect}。` : "画幅：用户没选，每个方向按自己的构图选（9:16 竖屏、16:9 横屏、1:1 方形），在 why 里用一句话说为什么选这个画幅。"}
${o.long ? `长度：这条片子约 ${Math.round(o.long.seconds / 60 * 2) / 2} 分钟（约 ${o.long.seconds} 秒），会先分 3–8 段、再一段一段写镜头。方向要撑得起这么长：主角和它的世界要能走过好几个地方、讲清好几件事；全片开头的钩子和最后的落点照样要有；「一件事」是整条片子的那一件，各段是把它讲透的几步。` : ""}

再写 3 个创意方向，三部不同的片子（开头的案例或现象、主角、风格、音乐都不同）；推荐的放第一个，其中一个是大胆版。名字和简介是给普通用户看的：大白话，一眼知道讲什么，不起文艺名。${o.avoid ? `不要用：${o.avoid}。` : ""}
- style：{ name, world, colors{bg,surface,ink,ink2,main,accent}（#RRGGBB，一个主色加中性色，正文和底色对比度至少 7）, fonts{display,body,mono}（只能从这些本机字体挑：${LOCAL_FONTS.join("、")}）, sizes{hero,title,body,label,caption}（px，短边 1080）, easing{enter,move,exit}（cubic-bezier）, durations{enter,move,exit}（秒）, motifs[], banned[], texture }。
- sound：音乐的数字，跟着题目走（讲物理可以冷一些、带律动；讲哲学可以氛围铺底加拨弦；讲人可以温暖）。
- 所有方向都禁用：${BANNED_EVERYWHERE.join("；")}。
- 人名、年份、数字只用确定无疑的，拿不准就不写具体数字。

只回答 JSON：{ oneThing, directions }。`;
  const a = await runStructured(prompt, z.object({ oneThing: z.object({ core: z.string(), takeaway: z.string(), example: z.string() }), directions: z.array(LooseVibeDirection).max(3) }), { signal: o.signal, usage: o.usage });
  if (a.directions.length < 2) throw new Error("AI 只给了一个创意方向");
  return {
    oneThing: a.oneThing,
    // 用户选了画幅就照用户的，AI 写错了也改回来
    directions: a.directions.map((d, i) => ({ ...d, aspect: o.aspect ?? (d.aspect === "3:4" ? "9:16" : d.aspect), look: (d.look ?? "").trim(), style: safeStyle(d.style, i), music: toMusic(d.sound, 11 + i), mood: d.sound.mood }) as VibeDirection),
  };
}

/** AI 给的风格格式不对时，换一套现成风格兜底（不让整片失败） */
function safeStyle(x: unknown, i: number): StyleSpec {
  try {
    return toStyle(x as Parameters<typeof toStyle>[0]);
  } catch {
    return styleFromTheme(motionTheme(["night", "paper", "signal"][i % 3]));
  }
}

export const VibeShot = z.object({
  role: z.string().describe("这一镜在情绪曲线里的位置：钩子 / 铺垫 / 反差 / 悬念 / 落点 / 收尾"),
  lines: z.array(z.string()).max(2).describe("画面上的字：只放旁白里正在说的关键词或数字，每行 8 个字以内，最多 2 行（旁白会变成字幕一直在画面上）"),
  narration: z.string().describe("旁白（口语，一两句完整的话，一句只说一件事，12–22 个字；配音版读出来，没有配音的版本变成字幕，观众要读完它）"),
  picture: z.string().describe("画面：主角在哪、镜头从上一镜怎么移过来（推近 / 平移 / 钻进 / 变形）、这一镜的世界里有什么"),
  beats: z.array(z.object({ action: z.string().describe("这一拍换成什么构图、画面里什么在动、镜头怎么动"), line: z.string().describe("这一拍出现的字（来自 lines，没有就空字符串）"), new: z.string().describe("这一拍观众新得到的是什么（一个新画面 / 一个动作 / 新数字 / 转折），和上一拍不能一样") })).max(5).describe("2–4 个节拍，每个节拍一个新东西；长短按要读的字来定"),
  energy: z.number().describe("这一镜的强度 0–1（决定音乐有多满）"),
});
export type VibeShot = z.infer<typeof VibeShot>;

/**
 * 写分镜时 AI 多给的两样（只在写分镜这一步要，VibeShot 本身不加：分镜台改分镜时也用 VibeShot 让 AI 输出，codex 的严格模式不认可可选字段）。
 * flair：这一镜是放科幻色彩和炫的动效的两镜之一；hook：这一镜留给观众的悬念。
 */
export const ScriptShotAnswer = VibeShot.extend({
  flair: z.boolean().describe("这一镜是放科幻色彩和炫的动效的那两镜之一（开头，和反转那一镜；没有反转就是落点）"),
  hook: z.string().describe("这一镜留给观众的悬念：一个让他判断错的地方、一句没说完的话、一个反常的结果；不一定是问句；最后一镜写空字符串"),
});
export type ScriptShot = VibeShot & { flair: boolean; hook: string; /** 念一遍判了不顺、改了还不顺，留的原句：为什么不顺 */ stiff?: string };

export async function writeVibeScript(topic: string, one: OneThing, d: VibeDirection, o: { seconds?: number; usage?: { projectDir: string; label: string }; signal?: AbortSignal; structure?: VibeStructure; userBrief?: string; /** 「念一遍」改了哪几句、哪几句改了还不顺（对照稿、日志用） */ onPolish?: (r: PolishReport) => void } = {}): Promise<ScriptShot[]> {
  const seconds = o.seconds ?? 60;
  // the shot count asked for never goes past what the answer may hold (12 below): a long film asked 「40 镜左右」 would come
  // back cut to 12 or not at all
  const prompt = `题目：${topic}
一件事：${one.core}；看完记住：${one.takeaway}；贯穿的例子：${one.example}
创意方向「${d.name}」：${d.oneLine}
主角：${d.protagonist}
前 3 秒：${d.firstTwoSeconds}
节拍：${d.beats}
音乐：${d.music.bpm} bpm，${d.mood}
${d.emotion ? `情绪：${d.emotion}\n` : ""}
${userFirst(o.userBrief)}${COPY_RULES}

${PICTURE_RULES}

写这条片子的分镜，总长大约 ${seconds} 秒，分 ${Math.min(12, Math.max(6, Math.round(seconds / 6)))} 镜左右。
- 开头 3 秒（第一镜）就是钩子：按文案规矩开头（案例里先问观众会怎么选，或亮出一个他见过的现象），lines 的第一行就是这个问题，观众一看就知道这条片讲什么；旁白第一句就是它。不要从铺垫、定义或看不出用意的物件开始。
- 按文案规矩的结构走：开头的案例或现象 → 判断错、翻过来（有反直觉的点才有）→ 中段说出概念名和原因 → 两三个身边的例子，每个一镜，带具体的数或东西 → 最后一镜给一个能带走的用法。
- hook：每一镜留给观众的悬念（让他判断错的地方、一句没说完的话、一个反常的结果），下一镜接住它；不一定是问句。
- flair：标出放科幻色彩和炫的动效的那两镜（开头，和反转那一镜；没有反转就是落点），只标两镜，画面说明里把炫的写在这两镜。
- 读得完，再给新东西（字幕加画面上的字叠在一起，人还没看清画面就跳了）：旁白会变成字幕一直在画面上，已经占满观众每秒 4–5 个字的读速。所以 lines 只放旁白正在说的关键词或数字（每行 8 个字以内，每镜最多 2 行），不要另写一句；每镜 2–4 个节拍，每个节拍给观众一个新东西（写在 new 里），新东西优先靠画面和动作，不靠加字；一个画面要停到观众看清它、读完新出现的字再换，字多就停久。同一件事不讲超过一个节拍。
- 每个节拍一个新构图（镜头在同一个世界里移动、钻进物件、形状变形），不在同一张图上叠加；主角每一镜都在。
- lines：画面上的字，很少；没有声音时观众读字幕（就是旁白）加上这些关键词，也要能把事讲清。最后一镜一句话收住。
- narration：旁白，口语，和画面上的字讲同一件事；每镜 12–22 个字，句子之间留停顿让画面自己讲；全片旁白读完不超过 ${Math.round(seconds * 0.8)} 秒（一秒约 ${READ_RATE} 个字），宁可少说一句。片长要在 ${Math.round(seconds * 0.75)}–${Math.round(seconds * 1.25)} 秒之间。
${o.structure === "two-act" ? `- ${TWO_ACT}分镜里第一幕、第二幕的开头那一镜，画面说明要写成同一个构图；role 写「第一幕」「第二幕·反差」这样。\n` : ""}- role：标出每一镜在情绪曲线里的位置，至少有一镜是「反差」或「反转」（用反转开头时，翻过来的那一镜写「反转」）、一镜是「落点」；落点那一镜的最后一个节拍画面停住，留 2 秒给观众感受。
- energy：开头低、中段起来、高潮（反差、落点）最高、结尾回落。
- 人名、年份、数字只用确定无疑的，拿不准就不写具体数字。

只回答 JSON：{ "shots": [...] }。`;
  const a = await runStructured(prompt, z.object({ shots: z.array(ScriptShotAnswer).max(12) }), { signal: o.signal, usage: o.usage });
  if (a.shots.length < 3) throw new Error("AI 写的分镜少于三镜");
  return finishScript(topic, a.shots, o);
}

/**
 * AI 写回来的一串镜头：字段理顺，再念一遍（念着别扭、一句里塞两件事的重写；没改成也不让分镜失败，留原句）。
 * 整条写（writeVibeScript）和长片写一段（film-parts.ts）共用。
 */
export async function finishScript(topic: string, answer: ReadonlyArray<z.infer<typeof ScriptShotAnswer>>, o: { usage?: { projectDir: string; label: string }; signal?: AbortSignal; onPolish?: (r: PolishReport) => void }): Promise<ScriptShot[]> {
  const shots: ScriptShot[] = answer.map((s) => ({
    ...s,
    role: (s.role ?? "").trim(),
    lines: s.lines.map((l) => l.trim()).filter(Boolean).slice(0, 3),
    beats: (s.beats.length ? s.beats : [{ action: s.picture, line: s.lines[0] ?? "", new: s.picture }]).slice(0, 7),
    energy: Math.min(1, Math.max(0, Number(s.energy) || 0.5)),
    flair: Boolean(s.flair),
    hook: (s.hook ?? "").trim(),
  }));
  // 念一遍：念着别扭、一句里塞两件事的重写（没改成也不让分镜失败，留原句）。成没成、用了多久都交出去、记下来
  const t0 = Date.now();
  try {
    const p = await polishNarration(topic, shots, { usage: o.usage, signal: o.signal });
    const report = { changes: p.changes, stiff: p.stiff, ms: Date.now() - t0 };
    o.onPolish?.(report);
    await motionLog(o.usage, { step: "念一遍", ok: true, ms: report.ms, changed: p.changes.length, stiff: p.stiff.length });
    const stiff = new Map(p.stiff.map((x) => [x.index, `${x.problem}${x.why ? `：${x.why}` : ""}`]));
    return p.shots.map((s, i) => (stiff.has(i + 1) ? { ...s, stiff: stiff.get(i + 1) } : s));
  } catch (e) {
    if (o.signal?.aborted) throw e;
    const error = e instanceof Error ? e.message.slice(0, 500) : String(e);
    o.onPolish?.({ changes: [], stiff: [], ms: Date.now() - t0, error });
    await motionLog(o.usage, { step: "念一遍", ok: false, ms: Date.now() - t0, error });
    console.error(`念一遍没做成，留了原句（${Math.round((Date.now() - t0) / 1000)} 秒）：${error}`);
    return shots;
  }
}


const LooseStyleOption = z.object({
  name: z.string().describe("风格名，四到八个字"),
  look: z.string().describe("一句话：这种风格画面上是什么样（材质、光、形式），为什么配这个创意"),
  style: z.any(),
});

export interface StyleOption { name: string; look: string; style: StyleSpec }

/**
 * 同一个创意并排出几种风格（第三轮补充：剪映节点画布一键跑 15 种风格再挑，是直接竞品）。世界、主角、情绪不变，只换表现形式、配色、
 * 字体和质感。第一种是方向本来的风格，另外 n-1 种由 AI 出，一次调用。
 */
export async function proposeStyles(topic: string, d: VibeDirection, n = 3, o: { usage?: { projectDir: string; label: string }; signal?: AbortSignal } = {}): Promise<StyleOption[]> {
  const prompt = `题目：${topic}
创意方向「${d.name}」：${d.oneLine}
主角：${d.protagonist}
${d.emotion ? `情绪：${d.emotion}\n` : ""}现在的风格：${JSON.stringify(d.style)}

同一个创意，再给 ${n - 1} 种完全不同的视觉风格：世界、主角、情绪都不变，只换表现形式、配色、字体和质感（比如黏土微缩、纸艺剪影、玻璃与冷光、复古印刷、线框加辉光、胶片实拍感……从这个题目出发挑，不要照搬这些例子）。每种风格要让人一眼看出和现在的不一样，情绪也会跟着变。
- style：{ name, world, colors{bg,surface,ink,ink2,main,accent}（#RRGGBB，一个主色加中性色，正文和底色对比度至少 7）, fonts{display,body,mono}（只能从这些本机字体挑：${LOCAL_FONTS.join("、")}）, sizes{hero,title,body,label,caption}（px，短边 1080）, easing{enter,move,exit}（cubic-bezier）, durations{enter,move,exit}（秒）, motifs[], banned[], texture }。
- 所有风格都禁用：${BANNED_EVERYWHERE.join("；")}。

只回答 JSON：{ "styles": [...] }。`;
  const a = await runStructured(prompt, z.object({ styles: z.array(LooseStyleOption).max(n) }), { signal: o.signal, usage: o.usage });
  const own: StyleOption = { name: d.style.name || d.name, look: d.style.world || d.oneLine, style: d.style };
  return [own, ...a.styles.slice(0, n - 1).map((x, i) => ({ name: x.name, look: x.look, style: safeStyle(x.style, i + 1) }))];
}

const HookAnswer = z.object({
  guess: z.string().describe("一句话：这条视频要讲什么"),
  stay: z.number().describe("会不会继续看，0–10"),
  why: z.string().describe("为什么（具体到画面上的哪个东西、哪句字）"),
});
const HookJudge = z.object({
  match: z.boolean().describe("观众是否抓住了这条片要回答的问题"),
  problem: z.string().describe("没抓住或不想看时：前 3 秒哪里看不懂、哪里让人不想看（一句话，具体到画面上的哪个东西、哪句字）；只说问题，不提议换案例、换题材或改这条片讲的内容；没问题就空字符串"),
});

export interface HookResult { guess: string; stay: number; why: string; ok: boolean; problem: string }

/**
 * 开头 3 秒算过的线：猜对了在讲什么、想看 5 分以上。
 * 参考片在同一个检查里只拿 2–8 分；以前 6 分才算过，安装版第 1 镜猜对了、5 分，被打回去整整重写了一遍。
 */
export const HOOK_PASS = 5;
export const hookPasses = (match: boolean, stay: number): boolean => match && stay >= HOOK_PASS;

/**
 * 开头 3 秒的检查（前三秒的钩子要留住人，开头要讲清讲什么）。两步：一个没看过题目的 AI 当刷信息流的观众，
 * 只看前 3 秒的截图和字幕，说这条片讲什么、会不会继续看；再由另一个调用对照题目判断。用户对开头另有要求时按用户的判断。
 */
export async function hookTest(o: { topic: string; sheet: Buffer; captions: string; userBrief?: string; usage?: { projectDir: string; label: string }; signal?: AbortSignal }): Promise<HookResult> {
  const seen = await runStructured(`你在刷短视频信息流，刷到一条视频。图里是它的前 3 秒，从左到右按时间排（0、0.75、1.5、2.25、3 秒）。这 3 秒里的字幕：${o.captions || "（没有字幕）"}

只凭这 3 秒回答：这条视频要讲什么（一句话）？你会继续看下去吗（0–10）？为什么？说实话，不想看就给低分。只回答 JSON。`, HookAnswer, { images: [o.sheet], signal: o.signal, usage: o.usage });
  const judge = await runStructured(`一条短视频的题目是「${o.topic}」。一个只看了前 3 秒的观众以为它讲的是「${seen.guess}」，继续看的意愿 ${seen.stay}/10，理由：${seen.why}
${o.userBrief?.trim() ? `用户对这条片另有要求（优先）：${o.userBrief.trim()}\n按用户的要求判断开头合不合格。\n` : ""}判断：观众有没有抓住这条片要回答的问题（match）。没抓住、或意愿低于 ${HOOK_PASS} 时，写一句前 3 秒哪里看不懂、哪里让人不想看（具体到画面上的哪个东西、哪句字）。
只说问题，不提议换案例、换题材、换开头讲的事，也不改这条片讲什么、用什么例子：这些由分镜定。改的只能是呈现：问题点得更早更直白、字更大更清楚、画面主体更清楚、动作更早开始。只回答 JSON。`, HookJudge, { signal: o.signal, usage: o.usage });
  const stay = Math.max(0, Math.min(10, Number(seen.stay) || 0));
  const ok = hookPasses(judge.match, stay);
  return { guess: seen.guess, stay, why: seen.why, ok, problem: ok ? "" : judge.problem || `前 3 秒观众以为在讲「${seen.guess}」，继续看的意愿 ${stay}/10：开头要直接点出「${o.topic}」` };
}

const ScanAnswer = z.object({
  spans: z.array(z.object({ from: z.number(), to: z.number(), why: z.string().describe("为什么想划走：哪一段在讲同一件事、没有新东西、太慢") })).max(8),
  stay: z.number().describe("看完整条的意愿 0–10"),
  best: z.string().describe("最抓人的一段（几秒到几秒，是什么）"),
});
export type ViewerScan = z.infer<typeof ScanAnswer>;

/**
 * 整条片的信息增量（每一秒都要给新东西）：一个没看过创作过程的 AI 当观众，按秒看整条片（每秒一张截图）和字幕，
 * 指出哪几段没有新东西、想划走。只出结果给人看，也给下一轮改分镜用。
 */
export async function viewerScan(o: { sheets: Buffer[]; perRow: number; seconds: number; captions: string; usage?: { projectDir: string; label: string }; signal?: AbortSignal }): Promise<ViewerScan> {
  return runStructured(`你在刷短视频，刷到一条 ${Math.round(o.seconds)} 秒的视频。图里是它每秒一张截图，从左到右、从上到下按时间排，每行 ${o.perRow} 张（第 r 行第 c 张就是第 ${o.perRow}×(r−1)+(c−1) 秒）${o.sheets.length > 1 ? "，接着下一张图" : ""}。字幕按时间：
${o.captions}

像一个普通观众那样看：哪几段你会觉得没有新东西、还在讲同一件事、太慢，想划走？写出秒数和原因（最多 8 段，只写真的会划走的）。再给整条的继续看意愿（0–10）和最抓人的一段。只回答 JSON。`, ScanAnswer, { images: o.sheets, signal: o.signal, usage: o.usage });
}
