import { readFile } from "node:fs/promises";
import { z } from "zod";
import { MOTION_LIBS } from "../../core/motion/libs.ts";
import { BANNED_EVERYWHERE, darkenForWhite, MOTION_RULES, StyleSpec, styleBrief, type StyleSpec as Style } from "../../core/motion/style.ts";
import { MAX_STALE, READ_CPS } from "../../core/motion/inspect.ts";
import { SFX } from "../../core/motion/sfx.ts";
import type { ReasoningEffort } from "../../core/agent-effort.ts";
import { runStructured } from "../structured.ts";

const SFX_NAMES = SFX.map((x) => `${x.id}（${x.use}）`).join("、");

/**
 * 代码讲解片里 AI 的四个角色（第二轮方向：不套模板）：
 * 1. 出创意方向：两三个只适合这个题目的方向，每个带一套写成数字的风格。
 * 2. 写分镜：按选中的方向写每一镜的旁白、画面、关键词提示和「观众这时必须读懂什么」。
 * 3. 写页面：知道全部创作过程，按配音的时间把每一镜自由写成网页动画；拿到问题后改。
 * 4. 严格复查：没看过创作过程，只看旁白、必须读懂的东西和截图，先说出这一镜在讲什么，再提最多 3 个问题。
 *
 * 创意方向和复查的做法参考了 HyperFrames（Apache-2.0，HeyGen）的 references/story.md、review.md，改成我们的流程。
 */

/** 本机有的中文字体（风格只能从这里挑，后面要接 PingFang SC 兜底） */
export const LOCAL_FONTS = ["PingFang SC", "Songti SC", "STSong", "Kaiti SC", "STKaiti", "STFangsong", "Lantinghei SC", "Hiragino Sans GB", "Yuanti SC", "Libian SC", "Weibei SC", "Xingkai SC", "Baoli SC", "Hannotate SC", "HanziPen SC", "Wawati SC", "LingWai SC", "Yuppy SC"];

export interface OneThing { core: string; takeaway: string; example: string }

// 给 AI 的回答格式只写结构（字段、类型、说明），长度和取值范围在拿到之后再校正：本机 Codex / Claude 的结构化输出
// 对 maxLength、pattern、数字范围的支持不一，写进去反而容易整次失败
const LooseStyle = z.object({
  name: z.string(), world: z.string().describe("一句话：这套画面来自哪个世界"),
  colors: z.object({ bg: z.string(), surface: z.string(), ink: z.string(), ink2: z.string(), main: z.string().describe("唯一的主色"), accent: z.string().describe("小面积点缀色；不用就给空字符串") }).describe("颜色都写 #RRGGBB"),
  fonts: z.object({ display: z.string(), body: z.string(), mono: z.string() }).describe("CSS font-family"),
  sizes: z.object({ hero: z.number(), title: z.number(), body: z.number(), label: z.number(), caption: z.number() }).describe("px，按短边 1080 算：大字 60–160，标题 48–120，正文 40–80，标签 36–64，字幕 40–72"),
  easing: z.object({ enter: z.string(), move: z.string(), exit: z.string() }).describe("cubic-bezier(x1, y1, x2, y2)"),
  durations: z.object({ enter: z.number(), move: z.number(), exit: z.number() }).describe("秒"),
  motifs: z.array(z.string()).max(5),
  banned: z.array(z.string()).max(10),
  texture: z.string().describe("底纹，没有就给空字符串"),
});

const LooseDirection = z.object({
  name: z.string(),
  oneLine: z.string().describe("一句话：用什么世界、什么比喻、什么形式来讲（换个题目就不成立）"),
  firstTwoSeconds: z.string().describe("前 2 秒画面上精确是什么"),
  beats: z.string().describe("一行节拍：开头钩子 → … → 结尾一句话"),
  aspect: z.enum(["9:16", "16:9"]),
  style: LooseStyle,
  why: z.string(),
});

export interface Direction extends Omit<z.infer<typeof LooseDirection>, "style"> { style: Style }

const DirectionsAnswer = z.object({
  oneThing: z.object({ core: z.string(), takeaway: z.string(), example: z.string() }),
  directions: z.array(LooseDirection).max(3),
});

const HEX = /^#[0-9a-fA-F]{6}$/;
const BEZIER = /^cubic-bezier\(\s*-?[\d.]+\s*,\s*-?[\d.]+\s*,\s*-?[\d.]+\s*,\s*-?[\d.]+\s*\)$/;
const clamp = (v: number, lo: number, hi: number, d: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const font = (f: string) => (/PingFang SC/.test(f) ? f : `${f || '"PingFang SC"'}, "PingFang SC", sans-serif`);

/** AI 给的风格校正成合格的数字（颜色不合法的用中性的兜底，字号、时长夹到范围里） */
export function toStyle(x: z.infer<typeof LooseStyle>): Style {
  const c = x.colors;
  const col = (v: string, d: string) => (HEX.test(v?.trim() ?? "") ? v.trim().toUpperCase() : d);
  const ease = (v: string, d: string) => (BEZIER.test(v?.trim() ?? "") ? v.trim() : d);
  const style = {
    name: (x.name || "未命名").slice(0, 16), world: (x.world || "").slice(0, 60),
    // 主色上放白字：太浅的主色压暗到白字读得清
    colors: { bg: col(c.bg, "#101114"), surface: col(c.surface, "#1A1C21"), ink: col(c.ink, "#F2F2F2"), ink2: col(c.ink2, "#A8ABB2"), main: darkenForWhite(col(c.main, "#3B82C4")), ...(HEX.test(c.accent?.trim() ?? "") ? { accent: c.accent.trim().toUpperCase() } : {}) },
    fonts: { display: font(x.fonts.display).slice(0, 120), body: font(x.fonts.body).slice(0, 120), ...(x.fonts.mono ? { mono: `${x.fonts.mono}, "SF Mono", Menlo, monospace`.slice(0, 120) } : {}) },
    sizes: { hero: clamp(x.sizes.hero, 60, 160, 112), title: clamp(x.sizes.title, 48, 120, 84), body: clamp(x.sizes.body, 40, 80, 56), label: clamp(x.sizes.label, 36, 64, 44), caption: clamp(x.sizes.caption, 40, 72, 52) },
    easing: { enter: ease(x.easing.enter, "cubic-bezier(0.16, 1, 0.3, 1)"), move: ease(x.easing.move, "cubic-bezier(0.65, 0, 0.35, 1)"), exit: ease(x.easing.exit, "cubic-bezier(0.7, 0, 0.84, 0)") },
    durations: { enter: clamp(x.durations.enter, 0.1, 2, 0.6), move: clamp(x.durations.move, 0.1, 4, 1), exit: clamp(x.durations.exit, 0.1, 2, 0.35) },
    motifs: (x.motifs.length ? x.motifs : ["（未写）"]).slice(0, 5).map((m) => m.slice(0, 40)),
    banned: [...x.banned, "所有东西都同时淡入", "一直呼吸的循环", "装饰粒子"].slice(0, 10).map((m) => m.slice(0, 40)),
    ...(x.texture ? { texture: x.texture.slice(0, 60) } : {}),
  };
  return StyleSpec.parse(style);
}

const FACT_RULE = "人名、年份、数字、实验只用确定无疑的；拿不准就不写具体数字，不编。";

/** 出两三个创意方向（推荐的放第一个） */
export async function proposeDirections(topic: string, o: { audience?: string; usage?: { projectDir: string; label: string }; signal?: AbortSignal } = {}): Promise<{ oneThing: OneThing; directions: Direction[] }> {
  const prompt = `题目：${topic}
观众：${o.audience ?? "刷手机信息流的普通人，静音自动播放，第一眼决定看不看"}

你在为一条抖音 / 小红书「vibe 知识大赏」式的代码动画讲解片想创意。

先写「一件事」：core 一句话讲清核心概念；takeaway 看完记住的那句话（用观众自己的话）；example 一个具体的例子，从头贯穿到尾。

再写 3 个创意方向，必须是三部不同的片子，不是同一部片的三个标题：
- 每个方向有自己的世界、比喻和形式（如：老式示波器屏幕、木匠的工作台、地铁线路图、实验记录本、法庭辩论……）。oneLine 写清这三样；这句话换个题目就不成立才算合格。
- 先在心里草拟 5 个以上，删掉题材撑不住的，留差异最大的 3 个，其中 1 个是你第一反应不会选的大胆版。推荐的放第一个，why 写一句理由。
- 开头是一个具体的东西（一个物件、一个场面、一个数字），不是定义；中段是一串推进（有年份的人和事更好）；结尾一句话收住。
- aspect：内容适合竖屏就 9:16，需要横向铺开（时间线、宽画面）就 16:9。
- style 写成数字：颜色只用一个主色加中性色，最多一个小面积点缀色，正文和底色对比度至少 7；字体只能从这些本机字体里挑：${LOCAL_FONTS.join("、")}，CSS 写法后面接 "PingFang SC", sans-serif 兜底；字号按短边 1080 算；缓动写成 cubic-bezier(...)；motifs 是这个世界里反复出现的图形母题；banned 写这套风格里特别要避开的套路。三个方向的风格要明显不同（底色明暗、字体、母题都不同）。
- 所有方向都禁用：${BANNED_EVERYWHERE.join("；")}。
- ${FACT_RULE}

只回答 JSON。`;
  const a = await runStructured(prompt, DirectionsAnswer, { signal: o.signal, usage: o.usage });
  if (a.directions.length < 2) throw new Error("AI 只给了一个创意方向");
  return { oneThing: a.oneThing, directions: a.directions.map((d) => ({ ...d, style: toStyle(d.style) })) };
}

export const ScriptShot = z.object({
  narration: z.string().describe("这一镜的旁白（口语，18–45 个字，读出来 4–10 秒）"),
  picture: z.string().describe("画面上有什么、发生了什么，具体"),
  cues: z.array(z.object({ phrase: z.string().describe("旁白里的原词（2–6 个字）"), action: z.string().describe("说到这个词时画面上发生什么") })).max(5),
  mustRead: z.array(z.object({
    text: z.string().describe("观众这时必须读懂的东西：屏幕上的原字（10 个字以内），或者画面要讲清的一件事"),
    phrase: z.string().describe("旁白里的原词：从说到它开始必须看得到"),
    visual: z.boolean().describe("true = 靠画面讲清，不要求屏幕上有这些字"),
  })).max(3),
});
export type ScriptShot = z.infer<typeof ScriptShot>;

/** 按选中的方向写分镜 */
export async function writeScript(topic: string, one: OneThing, d: Direction, o: { seconds?: number; usage?: { projectDir: string; label: string }; signal?: AbortSignal } = {}): Promise<ScriptShot[]> {
  const seconds = o.seconds ?? 45;
  const prompt = `题目：${topic}
一件事：${one.core}；看完记住：${one.takeaway}；贯穿的例子：${one.example}
创意方向「${d.name}」：${d.oneLine}
前 2 秒：${d.firstTwoSeconds}
节拍：${d.beats}
画幅 ${d.aspect}

写这条片子的分镜，总长大约 ${seconds} 秒（中文旁白每秒约 4.5 个字），分 ${Math.max(4, Math.round(seconds / 8))} 镜左右，每镜旁白 18–45 个字。
- 第一镜的旁白和画面就是钩子：一个具体的东西，不是定义。最后一镜一句话收住。
- cues：旁白里的关键词（原词，必须一字不差地出现在这一镜旁白里）和说到它时画面上发生什么。画面钉在这些词上，说到哪画到哪。
- mustRead：观众这时必须读懂的东西，最多 3 条。text 如果是屏幕上的字，要短（10 个字以内），visual=false；如果靠图形和动作讲清，visual=true。phrase 是旁白里的原词。
- 各镜之间用方向里的世界和母题串起来，同一个比喻贯穿到底。
- ${FACT_RULE}

只回答 JSON：{ "shots": [...] }。`;
  const a = await runStructured(prompt, z.object({ shots: z.array(ScriptShot).max(10) }), { signal: o.signal, usage: o.usage });
  if (a.shots.length < 2) throw new Error("AI 写的分镜少于两镜");
  // 关键词必须是旁白里的原词：不是的去掉（钉不上时间）
  return a.shots.map((s) => ({ ...s, cues: s.cues.filter((c) => s.narration.includes(c.phrase)), mustRead: s.mustRead.map((m) => (s.narration.includes(m.phrase) ? m : { ...m, phrase: "" })) }));
}

/** 写一镜页面时需要知道的一切（写页面的 AI 知道全部创作过程） */
export interface WriteBrief {
  topic: string;
  oneThing?: OneThing;
  direction?: Pick<Direction, "name" | "oneLine" | "beats">;
  style: StyleSpec;
  index: number;
  total: number;
  size: { width: number; height: number };
  seconds: number;
  narration: string;
  picture: string;
  /** 关键词 → 秒（页面时间） */
  cues: Array<{ phrase: string; at: number; action: string }>;
  mustRead: Array<{ text: string; from: number; to: number; visual?: boolean }>;
  /** 安全区和字幕带（画布 px） */
  safe: { top: number; bottom: number; left: number; right: number };
  caption: { top: number; bottom: number };
  before?: string;
  after?: string;
  opening?: boolean;
  /** 能用的图片：aicut://motion/assets/<名字> */
  images?: string[];
  /** 每一镜都要一样的东西（分镜台的锚点：一套配色、一个反复出现的图形角色、产品……） */
  anchors?: Array<{ name: string; kind: string; look: string; state?: string }>;
  /** 音乐的拍子（第三轮：音乐当时钟）：每个节拍一个新构图，变化落在这些秒数上 */
  beats?: Array<{ at: number; action: string; line?: string }>;
  /** 一小节多少秒、多少 bpm */
  music?: { bpm: number; bar: number };
  /** 贯穿全片的主角（一个光点、一个小物件、一个指针……），每一镜都在，转场跟着它走 */
  protagonist?: string;
  /** 画面上要出现的字（没有配音时，靠这些字把事讲清） */
  lines?: string[];
  /** 结尾允许画面停住的秒数（落点留给观众感受；信息增量检查不算这一段） */
  hold?: number;
}

const WriteAnswer = z.object({
  html: z.string(),
  note: z.string().describe("一句话：这一镜画面上是什么"),
  sfx: z.array(z.object({ at: z.number().describe("这一镜里的秒数"), sound: z.string().describe("音效名"), event: z.string().describe("画面上发生了什么") })).describe("页面里写了 window.soundEvents 就给空数组；没写时才在这里列音效（这一镜里的秒数、音效名、画面上发生了什么）"),
});

/** 第三轮：画面要转换，不要叠加（看参考片后定的） */
export const SCENE_RULES = [
  `字停着让人读，画面照样动（读不完不行，太慢也不行）：字幕一直跟着旁白走，已经占满了观众每秒 4–5 个字的读速。画面上的字只放字幕这时正在说的关键词或数字（6 个字以内），或者干脆不放字；不要在画面上另放一句话、一排标注或脚注，一个画面最多一个短标签。字一出现就停在原处，停到读完（字数 ÷ ${READ_CPS} 秒）再走，画面换的时候字不跟着跳。画面不等字：大约每 1 秒要有一个明显的变化——主体做下一个动作、镜头推近或移到下一个地方、东西变形或换位、数字跳、新东西进来；同一个构图不要停超过 ${MAX_STALE} 秒。不靠加字给新鲜感。`,
  "一个节拍一个新构图：每到下面列出的拍点就换一个画面——镜头在同一个连贯的世界里推近、平移、钻进一个物件再出来、一个形状变成下一个形状；不要在同一张图上一直加标注、加箭头。",
  "转场 0.3–0.6 秒，结束在拍点上；转场时画面整体在动（镜头运动），不是一个个元素淡入。",
  "每一帧只讲一件事，字少：同一时间最多一行主字（10 个字以内）加一行小字；字是画面构图的一部分（大、有排版），不是贴在示意图上的标签。",
  "要有质感：光（主光、轮廓光、辉光）、柔和的影子、前后景深（远处的东西虚一点、暗一点）、有体积感的小物件（像黏土、纸片、金属、玻璃），不要课本那种平面线图。three.js 适合做这些：MeshStandardMaterial / MeshPhysicalMaterial，柔和的面光，开阴影；three.js 的画布不铺满整页时用透明底（new THREE.WebGLRenderer({ alpha: true })，不设 scene.background），让页面底色透出来，否则画布边上会露出一条色差带。暗角和颗粒系统会自动加，不用自己做。",
  `音效跟着动作响：在页面里写 window.soundEvents = [{ at: 秒, sound: 音效名, event: "发生了什么" }, …]（也可以写成 (秒数) => [...]），每个 at 用 render 里同一套常量和公式算出来——摆过最低点 = 开始 + k × 半个周期，物件落地 = 它的进度到 1 的那一刻，Matter.js 模拟用 sim.hits(秒数, 最小速度) 拿碰撞时刻；系统就在那一帧放这个音效。有节奏的动作（落下、弹起、摆动、一下下收紧、计数跳一下）每一下都列出来，最好卡在拍点或半拍上。镜头移动和字出现的音效系统会自动补，不用列。音效名只能用：${SFX.map((x) => x.id).join("、")}。`,
];

function writeRules(b: WriteBrief): string {
  return [
    `画布 ${b.size.width}×${b.size.height}，不透明。主要内容放在 x ${b.safe.left}–${b.safe.right}、y ${b.safe.top}–${b.safe.bottom} 之间，偏上；${b.caption.top}–${b.caption.bottom} 这条是字幕带，系统会自动加字幕，你不写字幕，也不在这条里放字。`,
    "页面已有 CSS 变量：--bg --surface --ink --ink2 --main --on-main --accent --font-display --font-body --font-mono --size-hero --size-title --size-body --size-label --size-caption --ease-enter --ease-move --ease-exit --dur-enter --dur-move --dur-exit。颜色、字体、字号、缓动只用这些。",
    "动画全部写在 window.render = (t) => {…} 里，t 是这一镜里的秒数；每个值都由 t 算出来，不累加、不依赖上一帧。工具：motion.progress(t, 开始秒, 时长秒, \"cubic-bezier(…)\") 得到 0–1 的进度（缓动可以直接写风格里的 cubic-bezier）；motion.rng(种子) 是固定种子的随机数。不用 CSS 动画、不用 setInterval。",
    `可用的库（直接写，会自动加载）：${MOTION_LIBS.map((l) => `${l.name}：${l.seek}`).join("；")}；three.js 用 import * as THREE from "three"。多数镜头用 SVG / Canvas / DOM + 按 t 计算就够了。`,
    "不联网、不读外部图片和字体；只用本机字体。不用 translateZ / translate3d / will-change（合成层会让同一帧随渲染历史变）。",
    `动效：${MOTION_RULES.join("；")}。`,
    `禁用：${[...b.style.banned, ...BANNED_EVERYWHERE].join("；")}。`,
    "观众必须读懂的字，从说到它开始一直停到读完（正在念的字每秒 9 个、没人念的字每秒 4.5 个），读的时候不动；竖屏一行不超过 8–10 个字，字多就删字，不缩字号。",
    ...SCENE_RULES,
    b.protagonist ? `贯穿全片的主角：${b.protagonist}。这一镜里它必须出现，镜头跟着它走，转场从它出发或落到它身上。` : "",
    b.opening ? "这是第一镜：第 0 帧就是信息流里的封面，必须完整（钩子的那个具体东西和一句话已经在画面上），不能是黑的、空的或在淡入。" : "第 0 帧不要是空的：上一镜的母题或这一镜的主体已经在画面上。",
  ].filter(Boolean).join("\n");
}

function briefText(b: WriteBrief): string {
  return `题目：${b.topic}
${b.oneThing ? `一件事：${b.oneThing.core}；看完记住：${b.oneThing.takeaway}；贯穿的例子：${b.oneThing.example}\n` : ""}${b.direction ? `创意方向「${b.direction.name}」：${b.direction.oneLine}\n节拍：${b.direction.beats}\n` : ""}${styleBrief(b.style)}

第 ${b.index} / ${b.total} 镜，${b.seconds.toFixed(2)} 秒
旁白：${b.narration}
画面：${b.picture}
时间线（配音就是时钟，说到哪画到哪）：
${b.cues.map((c) => `- ${c.at.toFixed(2)} 秒说到「${c.phrase}」：${c.action}`).join("\n") || "（无）"}
观众必须读懂：
${b.mustRead.map((m) => `- ${m.from.toFixed(2)}–${m.to.toFixed(2)} 秒：${m.visual ? "画面要讲清" : "屏幕上要有这段字"}「${m.text}」`).join("\n")}
${b.beats?.length ? `拍点（音乐 ${b.music?.bpm ?? ""} bpm，一小节 ${b.music?.bar.toFixed(2) ?? ""} 秒；每个拍点换一个构图，字在拍点上出现）：\n${b.beats.map((x) => `- ${x.at.toFixed(2)} 秒：${x.action}${x.line ? `；画面上的字「${x.line}」` : ""}`).join("\n")}\n` : ""}${b.lines?.length ? `画面上的字（按顺序，没有配音时靠它们讲清）：${b.lines.map((l) => `「${l}」`).join("")}\n` : ""}${b.anchors?.length ? `每一镜都要一样的东西（照着画，不要改样子）：\n${b.anchors.map((a) => `- ${a.kind}「${a.name}」${a.state ? `（${a.state}）` : ""}：${a.look}`).join("\n")}\n` : ""}${b.before ? `上一镜：${b.before}\n` : ""}${b.after ? `下一镜：${b.after}\n` : ""}${b.images?.length ? `能用的真实图片：${b.images.map((x) => `aicut://motion/assets/${x}`).join("、")}\n` : ""}`;
}

/** 写一镜页面；有 problems 时是改上一版 */
export async function writePage(b: WriteBrief, o: { previous?: string; problems?: string[]; usage?: { projectDir: string; label: string }; signal?: AbortSignal; /** 思考强度；不给就和以前一样 */ effort?: ReasoningEffort } = {}): Promise<{ html: string; note: string; sfx?: Array<{ at: number; sound: string; event: string }> }> {
  const fixing = o.previous && o.problems?.length;
  const prompt = `你是做知识讲解动画的动效设计师兼前端工程师。这一镜要用代码画出来：一个完整的 HTML 页面，逐帧渲染成视频。用这个题目自己的世界和比喻，用最好的审美，不套模板。

${briefText(b)}
规矩：
${writeRules(b)}
${fixing ? `\n上一版的页面：\n${o.previous!.slice(0, 40000)}\n\n复查发现这些问题，按顺序改（字 → 时间 → 细节），只改需要改的，别的保留：\n${o.problems!.map((p, i) => `${i + 1}. ${p}`).join("\n")}\n` : ""}
只回答 JSON：html（完整页面，含 <style> 和 <script>，设置 window.render）、note（一句话说这一镜画面上是什么）、sfx（页面里写了 window.soundEvents 就给空数组；音效名的用途：${SFX_NAMES}）。`;
  const a = await runStructured(prompt, WriteAnswer, { signal: o.signal, usage: o.usage, effort: o.effort });
  if (!/window\.render\s*=|function\s+render\s*\(/.test(a.html)) throw new Error("AI 写的页面里没有 window.render");
  return a;
}

export const ReviewType = z.enum(["unclear", "mismatch", "legibility", "layout", "timing", "cover", "motion", "fact"]);
export type ReviewType = z.infer<typeof ReviewType>;

const StrictAnswer = z.object({
  sees: z.string().describe("先说：按你看到的画面，这一镜在讲什么（一句话）"),
  issues: z.array(z.object({
    frame: z.string().describe("小样上的编号，如 #42"),
    where: z.string(),
    what: z.string(),
    fix: z.string(),
    keep: z.string().describe("改的时候要保留什么"),
    type: ReviewType.describe("unclear 看不懂；mismatch 和旁白对不上；legibility 读不清；layout 挤、挡、出框；timing 节奏不对；cover 封面不行；motion 动效套路；fact 事实存疑"),
    severity: z.enum(["P0", "P1"]),
  })).max(3),
  blank: z.boolean().describe("除了字以外，画面上是不是几乎什么都没画（没有图形、物体、场景，只有一两行字和底色）"),
});
/** blank：复查看出除了字几乎什么都没画；换掉复查的（测试）可以不给 */
export type StrictReview = Omit<z.infer<typeof StrictAnswer>, "blank"> & { blank?: boolean };

/**
 * 严格复查：一个没看过创作过程的 AI。只给旁白、必须读懂的东西、小样和手机宽度截图；不给创意方向、风格说明和代码。
 * 每轮最多 3 个问题，只要 P0 / P1。
 */
export async function strictReview(input: { index: number; total: number; narration: string; mustRead: Array<{ text: string; from: number; to: number; visual?: boolean }>; marks: Array<{ index: number; at: number; label: string }>; sheet: string; phone?: string; measured: string[]; opening?: boolean; usage?: { projectDir: string; label: string }; signal?: AbortSignal; /** 思考强度；不给就和以前一样 */ effort?: ReasoningEffort }): Promise<StrictReview> {
  const prompt = `你没看过这条片子的创作过程。下面是其中一镜（第 ${input.index} / ${input.total} 镜）的小样：每格是一个时刻的截图，格子下写着「#帧号 秒数」和这一刻是什么${input.phone ? "；第二张图是同几个时刻缩到手机宽度（360px）的样子" : ""}。

这一镜的旁白：${input.narration}
观众这时必须读懂：
${input.mustRead.map((m) => `- ${m.from.toFixed(2)}–${m.to.toFixed(2)} 秒：${m.visual ? "画面要讲清" : "屏幕上要有"}「${m.text}」`).join("\n")}
小样里的时刻：
${input.marks.map((m) => `- #${m.index}（${m.at.toFixed(2)} 秒）${m.label}`).join("\n")}
脚本已经量出来的问题（不用重复）：
${input.measured.length ? input.measured.map((x) => `- ${x}`).join("\n") : "（没有）"}

第一步：先用一句话说出你看到这一镜在讲什么（按画面，不按旁白猜）。
第二步：像一个挑剔的陌生观众那样挑错，最多 3 条最要紧的，只要 P0（看不懂、读不了、和旁白对不上、事实存疑${input.opening ? "、第一帧当不了封面、前 3 秒看不出这条片要讲什么" : ""}）和 P1（明显别扭、挤、套路化的动效、同一个构图停太久只在往上加标注、画面停着等字、几格截图都在讲同一件事没有新东西、字太多或字还没读完就没了、画面上放了和字幕不同的另一句话、平面线图没有质感）。需要解释才看得懂的东西算 P0。每条写：哪一帧（编号）、在画面哪里、问题、具体改法、改的时候保留什么、类别。不评价审美偏好，不打分。没有问题就 issues 为空。

只回答 JSON。`;
  const images = [await readFile(input.sheet), ...(input.phone ? [await readFile(input.phone)] : [])];
  return runStructured(prompt, StrictAnswer, { signal: input.signal, images, usage: input.usage, effort: input.effort });
}
