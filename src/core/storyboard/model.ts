import { z } from "zod";
import { REASONING_EFFORTS } from "../agent-effort.ts";
import { anchorSheet } from "../generate/storyboard.ts";
import { MusicSpec } from "../motion/music.ts";
import { StyleSpec } from "../motion/style.ts";
import { INTERRUPTED_TEXT } from "../tasks.ts";
import type { AnchorRef, CastRef, PlaceRef, ShotMethod, ShotReview, ShotSpec } from "./contract.ts";
import { LONG_FILMS, LONG_SECONDS, MAX_PARTS, Part, missingParts } from "./parts.ts";

/**
 * 分镜的数据：一部片子从想法到成片。前后端共用，只放纯函数。时间用秒。
 *
 * 设计稿定下的原则：
 * - 快速模式是默认：AI 一次写好要点、脚本、分镜，用户看分镜、确认后直接出成品；只花 token 的部分不再逐步确认，
 *   花钱的照样停在确认卡上。逐步确认（detailed）是需要时才开的。
 * - 分镜的每个部分（要点、某一段、某一镜、某个锚点）都能用一句话让 AI 改。
 * - 要前后保持一样的东西是通用的「锚点」，种类由内容决定（人物、地点、产品、物件、吉祥物、配色、画风……）。
 * - 时长可选：不给就由内容决定。
 * - 每一镜都可以是用户自己的片段（可以保留原声）。
 * 改了一镜，只有这一镜受影响的部分标「要重做」，旧结果先留着、不自动花钱。
 */

/**
 * 三步（里程碑）：方向 → 分镜 → 成片。不逐步确认，现在在哪一步由数据推出来（stageOf）：
 * 还没有分镜是「方向」，有分镜是「分镜」，开始生成或已经合成是「成片」。
 */
export const STAGES = ["direction", "board", "film"] as const;
export type Stage = (typeof STAGES)[number];
export const STAGE_NAME: Readonly<Record<Stage, string>> = { direction: "方向", board: "分镜", film: "成片" };

/** 用户的声音选择：只有音乐 + 旁白字幕（默认：讲解片背景音乐比人声重要），或音乐 + 本机免费配音 */
export const Sound = z.enum(["music", "voice"]);
export type Sound = z.infer<typeof Sound>;
export const SOUND_NAME: Readonly<Record<Sound, string>> = { music: "只有音乐", voice: "音乐 + 配音" };

/** 一个创意方向（代码动画会话的 proposeVibeDirections 给的，原样存下：风格和音乐都是数字） */
export const Direction = z.object({
  name: z.string().max(60),
  oneLine: z.string().max(400),
  protagonist: z.string().max(200).default(""),
  emotion: z.string().max(400).optional(),
  firstTwoSeconds: z.string().max(400).default(""),
  beats: z.string().max(600).default(""),
  aspect: z.string().max(8).default("9:16"),
  why: z.string().max(400).default(""),
  mood: z.string().max(200).default(""),
  style: StyleSpec,
  music: MusicSpec,
}).passthrough();
export type Direction = z.infer<typeof Direction>;

/** 方向里每段字最多多长（和 Direction 一样） */
const DIRECTION_TEXT: Readonly<Record<string, number>> = { name: 60, oneLine: 400, protagonist: 200, emotion: 400, firstTwoSeconds: 400, beats: 600, aspect: 8, why: 400, mood: 200, look: 60 };

/** AI 给的一个方向：太长的字截短再存（11-11 真档：Codex 把节拍写到 600 字以上，三个方向整次作废） */
export function directionFrom(raw: Record<string, unknown>): Direction {
  return Direction.parse(Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, typeof v === "string" && DIRECTION_TEXT[k] ? v.slice(0, DIRECTION_TEXT[k]) : v])));
}

export const OneThing = z.object({ core: z.string().max(400), takeaway: z.string().max(400), example: z.string().max(400) });
export type OneThing = z.infer<typeof OneThing>;

/** 对话里的一句：me 是用户说的；ai 是结论（一两句），did 是这一步 AI 处理了的事 */
export const ChatLine = z.object({
  at: z.string(),
  who: z.enum(["me", "ai"]),
  text: z.string().max(800),
  did: z.array(z.string().max(300)).max(12).default([]),
});
export type ChatLine = z.infer<typeof ChatLine>;

/** 一个方向写好的一镜（代码动画会话的 VibeShot 原样）：挑方向时三个方向的分镜先写好，选了马上就有分镜 */
export const VibeShotData = z.object({
  role: z.string().max(40).default(""),
  lines: z.array(z.string().max(60)).max(3).default([]),
  narration: z.string().max(400).default(""),
  picture: z.string().max(1000).default(""),
  beats: z.array(z.object({ action: z.string().max(400), line: z.string().max(60).default(""), new: z.string().max(300).default("") })).max(7).default([]),
  energy: z.number().min(0).max(1).default(0.5),
});

/**
 * 一个方向的开头：这个方向第 1 镜的示意图（一张静图，只花 token），挑方向时放在卡片上。
 * 11-11 以前是开头 4 秒的动画小样（一个要 8–10 分钟，等了 8 分钟一个都没出来）：still 没有的是旧的动画小样。
 */
export const DirectionSample = z.object({
  /** 示意图没交（有硬伤）时没有：卡片写「示意图没放：」+ reason */
  assetId: z.string().optional(),
  still: z.boolean().optional(),
  reason: z.string().max(80).optional(),
  seconds: z.number(),
  /** 开头 3 秒的检查：没看过的观众以为在讲什么、想不想看 */
  hook: z.object({ guess: z.string(), stay: z.number(), ok: z.boolean() }).optional(),
});
export type DirectionSample = z.infer<typeof DirectionSample>;

/** 讲解片的一个节拍：这一拍换成什么构图、出现什么字、观众新得到什么（VibeShot.beats） */
export const Move = z.object({ action: z.string().max(400), line: z.string().max(60).default(""), new: z.string().max(300).default("") });
export type Move = z.infer<typeof Move>;

/** 换三个之前的一批方向，连同它们写好的分镜和第 1 镜示意图（换三个以后旧的还能不能看到） */
export const DirectionBatch = z.object({
  /** 这一批什么时候出的 */
  at: z.string(),
  oneThing: OneThing.optional(),
  directions: z.array(Direction).max(3),
  scripts: z.record(z.string(), z.array(VibeShotData).max(12)).default({}),
  samples: z.record(z.string(), DirectionSample).default({}),
  /** 长片：三个方向各自预写的大纲（scripts 里是第 1 段的镜头） */
  outlines: z.record(z.string(), z.array(Part).max(MAX_PARTS)).default({}),
});
export type DirectionBatch = z.infer<typeof DirectionBatch>;

/** 早先的七步（逐步确认）；新流程不用它，旧分镜读进来时还在。界面换成三步后删掉 */
export const STEPS = ["brief", "script", "shots", "anchors", "frames", "clips", "compose"] as const;
export type StepId = (typeof STEPS)[number];
export const STEP_NAME: Readonly<Record<StepId, string>> = {
  brief: "主题要点", script: "脚本", shots: "分镜", anchors: "固定元素", frames: "分镜图", clips: "每镜成片", compose: "合成",
};

/** quick：一次写完、看分镜确认后直接出成品；detailed：每一步都停下等确认 */
export const Mode = z.enum(["quick", "detailed"]);
export type Mode = z.infer<typeof Mode>;

export const StoryKind = z.enum(["explainer", "story", "mixed"]);
export type StoryKind = z.infer<typeof StoryKind>;
export const KIND_NAME: Readonly<Record<StoryKind, string>> = { explainer: "知识讲解", story: "写实短片", mixed: "混合" };

export const Ratio = z.enum(["9:16", "16:9", "1:1"]);
export type Ratio = z.infer<typeof Ratio>;
export const RATIO_SIZE: Readonly<Record<Ratio, { width: number; height: number }>> = {
  "9:16": { width: 1080, height: 1920 }, "16:9": { width: 1920, height: 1080 }, "1:1": { width: 1080, height: 1080 },
};

/** 讲解的结构：钩子 → 比喻 → 逐层拆解 → 追问 / 反转 → 一句话收束；剧情片用 scene */
export const Role = z.enum(["hook", "analogy", "layer", "question", "twist", "takeaway", "scene"]);
export type Role = z.infer<typeof Role>;
export const ROLE_NAME: Readonly<Record<Role, string>> = { hook: "钩子", analogy: "比喻", layer: "拆解", question: "追问", twist: "反转", takeaway: "一句话", scene: "剧情" };

/** 事实：数字、名字、品牌只能照用；AI 查到的先列出来等用户确认，缺的先问，不编 */
export const Fact = z.object({
  id: z.string(),
  text: z.string().min(1).max(200),
  source: z.string().max(200).optional(),
  status: z.enum(["confirmed", "pending", "missing"]),
});
export type Fact = z.infer<typeof Fact>;

export const Choice = z.object({ value: z.string(), label: z.string(), why: z.string().optional() });
export type Choice = z.infer<typeof Choice>;

/** 用户给的素材（自己的视频、图片）：分镜可以直接用它们当某一镜 */
export const Material = z.object({ id: z.string(), path: z.string().min(1).max(4096), name: z.string().max(120), note: z.string().max(200).optional(), seconds: z.number().optional() });
export type Material = z.infer<typeof Material>;

export const Brief = z.object({
  topic: z.string().min(1).max(200),
  audience: z.string().max(80).default("没学过相关知识的普通人"),
  /** 想要多长；不给就由内容决定（讲清楚为止，不注水） */
  seconds: z.number().min(5).max(900).optional(),
  /** 长片：先写大纲分段、再一段一段写（parts.ts）。开分镜时按要的长度定，之后不跟着 seconds 变 */
  long: z.boolean().optional(),
  ratio: Ratio.default("9:16"),
  kind: StoryKind.default("explainer"),
  /** 代码动画的风格（代码动画会话的主题 id：night / paper / signal） */
  style: z.string().max(40).default("night"),
  /** 写实画面的风格一句话，如「写实电影感，自然光」 */
  realStyle: z.string().max(80).optional(),
  points: z.array(z.object({ role: Role, text: z.string().max(120) })).max(16).default([]),
  facts: z.array(Fact).max(24).default([]),
  /** 参考视频量成的数字：不说「像这个」 */
  reference: z.object({ source: z.string().max(400), numbers: z.array(z.object({ what: z.string(), value: z.string(), apply: z.string() })).max(12) }).optional(),
  /** AI 给的选项，推荐的在前，附理由 */
  choices: z.object({ audience: z.array(Choice).max(4).optional(), style: z.array(Choice).max(4).optional(), kind: z.array(Choice).max(3).optional() }).optional(),
  /** 用户自己的素材 */
  materials: z.array(Material).max(40).default([]),
});
export type Brief = z.infer<typeof Brief>;

export const Section = z.object({ id: z.string(), role: Role, text: z.string().max(400) });
export type Section = z.infer<typeof Section>;

export const Script = z.object({ sections: z.array(Section).max(40), notes: z.array(z.string()).max(10).default([]), version: z.number().int().default(1) });
export type Script = z.infer<typeof Script>;

/** 一镜的一个产物（分镜图 / 样张、成片） */
export const Piece = z.object({
  status: z.enum(["none", "working", "waiting", "review", "ok", "failed"]).default("none"),
  assetId: z.string().optional(),
  /** 样张小样图、出错原因、确认卡 id */
  sheet: z.string().optional(),
  error: z.string().optional(),
  planId: z.string().optional(),
  review: z.custom<ShotReview>().optional(),
  /** 做这一版用的内容指纹：说明没变就不重做 */
  key: z.string().optional(),
  /** 样张：每个「必须看清」的时刻一张截图（分镜目录里的文件名） */
  stills: z.array(z.object({ at: z.number(), file: z.string() })).max(12).optional(),
  /** 第几版（重做一次加一） */
  n: z.number().int().optional(),
  /** 几镜一起出的视频：这一镜在那个文件里从第几秒到第几秒 */
  in: z.number().min(0).optional(),
  out: z.number().min(0).optional(),
  at: z.string().optional(),
  /** 做这一版动画用的思考强度：单做、重做默认 low，不满意可以「用更细的再做一次」（默认思考，不写） */
  effort: z.enum(REASONING_EFFORTS).optional(),
});
export type Piece = z.infer<typeof Piece>;

export const Beat = z.object({ at: z.number().min(0), words: z.string().max(80).default(""), mustSee: z.string().max(120).optional() });

/** 锚点：要前后保持一样的东西（AnchorRef），种类由内容决定 */
export const Anchor = z.object({
  id: z.string(),
  kind: z.string().min(1).max(12),
  name: z.string().min(1).max(40),
  look: z.string().max(400).default(""),
  refAssetIds: z.array(z.string()).max(12).default([]),
  /** 其中用户自己给的照片（外观改了也留着；做出来的设定图会作废） */
  photos: z.array(z.string()).max(12).default([]),
  /** 状态（换装、受损）：名字和原样那条一样，look 写变化，设定图用原样的参考图打底 */
  state: z.string().max(40).optional(),
  /** 原样那条锚点的 id */
  stateOf: z.string().optional(),
});
export type Anchor = z.infer<typeof Anchor>;

/** 外观改了：做出来的参考图作废，用户自己的照片留着 */
export const keepPhotos = (a: Anchor): Anchor => ({ ...a, refAssetIds: a.refAssetIds.filter((r) => a.photos.includes(r)) });

/** 用户自己的片段（ShotSource） */
export const Source = z.object({
  assetId: z.string().optional(),
  path: z.string().max(4096).optional(),
  in: z.number().min(0).optional(),
  out: z.number().min(0).optional(),
  keepAudio: z.boolean().optional(),
});
export type Source = z.infer<typeof Source>;

export const Shot = z.object({
  id: z.string(),
  /** 早先七步流程的「脚本的一段」（老分镜里可能有）；长片的段是 partId */
  sectionId: z.string().optional(),
  /** 长片：这一镜在哪一段（parts.ts）；短片没有 */
  partId: z.string().optional(),
  method: z.enum(["code", "generate", "footage", "avatar"]),
  picture: z.string().min(1).max(1000),
  narration: z.string().max(400).default(""),
  /** 讲解片：这一镜在情绪曲线里的位置（钩子 / 铺垫 / 反差 / 悬念 / 落点 / 收尾） */
  mood: z.string().max(20).optional(),
  /** 讲解片：画面上的字（旁白里正在说的关键词） */
  lines: z.array(z.string().max(60)).max(3).default([]),
  /** 讲解片：2–4 个节拍 */
  moves: z.array(Move).max(7).default([]),
  /** 讲解片：强度 0–1（音乐跟着它满或空） */
  energy: z.number().min(0).max(1).optional(),
  /** 成片里这一镜几小节（生成成品时按配音和读字定；按半小节取整：整小节太慢） */
  bars: z.number().multipleOf(0.5).min(0.5).max(64).optional(),
  /** 这一镜的音效（从这一镜开头算的秒数；做这一镜画面时一起出） */
  sfx: z.array(z.object({ at: z.number().min(0), id: z.string().max(30), gain: z.number().optional(), exact: z.boolean().optional(), why: z.string().max(200).optional() })).max(60).optional(),
  /** 估的长度（按字数）；配音后以配音为准 */
  seconds: z.number().min(0.5).max(60),
  beats: z.array(Beat).max(8).default([]),
  camera: z.string().max(80).optional(),
  /** 这一镜出现的锚点 */
  anchorIds: z.array(z.string()).max(12).default([]),
  /** 接着上一镜（写实：用这一镜的分镜图当上一镜视频的尾帧） */
  runsOn: z.boolean().optional(),
  /** footage：用户自己的片段 */
  source: Source.optional(),
  frame: Piece.default({ status: "none" }),
  clip: Piece.default({ status: "none" }),
  voice: z.object({ assetId: z.string(), seconds: z.number(), text: z.string(), voice: z.string().optional() }).optional(),
  /** 前面改了，这些要重做（旧结果先留着） */
  stale: z.array(z.enum(["frame", "clip", "voice"])).default([]),
});
export type Shot = z.infer<typeof Shot>;

export const Compose = z.object({
  /** 只有音乐 + 旁白字幕，或音乐 + 配音 */
  sound: Sound.default("music"),
  voice: z.string().max(120).optional(),
  captions: z.boolean().default(true),
  captionTemplate: z.string().max(40).optional(),
  music: z.string().max(400).default("none"),
  /** 转场：cut 直接切，其余是转场库的 id（fade 叠化、slide 推移、push-in 推近…）；用 transitionId(b) 读 */
  transition: z.string().max(20).default("cut"),
  /** 用户自己选过转场（没选过时，还没出过片的分镜按默认的叠化） */
  transitionChosen: z.boolean().optional(),
  /** 合成放进项目的片段（重新合成时先拿掉它们） */
  clipIds: z.array(z.string()).default([]),
  at: z.string().optional(),
  exported: z.object({ path: z.string(), at: z.string(), ok: z.boolean() }).optional(),
  /**
   * 有成片以后换了转场或声音：时间线上已经是新的，exported 还是换之前导出的那一份，直到换完再导出的那次导出好。
   * 换的时候和改动一起记下（同一步撤销），新的成片导出好时清掉；那次导出被打断、没导出成、停下时留着，
   * 成片卡上说「上次没做完，可以重试」、给「重试」，并说放的还是换之前那一份（重启后什么都不说）。
   */
  unexported: z.object({ what: z.enum(["转场", "声音"]), at: z.string() }).optional(),
  /** 用户在窗口里点「生成成品」时同意用的收费声音（自动接着做时只认它） */
  approvedVoice: z.string().max(120).optional(),
});
export type Compose = z.infer<typeof Compose>;

/** 成片：音乐文件、总长、每镜几小节、开头 3 秒的检查、音效个数 */
export const FilmRecord = z.object({
  at: z.string(),
  seconds: z.number(),
  music: z.string().max(4096).optional(),
  sfx: z.number().int().default(0),
  hook: z.object({ guess: z.string(), stay: z.number(), ok: z.boolean(), problem: z.string() }).optional(),
  notes: z.array(z.string().max(300)).max(20).default([]),
  /** 出片体检：必须改的、建议改的（一条一句），量出来的数字 */
  checkup: z.object({ ok: z.boolean(), must: z.array(z.string().max(300)).max(12), suggest: z.array(z.string().max(300)).max(12), numbers: z.array(z.string().max(200)).max(12) }).optional(),
  /** 成片按什么声音合的（换声音以后要重新导出） */
  sound: Sound.optional(),
});
export type FilmRecord = z.infer<typeof FilmRecord>;

/**
 * 之前的一版分镜（「切换到生成新的分镜，老的分镜应该还可以看吧？它还可以加载回来的嘛」）。整份重写
 * （换方向、一次改到很多镜）之前把当时那一版完整留下：镜头（文字、示意图和动画的素材指向）、方向、音乐、风格、成片记录。
 * 只存指向，不复制文件；丢掉的版本不删素材（项目素材归用户）。画布的「之前的分镜」读 project.storyboard.versions。
 */
export const BoardVersion = z.object({
  id: z.string(),
  /** 这一版被收起来的时候 */
  at: z.string(),
  /** 为什么收起来：换方向、大改（一次改到很多镜）、换回之前那一版 */
  why: z.string().max(20),
  chosen: z.number().int().min(0).max(2).optional(),
  chosenName: z.string().max(120).optional(),
  shots: z.array(Shot),
  /** 长片那一版的大纲（短片、11-16 以前的版本没有） */
  parts: z.array(Part).max(MAX_PARTS).default([]),
  music: MusicSpec.optional(),
  style: StyleSpec.optional(),
  opening: z.object({ guess: z.string(), stay: z.number(), ok: z.boolean(), problem: z.string() }).optional(),
  film: FilmRecord.optional(),
  compose: Compose,
  ratio: Ratio.optional(),
  /** 那一版要的长度、是不是长片（短片改成长片以后换回那一版，又是短片）；早先存的版本没有，换回来长度照现在的 */
  asked: z.object({ seconds: z.number().min(5).max(900).optional(), long: z.boolean().optional() }).optional(),
});
export type BoardVersion = z.infer<typeof BoardVersion>;

/** 早先存下的分镜：角色 / 场景 → 锚点，sourcePath → source，步骤 cast → anchors */

function migrate(raw: unknown): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const b = { ...(raw as Record<string, unknown>) };
  const cast = (b.cast as CastRef[] | undefined) ?? [];
  const places = (b.places as PlaceRef[] | undefined) ?? [];
  if (!b.anchors && (cast.length || places.length)) b.anchors = [...cast.map((c) => ({ ...c, kind: "人物" })), ...places.map((x) => ({ ...x, kind: "地点" }))];
  delete b.cast;
  delete b.places;
  if (b.step === "cast") b.step = "anchors";
  if (b.confirmed && typeof b.confirmed === "object" && "cast" in (b.confirmed as object)) {
    const { cast: was, ...rest } = b.confirmed as Record<string, string>;
    b.confirmed = { ...rest, anchors: was };
  }
  if (b.brief && typeof b.brief === "object" && (b.brief as Record<string, unknown>).seconds === null) delete (b.brief as Record<string, unknown>).seconds;
  if (Array.isArray(b.shots)) {
    b.shots = (b.shots as Array<Record<string, unknown>>).map((s) => {
      const { castIds, placeId, sourcePath, ...rest } = s as { castIds?: string[]; placeId?: string; sourcePath?: string } & Record<string, unknown>;
      return {
        ...rest,
        ...(rest.anchorIds ? {} : { anchorIds: [...(castIds ?? []), ...(placeId ? [placeId] : [])] }),
        ...(sourcePath && !rest.source ? { source: { path: sourcePath } } : {}),
      };
    });
  }
  return b;
}

export const Storyboard = z.preprocess(migrate, z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  rev: z.number().int().default(0),
  mode: Mode.default("quick"),
  /** 早先的七步；新流程看 stageOf */
  step: z.enum(STEPS).default("brief"),
  confirmed: z.partialRecord(z.enum(STEPS), z.string()).default({}),
  brief: Brief,
  /** 一件事：核心概念、看完记住的一句话、贯穿的例子（出方向时一起给） */
  oneThing: OneThing.optional(),
  /** AI 给的 3 个方向；chosen 是用户选的那个 */
  directions: z.array(Direction).max(3).default([]),
  chosen: z.number().int().min(0).max(2).optional(),
  /** 选的那个方向叫什么（换三个以后 chosen 的下标指向新方向，靠名字认出分镜是不是按它写的；11-11 以前的分镜没有） */
  chosenName: z.string().max(120).optional(),
  /** 三个方向各自写好的分镜（下标是方向的序号）和开头小样；换三个时清空 */
  scripts: z.record(z.string(), z.array(VibeShotData).max(12)).default({}),
  samples: z.record(z.string(), DirectionSample).default({}),
  /** 长片：三个方向各自预写的大纲（下标是方向的序号；scripts 里是第 1 段的镜头）；换三个时清空 */
  outlines: z.record(z.string(), z.array(Part).max(MAX_PARTS)).default({}),
  /** 这三个方向什么时候出的（「之前的 3 个 · 10 分钟前」） */
  directionsAt: z.string().optional(),
  /** 之前的几版分镜（新的在前，最多 VERSIONS_KEEP 版）：整份重写之前留下的；更早的丢掉，丢了几版记在 versionsDropped */
  versions: z.array(BoardVersion).max(5).default([]),
  versionsDropped: z.number().int().min(0).default(0),
  /** 换三个之前的几批（新的在前，最多 EARLIER_KEEP 批）：点开能看、能选；更早的丢掉，丢了几批记在 earlierDropped */
  earlier: z.array(DirectionBatch).max(3).default([]),
  earlierDropped: z.number().int().min(0).default(0),
  /** 用户换掉过的方向名（「换三个」时不再出） */
  avoid: z.array(z.string().max(60)).max(12).default([]),
  /** 用户自己的要求（开头那句话里的、后来对话里说的）：优先于默认做法 */
  asks: z.array(z.string().max(400)).max(20).default([]),
  /** 这条片子的音乐和风格（来自选的方向，之后能换） */
  music: MusicSpec.optional(),
  style: StyleSpec.optional(),
  /** 开头 3 秒的检查（做第一镜画面时一起做）：没看过的观众以为在讲什么、想不想看 */
  opening: z.object({ guess: z.string(), stay: z.number(), ok: z.boolean(), problem: z.string() }).optional(),
  /** 成片：音乐文件、总长、每镜几小节、开头 3 秒的检查、音效个数 */
  film: FilmRecord.optional(),
  /** 分镜台里的对话：用户说的、AI 的结论；AI 处理了什么放在 did（界面上收成一行「AI 处理了几件事」） */
  chat: z.array(ChatLine).max(80).default([]),
  script: Script.optional(),
  shots: z.array(Shot).default([]),
  /** 长片的大纲：3—8 段，镜头按段的顺序排、带 partId（parts.ts）；空是短片 */
  parts: z.array(Part).max(MAX_PARTS).default([]),
  anchors: z.array(Anchor).default([]),
  compose: Compose.default({ sound: "music", captions: true, music: "none", transition: "cut", clipIds: [] }),
  /** 用户点了「生成成品」：确认卡做好后自动接着做，直到出片或停在要用户点的地方 */
  producing: z.boolean().optional(),
  /**
   * 一镜到底里选的方向（storyboard_choose then: "produce"）：分镜写好，服务端就接着生成成品，不靠对话那一轮还在（
   * 14:09 写好时那一轮早结束了，没人往下走）。跟写分镜那一笔一起记，开始生成成品时清掉；用户自己动了分镜（一句话改、手改、
   * 重出方向、换回之前那一版）也清掉。waiting：时间线上有另一条片子、手放了镜头，停下来等用户选。
   */
  autoFilm: z.object({ at: z.string(), waiting: z.enum(["others", "placed"]).optional() }).optional(),
  /**
   * 生成成品没做出来（点了生成成品等了半小时「没有反应」，原因只在内存里的任务上）：停在哪一步、为什么。
   * 分镜页写出来、给「接着做」；再点生成成品时清掉。用户自己停下的不算。
   */
  filmError: z.object({ at: z.string(), step: z.string().max(40), message: z.string().max(400) }).optional(),
}));
export type Storyboard = z.infer<typeof Storyboard>;

/**
 * 项目里存的分镜（project.storyboard，2026-11-11 起）：和 Storyboard 一样，只是不存项目 id——由所在的项目给出。
 * core/model.ts 只把它当一份数据存着，读的时候在这里检查（旧的分镜照样经 migrate 读进来）。
 */
/** 存进项目的分镜：不存项目 id（由所在项目给出），也不存锚点（锚点就是本片资产 project.anchors，2026-11-11 起） */
export type ProjectStoryboard = Omit<Storyboard, "projectId" | "anchors">;
export const boardFromProject = (projectId: string, raw: Readonly<Record<string, unknown>>): Storyboard => Storyboard.parse({ ...raw, projectId });
export function boardToProject(b: Storyboard): ProjectStoryboard {
  const { projectId: _projectId, anchors: _anchors, ...rest } = b;
  return rest;
}

// ---------- 锚点 ----------

/** 配色、画风、字体这类锚点是文字约束，不需要参考图（种类怎么归由生成会话的 anchorSheet 一处判断） */
export const needsPicture = (kind: string): boolean => anchorSheet(kind) !== "none";
/** 地点类锚点（出不带人的空景） */
export const isPlace = (kind: string): boolean => anchorSheet(kind) === "place";

/** 对话和分镜里怎么叫一个锚点：原样就是名字，状态是「名字（状态）」 */
export const anchorKey = (a: Pick<Anchor, "name" | "state">): string => (a.state ? `${a.name}（${a.state}）` : a.name);

export const anchorsOf = (b: Pick<Storyboard, "anchors">, shot: Pick<Shot, "anchorIds">): Anchor[] => b.anchors.filter((a) => shot.anchorIds.includes(a.id));

/** 锚点 → 共用约定里的 AnchorRef */
export const anchorRefOf = ({ id, kind, name, look, refAssetIds, state, stateOf }: Anchor): AnchorRef => ({
  id, kind, name, look, refAssetIds, ...(state ? { state } : {}), ...(stateOf ? { stateOf } : {}),
});

/** 写实镜头要用、但还没有参考图的锚点 */
export function anchorsMissingPictures(b: Pick<Storyboard, "anchors" | "shots">): Anchor[] {
  const used = pictureUsers(b);
  return b.anchors.filter((a) => used.has(a.id) && needsPicture(a.kind) && !a.refAssetIds.length);
}

/** 写实镜头用到的锚点，加上用到的状态的原样那条（状态的设定图要用它的图打底） */
function pictureUsers(b: Pick<Storyboard, "anchors" | "shots">): Set<string> {
  const used = new Set(b.shots.filter((s) => s.method === "generate").flatMap((s) => s.anchorIds));
  for (const a of b.anchors) if (used.has(a.id) && a.stateOf) used.add(a.stateOf);
  return used;
}

// ---------- 字数和秒数 ----------

/**
 * 配音读旁白的速度（字/秒，按 readChars 数字）：估一镜多长、旁白说到哪个字，让 AI 控制字数的提示也都按它。
 * 量的是成品真用的配音（本机系统声音 Lili，228 句）：整个配音文件算每秒 3.9 字，头尾的静音也算在里面，因为一镜按整个文件排；
 * 只算出声的那段约 4.1。观众默读画面上的字是另一个速度（core/checkup/reading.ts 的 SILENT_CPS）。
 */
export const READ_RATE = 3.9;

/** 读出来的字数：汉字一个算一个，英文和数字一串算一个半字左右，标点不算 */
export function readChars(text: string): number {
  const cjk = (text.match(/[㐀-鿿豈-﫿]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z0-9]+(?:[.,][0-9]+)?/g) ?? []).reduce((n, w) => n + Math.max(1, Math.round(w.length / 2.5)), 0);
  return cjk + latin;
}

export const round1 = (n: number): number => Math.round(n * 10) / 10;

/** 按字数估一段旁白要读多久（秒） */
export function estimateSeconds(text: string, rate = READ_RATE): number {
  const n = readChars(text);
  return n ? round1(Math.max(1.2, n / rate)) : 0;
}

export const scriptSeconds = (s: Script | undefined): number => round1((s?.sections ?? []).reduce((t, x) => t + estimateSeconds(x.text), 0));
export const scriptChars = (s: Script | undefined): number => (s?.sections ?? []).reduce((t, x) => t + readChars(x.text), 0);

/** 每句（按句号、问号、感叹号、分号切）的字数 */
export const sentences = (text: string): string[] => text.split(/(?<=[。！？!?；;])/).map((x) => x.trim()).filter(Boolean);

export interface Check { ok: boolean; text: string; level?: "warn" | "must" }

/** 脚本的硬规矩：5 秒内抛出问题、手机上一句读得完、结尾一句话能单独转发、长度贴着目标 */
export function scriptChecks(brief: Brief, script: Script): Check[] {
  const out: Check[] = [];
  const first = script.sections[0];
  if (brief.kind !== "story") {
    const hook = first && first.role === "hook" ? estimateSeconds(first.text) : Infinity;
    out.push({ ok: hook <= 5.5, text: hook <= 5.5 ? "5 秒内抛出问题" : "开头没有在 5 秒内抛出问题", level: "warn" });
    const last = script.sections.at(-1);
    const end = last?.role === "takeaway" ? readChars(last.text) : Infinity;
    out.push({ ok: end <= 18, text: end <= 18 ? "结尾一句话能单独截图转发" : "结尾缺一句 18 字以内的收束", level: "warn" });
  }
  const long = script.sections.flatMap((s) => sentences(s.text)).filter((x) => readChars(x) > 24);
  out.push({ ok: !long.length, text: long.length ? `${long.length} 句超过 24 字，手机上一屏读不完：「${long[0]!.slice(0, 14)}…」` : "每句手机上一屏读得完", level: "warn" });
  const total = scriptSeconds(script);
  if (brief.seconds) {
    const off = Math.abs(total - brief.seconds) / brief.seconds;
    out.push({ ok: off <= 0.15, text: `约 ${Math.round(total)} 秒（目标 ${brief.seconds} 秒）`, level: "warn" });
  } else {
    out.push({ ok: true, text: `约 ${Math.round(total)} 秒（长度由内容决定）` });
  }
  const pending = brief.facts.filter((f) => f.status !== "confirmed");
  if (pending.length) out.push({ ok: false, text: `还有 ${pending.length} 条事实没确认：${pending[0]!.text.slice(0, 20)}`, level: "must" });
  return out;
}

// ---------- 三步 ----------

/** 现在在哪一步：开始生成或已经合成是成片，有分镜是分镜，否则是方向 */
export function stageOf(b: Pick<Storyboard, "shots" | "producing" | "compose" | "film">): Stage {
  if (b.producing || b.film || b.compose.at) return "film";
  return b.shots.length ? "board" : "direction";
}

/** 讲解片的一镜（代码动画会话的 VibeShot 的样子；core 里不引服务端的类型） */
export interface VibeLike {
  role: string;
  lines: string[];
  narration: string;
  picture: string;
  beats: Array<{ action: string; line: string; new: string }>;
  energy: number;
}

/** 分镜里的一镜 → 代码动画会话要的 VibeShot */
export const vibeOf = (s: Pick<Shot, "mood" | "lines" | "narration" | "picture" | "moves" | "energy">): VibeLike => ({
  role: s.mood ?? "",
  lines: [...s.lines],
  narration: s.narration,
  picture: s.picture,
  beats: s.moves.length ? s.moves.map((m) => ({ action: m.action, line: m.line, new: m.new })) : [{ action: s.picture, line: s.lines[0] ?? "", new: s.picture }],
  energy: s.energy ?? 0.5,
});

/** 一镜代码动画估多长（秒）：旁白读完再留一点，2—20 秒；生成成品时按小节定准 */
export const vibeSeconds = (narration: string): number => round1(Math.max(2, Math.min(20, estimateSeconds(narration.trim()) + 0.6 || 3)));

/** VibeShot → 分镜里的一镜（代码动画；长度先按字数估，生成成品时按小节定） */
export function shotFromVibe(v: VibeLike, id = newId("shot")): Shot {
  const narration = v.narration.trim();
  return Shot.parse({
    id, method: "code", picture: v.picture.trim().slice(0, 1000) || "（画面待写）", narration,
    seconds: vibeSeconds(narration),
    mood: v.role.trim().slice(0, 20) || undefined,
    lines: v.lines.map((l) => l.trim().slice(0, 60)).filter(Boolean).slice(0, 3),
    moves: v.beats.slice(0, 7).map((m) => ({ action: m.action.slice(0, 400), line: (m.line ?? "").slice(0, 60), new: (m.new ?? "").slice(0, 300) })),
    energy: Math.min(1, Math.max(0, Number(v.energy) || 0.5)),
  });
}

/** 记一句对话（最多留 80 句） */
export function withChat(b: Storyboard, line: Omit<ChatLine, "at" | "did"> & { did?: string[] }, at = new Date().toISOString()): Storyboard {
  const next: ChatLine = { at, who: line.who, text: line.text.slice(0, 800), did: (line.did ?? []).map((d) => d.slice(0, 300)).slice(0, 12) };
  return { ...b, chat: [...b.chat, next].slice(-80) };
}

/**
 * 分镜已经按这个方向写好了吗（在右边选了、又在对话里选同一个，分镜被重写、画了 11 分钟的画面全丢了）。
 * 写好了就什么都不做：不重写分镜、不停正在画的画面。11-11 以前的分镜没记方向名，按下标认。
 */
export function writtenFor(b: Pick<Storyboard, "chosen" | "chosenName" | "directions" | "shots"> & Partial<Pick<Storyboard, "parts">>, index: number): boolean {
  const d = b.directions[index];
  // a long film with parts not written yet (stopped, failed) is not written: choosing it again goes on writing them
  return Boolean(d) && b.chosen === index && b.shots.length > 0 && (b.chosenName === undefined || b.chosenName === d!.name) && !missingParts({ parts: b.parts ?? [], shots: b.shots }).length;
}

/** 换方向会丢掉什么：画好的镜头、正在画的（drawingNow：画画面的任务在跑）、成片 */
export interface SwitchLoss { made: number; working: number; film: boolean }

export function switchLoss(b: Pick<Storyboard, "shots" | "film">, drawingNow: boolean): SwitchLoss {
  return {
    made: b.shots.filter((s) => s.clip.assetId && s.clip.status !== "failed").length,
    working: drawingNow ? b.shots.filter((s) => s.clip.status === "working").length : 0,
    film: Boolean(b.film),
  };
}

export const losesWork = (l: SwitchLoss): boolean => l.made > 0 || l.working > 0 || l.film;

/** 换方向之前说清楚会丢掉什么（选了另一个方向才重来，重来前要说清楚「会丢掉已经做的 N 镜」） */
export function lossText(name: string, l: SwitchLoss): string {
  const parts = [l.made ? `已经画好的 ${l.made} 镜画面不再用` : "", l.working ? `正在画的 ${l.working} 镜会停下` : "", l.film ? "成片要重新生成" : ""].filter(Boolean);
  return `换成「${name}」会按它重写分镜${parts.length ? `，${parts.join("，")}` : ""}。`;
}

/** 反差、落点（情绪曲线上要标出来的两种镜头） */
export const isTurn = (s: Pick<Shot, "mood">): boolean => /反差/.test(s.mood ?? "");
export const isLanding = (s: Pick<Shot, "mood">): boolean => /落点/.test(s.mood ?? "");

// ---------- 步骤（旧） ----------

export const hasRealShots = (b: Pick<Storyboard, "shots">): boolean => b.shots.some((s) => s.method === "generate");
/** 固定元素这一步只有写实镜头用到了要参考图的锚点时才有 */
export const needsAnchors = (b: Pick<Storyboard, "shots" | "anchors">): boolean => {
  const used = pictureUsers(b);
  return b.anchors.some((a) => used.has(a.id) && needsPicture(a.kind));
};

export function stepApplies(b: Storyboard, step: StepId): boolean {
  return step !== "anchors" || needsAnchors(b);
}

export function nextStepAfter(b: Storyboard, step: StepId): StepId {
  const i = STEPS.indexOf(step);
  return STEPS.slice(i + 1).find((s) => stepApplies(b, s)) ?? "compose";
}

export type StepState = "done" | "now" | "stale" | "todo" | "skip";

/** 步骤条：确认过的是 done；有镜头要重做的那一步是 stale；不需要的是 skip */
export function stepStates(b: Storyboard): Record<StepId, StepState> {
  const staleFrames = b.shots.some((s) => s.stale.includes("frame"));
  const staleClips = b.shots.some((s) => s.stale.includes("clip") || s.stale.includes("voice"));
  const out = {} as Record<StepId, StepState>;
  for (const s of STEPS) {
    if (!stepApplies(b, s)) out[s] = "skip";
    else if (s === b.step) out[s] = "now";
    else if ((s === "frames" && staleFrames) || (s === "clips" && staleClips)) out[s] = b.confirmed[s] ? "stale" : "todo";
    else out[s] = b.confirmed[s] ? "done" : "todo";
  }
  return out;
}

/** 确认一步：记下时间，走到下一步 */
export function confirmStep(b: Storyboard, step: StepId, at = new Date().toISOString()): Storyboard {
  return { ...b, confirmed: { ...b.confirmed, [step]: at }, step: step === "compose" ? "compose" : nextStepAfter(b, step) };
}

/** 回到某一步改：这一步和后面的确认都作废，结果先留着 */
export function reopenStep(b: Storyboard, step: StepId): Storyboard {
  const i = STEPS.indexOf(step);
  const confirmed = Object.fromEntries(Object.entries(b.confirmed).filter(([k]) => STEPS.indexOf(k as StepId) < i));
  return { ...b, step, confirmed };
}

// ---------- 改一镜：要重做什么 ----------

export type RedoPart = "frame" | "clip" | "voice";
export interface RedoItem { part: RedoPart; why: string; paid: boolean }

const PICTURE_FIELDS = ["picture", "method", "camera", "anchorIds", "beats", "runsOn", "source", "lines", "moves", "mood"] as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** 一镜从 before 改成 after，哪些产物要重做（已有的才算；没做过的不用「重做」） */
export function redoFor(before: Shot, after: Shot): RedoItem[] {
  const out: RedoItem[] = [];
  const paid = after.method === "generate" || after.method === "avatar";
  const pictureChanged = PICTURE_FIELDS.some((f) => !same(before[f], after[f]));
  const narrationChanged = before.narration.trim() !== after.narration.trim();
  const timingChanged = Math.abs(before.seconds - after.seconds) > 0.5;
  const made = (p: Piece) => p.status !== "none";
  if (pictureChanged && (made(before.frame) || after.method !== before.method)) out.push({ part: "frame", why: "画面说明改了", paid: after.method === "generate" });
  if ((pictureChanged || (narrationChanged && after.method === "code") || timingChanged) && made(before.clip)) out.push({ part: "clip", why: pictureChanged ? "画面说明改了" : "旁白和时长变了", paid });
  if (narrationChanged && before.voice) out.push({ part: "voice", why: "旁白改了，只重读这一句", paid: false });
  return out;
}

/** 把一镜改成 patch，并标上要重做的部分；改旁白时按字数重估长度 */
export function editShot(b: Storyboard, shotId: string, patch: Partial<Omit<Shot, "id" | "frame" | "clip" | "voice" | "stale">>): { board: Storyboard; redo: RedoItem[] } {
  const before = b.shots.find((s) => s.id === shotId);
  if (!before) throw new Error(`没有这一镜：${shotId}`);
  const narration = patch.narration ?? before.narration;
  const seconds = patch.seconds ?? (patch.narration !== undefined ? Math.max(1.5, estimateSeconds(narration) + 0.4) : before.seconds);
  const after: Shot = Shot.parse({ ...before, ...patch, seconds });
  const redo = redoFor(before, after);
  const stale = [...new Set([...before.stale, ...redo.map((r) => r.part)])];
  // a card proposed before this edit no longer counts as this shot's redo (applyPieces keeps the mark until a new card's result)
  const forget = (p: Piece, part: RedoPart): Piece => (redo.some((r) => r.part === part) ? { ...p, planId: undefined } : p);
  const shots = b.shots.map((s) => (s.id === shotId ? { ...after, frame: forget(after.frame, "frame"), clip: forget(after.clip, "clip"), stale } : s));
  return { board: { ...b, shots }, redo };
}

// ---------- 交给做法的一镜 ----------

/** 一条事实里必须一字不差的东西：数字（带单位）和引号、书名号里的名字 */
export function exactWords(text: string): string[] {
  const numbers = text.match(/\d[\d.,]*(?:\s*[–~-]\s*\d[\d.,]*)?\s*(?:%|[a-zA-Z]{1,3}|[\u4e00-\u9fa5]{1,2})?/g) ?? [];
  const named = [...text.matchAll(/[「“"《]([^」”"》]{1,20})[」”"》]/g)].map((m) => m[1]!);
  return [...new Set([...numbers.map((x) => x.trim()), ...named])].filter(Boolean);
}

/**
 * 交给这一镜的事实（ShotSpec.facts.words：必须一字不差的名字、数字）：只带这一镜旁白或画面里真用到的。
 * 整句的事实不交（做法会把它当正文印上去）；短的名字说到了才带。
 */
export function factsOf(b: Pick<Storyboard, "brief">, shot?: Pick<Shot, "narration" | "picture">): ShotSpec["facts"] {
  const said = shot ? `${shot.narration} ${shot.picture}` : "";
  const words = b.brief.facts.filter((f) => f.status === "confirmed").flatMap((f) => {
    const exact = exactWords(f.text);
    const short = f.text.length <= 16 ? [f.text] : [];
    return shot ? [...exact, ...short].filter((w) => said.includes(w) || said.includes(w.replace(/\s+/g, ""))) : [...exact, ...short];
  });
  const uniq = [...new Set(words)];
  return uniq.length ? { words: uniq } : undefined;
}

/** 分镜里的一镜 → 共用约定里的 ShotSpec（做法的会话只认这个） */
export function toSpec(b: Storyboard, shot: Shot, canvas: { width: number; height: number; fps: number }): ShotSpec {
  const index = b.shots.findIndex((s) => s.id === shot.id);
  if (index < 0) throw new Error(`没有这一镜：${shot.id}`);
  const prev = index > 0 ? b.shots[index - 1] : undefined;
  const anchors = anchorsOf(b, shot);
  // the generation functions read `anchors` (palettes and styles by their words, the rest bound to their pictures by
  // 「@名字」); characters and places also go as the first version's cast / place for readers that only know those
  const pictured = anchors.filter((a) => needsPicture(a.kind));
  const placeAnchor = pictured.find((a) => isPlace(a.kind));
  const cast: CastRef[] = pictured.filter((a) => a !== placeAnchor).map(({ id, name, look, refAssetIds }) => ({ id, name, look, refAssetIds }));
  const place: PlaceRef | undefined = placeAnchor ? { id: placeAnchor.id, name: placeAnchor.name, look: placeAnchor.look, refAssetIds: placeAnchor.refAssetIds } : undefined;
  const style = shot.method === "generate" ? (b.brief.realStyle ?? "写实电影感，自然光") : b.brief.style;
  const anchorRefs: AnchorRef[] = anchors.map(anchorRefOf);
  const facts = factsOf(b, shot);
  return {
    projectId: b.projectId, storyboardId: b.id, shotId: shot.id, index: index + 1, method: shot.method,
    // as long as it will be in the video (the last shot holds a little longer)
    seconds: layout(b).find((x) => x.shotId === shot.id)?.seconds ?? shotSeconds(shot), width: canvas.width, height: canvas.height, fps: canvas.fps,
    picture: shot.picture, narration: shot.narration,
    ...(shot.beats.length ? { beats: shot.beats.map((x) => ({ at: x.at, words: x.words, ...(x.mustSee ? { mustSee: x.mustSee } : {}) })) } : {}),
    ...(shot.camera ? { camera: shot.camera } : {}),
    style,
    ...(cast.length ? { cast } : {}),
    ...(place ? { place } : {}),
    ...(anchorRefs.length ? { anchors: anchorRefs } : {}),
    ...(shot.method === "footage" && shot.source ? { source: shot.source } : {}),
    ...(facts ? { facts } : {}),
    ...(shot.frame.assetId && shot.frame.status === "ok" && shot.method === "generate" ? { frameAssetId: shot.frame.assetId } : {}),
    ...(prev && shot.runsOn ? { previous: { shotId: prev.id, ...(prev.clip.assetId ? { assetId: prev.clip.assetId } : {}) } } : {}),
    ...(index === 0 ? { isOpening: true } : {}),
  };
}

// ---------- 时间线：以配音长度定每镜长度 ----------

/** 镜与镜之间留的呼吸（秒） */
export const SHOT_GAP = 0.25;
/** 旁白前的留白（秒），让画面先出来 */
export const VOICE_LEAD = 0.15;

/** 用户片段用原声时，这一镜就是片段那一截的长度 */
export const ownAudio = (s: Pick<Shot, "method" | "source">): boolean => s.method === "footage" && Boolean(s.source?.keepAudio);

/** 一镜在成片里的长度：用原声的片段按片段，有配音按配音（加前后留白），都没有按估的 */
export function shotSeconds(s: Shot): number {
  if (ownAudio(s) && s.source?.out !== undefined) return round1(Math.max(0.5, s.source.out - (s.source.in ?? 0)));
  if (ownAudio(s)) return s.seconds;
  if (s.voice) return round1(Math.max(s.voice.seconds + VOICE_LEAD + SHOT_GAP, 1));
  return s.seconds;
}

export interface Placed { shotId: string; start: number; seconds: number; voiceAt?: number }

/** 有配乐时最后一镜多停的秒数（配乐铺到片尾）；没有配乐时画面在最后一句读完就结束，声音和画面一样长（出片体检 R-06） */
export const MUSIC_TAIL = 0.5;
const END_PAD = 0.05;

/** 每镜在成片里的开始和长度 */
export function layout(b: Pick<Storyboard, "shots"> & { compose?: Pick<Compose, "music"> }): Placed[] {
  let t = 0;
  const music = Boolean(b.compose?.music && b.compose.music !== "none");
  return b.shots.map((s, i) => {
    const last = i === b.shots.length - 1;
    const voiced = Boolean(s.voice) && !ownAudio(s);
    const seconds = !last ? shotSeconds(s)
      : round1((voiced ? s.voice!.seconds + VOICE_LEAD + END_PAD : shotSeconds(s)) + (music ? MUSIC_TAIL : 0));
    const placed: Placed = { shotId: s.id, start: round1(t), seconds, ...(voiced ? { voiceAt: round1(t + VOICE_LEAD) } : {}) };
    t += seconds;
    return placed;
  });
}

export const totalSeconds = (b: Pick<Storyboard, "shots"> & { compose?: Pick<Compose, "music"> }): number => {
  const l = layout(b).at(-1);
  return l ? round1(l.start + l.seconds) : 0;
};

/**
 * 一段做好的画面放到 need 秒长的位置上：差得不多就微调速度（动画慢 8% 以内看不出来），
 * 差得多就要重做（代码动画按新长度重渲，生成的视频放慢到 0.8 倍、再不够就停住最后一帧）。
 */
export function fitClip(assetSeconds: number, need: number, method: ShotMethod): { speed: number; hold: number; rerender: boolean } {
  if (assetSeconds <= 0) return { speed: 1, hold: need, rerender: method === "code" };
  const speed = assetSeconds / need;
  if (speed >= 0.92 && speed <= 1.08) return { speed: Math.round(speed * 1000) / 1000, hold: 0, rerender: false };
  if (method === "code") return { speed: 1, hold: 0, rerender: true };
  if (speed > 1) return { speed: 1, hold: 0, rerender: false }; // longer than needed: cut the end
  if (speed >= 0.8) return { speed: Math.round(speed * 1000) / 1000, hold: 0, rerender: false };
  return { speed: 0.8, hold: round1(need - assetSeconds / 0.8), rerender: false };
}

// ---------- 镜头状态（分镜板、每镜成片、对话里同一套） ----------

export type ShotState = "written" | "working" | "review" | "ok" | "stale" | "paying" | "failed";
export const SHOT_STATE_NAME: Readonly<Record<ShotState, string>> = {
  written: "写好了", working: "在做", review: "等你看", ok: "满意", stale: "要重做", paying: "等确认花钱", failed: "失败",
};

/** 一镜现在的状态：看它在当前这一步的产物 */
export function shotState(b: Storyboard, s: Shot): ShotState {
  const part = b.step === "frames" ? s.frame : b.step === "clips" || b.step === "compose" ? s.clip : null;
  if (part?.status === "failed") return "failed";
  if (part?.status === "working") return "working";
  if (part?.status === "waiting") return "paying";
  if (s.stale.length && b.step !== "shots") return "stale";
  if (part?.status === "review") return "review";
  if (part?.status === "ok") return "ok";
  return "written";
}

/** 只比字：去掉空白和标点 */
const bare = (s: string) => s.replace(/[\s\p{P}\p{S}]/gu, "");

/** 所有镜头的旁白连起来是不是和脚本一字不差（不算标点空格）；不一致时给出第一处对不上的地方 */
export function narrationMatches(script: Script | undefined, shots: readonly Pick<Shot, "narration">[]): { ok: boolean; at?: string } {
  const want = bare((script?.sections ?? []).map((s) => s.text).join(""));
  const got = bare(shots.map((s) => s.narration).join(""));
  if (want === got) return { ok: true };
  let i = 0;
  while (i < want.length && want[i] === got[i]) i++;
  return { ok: false, at: want.slice(Math.max(0, i - 6), i + 10) };
}

/** 新的 id：前缀 + 8 位 */
export function newId(prefix: string): string {
  const abc = "abcdefghijklmnopqrstuvwxyz0123456789";
  let s = "";
  for (let i = 0; i < 8; i++) s += abc[Math.floor(Math.random() * abc.length)];
  return `${prefix}_${s}`;
}

/**
 * 重写分镜时留住还能用的：画面说明和做法都没变的镜头留下分镜图和成片，旁白没变的留下配音。
 */
export function keepMade(old: readonly Shot[], fresh: readonly Shot[]): Shot[] {
  // the same picture means every field a picture is made from (redoFor): notes, method, camera, cast, place, moments, run-on
  const pictureKey = (s: Shot) => JSON.stringify([s.method, s.picture.trim(), s.camera ?? "", [...s.anchorIds].sort(), s.beats.map((b) => [b.at, b.mustSee ?? ""]), Boolean(s.runsOn), s.source ?? null, s.lines, s.moves, s.mood ?? ""]);
  const byPicture = new Map(old.map((s) => [pictureKey(s), s]));
  const byNarration = new Map(old.filter((s) => s.voice).map((s) => [s.narration.trim(), s]));
  return fresh.map((s) => {
    const key = pictureKey(s);
    const same = byPicture.get(key);
    // each old shot is kept once, so two new shots never share an id
    byPicture.delete(key);
    const spoken = byNarration.get(s.narration.trim());
    return {
      ...s,
      ...(same ? { id: same.id, frame: same.frame, clip: same.clip, stale: same.stale.filter((p) => p !== "voice"), ...(same.sfx ? { sfx: same.sfx } : {}), ...(same.bars ? { bars: same.bars } : {}) } : {}),
      ...(spoken?.voice ? { voice: spoken.voice } : {}),
    };
  });
}

// ---------- 镜头之间的转场（不同的片段拼在一起不连贯，默认加一个转场） ----------

/** 默认：叠化（最不抢戏） */
export const DEFAULT_TRANSITION = "fade";
/** 分镜里能选的几种（都是转场库现成的；推近、推移这类 1 秒的不放：太长，吃掉画面字的阅读时间） */
export const FILM_TRANSITIONS: ReadonlyArray<{ id: string; name: string; note: string }> = [
  { id: "fade", name: "叠化", note: "前一镜慢慢化进下一镜，最不抢戏（默认）" },
  { id: "dip-black", name: "闪黑", note: "先暗下去再亮起来，两镜不叠在一起" },
  { id: "blur", name: "模糊", note: "由虚到实，柔一点" },
  { id: "cut", name: "硬切", note: "不加转场，直接切" },
];

/** 这条片子镜头之间用什么转场：用户选过的照他选的；已经出过片的照旧（出片时记下用的那种）；没出过片的默认叠化 */
export const transitionId = (b: Pick<Storyboard, "compose" | "film">): string =>
  (b.compose.transitionChosen || b.film ? b.compose.transition : DEFAULT_TRANSITION);

/** 转场多长：半拍（按这条片子的速度），以切点为中心——镜头切点本来就落在拍子上 */
export const halfBeat = (bpm: number): number => Math.round((30 / bpm) * 1e6);

/**
 * 一条分镜现在最多几镜、大约多长（长片做出来之前）。写分镜一次最多 12 镜（上面 scripts 的上限），每镜旁白
 * 12–22 个字（字幕要读得完），12 镜最长大约 90 秒（有个 12 镜的写出来约 55 秒、成片 70 秒）。要得更长的照这个写，并说清楚。
 */
export const MAX_SHOTS = 12;
export const MAX_SECONDS = 90;
/** 写分镜按多长写：用户要的（没说就 60 秒），最多 MAX_SECONDS */
export const targetSeconds = (asked: number | undefined): number => Math.min(asked ?? 60, MAX_SECONDS);
/** 开分镜收的最长（秒）：分段长片开着是 LONG_SECONDS，关着是 MAX_SECONDS */
export const askCap = (): number => (LONG_FILMS ? LONG_SECONDS : MAX_SECONDS);
/** 要得比开分镜能收的长时说的那一句（开分镜时对话里、给 AI 的返回里都是这一句） */
export const tooLong = (asked: number): string => (LONG_FILMS
  ? `你要的约 ${Math.round(asked)} 秒，分镜一条最长约 ${LONG_SECONDS / 60} 分钟（最多 ${MAX_PARTS} 段），先按 ${LONG_SECONDS / 60} 分钟写。`
  : `你要的约 ${Math.round(asked)} 秒，分镜一条现在最多约 ${MAX_SECONDS} 秒（${MAX_SHOTS} 镜），先按 ${MAX_SECONDS} 秒写；更长的片子要等分段长片做出来。`);
/** 一句话要短片更长、分段长片还关着时说的那一句：这次照短片改 */
export const notLongYet = (asked: number): string => `你要的约 ${Math.round(asked)} 秒：分镜一条现在最多约 ${MAX_SECONDS} 秒（${MAX_SHOTS} 镜），这次在这个长度里改；更长的片子要等分段长片做出来。`;

/** 用户自己动了分镜：写好以后不再自动接着生成成品（跟用户那一笔一起写，不多一步撤销） */
export const handOff = (b: Storyboard): Storyboard => (b.autoFilm ? { ...b, autoFilm: undefined } : b);

/** 时间线上已经手放了这条分镜的镜头，生成成品前先问的那一句（页面、AI 都用这一句） */
export const handAsk = (n: number, total: number): string => `时间线上已经有${n >= total ? "这" : "其中"} ${n} 镜了。`;

/** 时间线上另一条片子：不是这条分镜做的画面有几段、到第几秒（对话 AI 另做的 4 分 40 秒，成品叠在了它上面） */
export interface Others { pictures: number; seconds: number }
const span = (s: number): string => {
  const t = Math.round(s);
  return t >= 60 ? `${Math.floor(t / 60)} 分${t % 60 ? ` ${t % 60} 秒` : "钟"}` : `${t} 秒`;
};
/** 分镜看法上、给 AI 看的那一句：时间线上这条不是从这份分镜来的 */
export const othersLine = (o: Others): string => `时间线上现在这条（${span(o.seconds)}，${o.pictures} 段画面）不是从这份分镜做的。`;
/** 生成成品前先问的那一句（页面、AI 都用这一句）：放上去会叠在一起，换掉还是先不生成 */
export const othersAsk = (o: Others): string => `时间线上已经有另一条片子（${span(o.seconds)}，${o.pictures} 段画面），不是从这份分镜做的，成品放上去会和它叠在一起。`;

/** 成片没做出来时这句话怎么说（分镜页、左边对话、AI 都用这一句） */
/**
 * 换转场、换声音以后那次导出没导出好时，成片卡上的一句。t：那次导出的任务（被打断、没导出成、停下）；
 * 任务已经清掉了（运行器半小时后忘掉）按被打断说。
 */
export function unexportedText(t?: { status: string; message?: string }): string {
  // the export's own error starts with 导出成片： (film.ts exportFilm): the card has said what it was exporting already
  if (t?.status === "error") return `没导出成：${(t.message || "没说为什么").replace(/^导出成片：/, "").replace(/[。.]$/, "")}。可以重试`;
  if (t?.status === "cancelled") return "导出停下了，可以重试";
  return INTERRUPTED_TEXT;
}

export const filmFailedText = (step: string, why: string): string => `成片没做出来：停在「${step}」这一步，${why.replace(/[。.]$/, "")}。做好的动画都留着，点「接着做」从这一步接着来，不重做动画。`;

// ---------- 换三个以后，之前的几批方向 ----------

/** 最多留几批之前的方向（一条片子不能无限长） */
export const EARLIER_KEEP = 3;

/** 把现在这三个方向收进「之前的」（换三个、重出方向之前）：新的在前，多出的丢掉并记下丢了几批 */
export function shelveDirections(b: Pick<Storyboard, "directions" | "oneThing" | "scripts" | "samples" | "outlines" | "directionsAt" | "earlier" | "earlierDropped">, at: string): Pick<Storyboard, "earlier" | "earlierDropped"> {
  if (!b.directions.length) return { earlier: b.earlier, earlierDropped: b.earlierDropped };
  const batch: DirectionBatch = { at: b.directionsAt ?? at, ...(b.oneThing ? { oneThing: b.oneThing } : {}), directions: b.directions, scripts: b.scripts, samples: b.samples, outlines: b.outlines };
  const all = [batch, ...b.earlier];
  return { earlier: all.slice(0, EARLIER_KEEP), earlierDropped: b.earlierDropped + Math.max(0, all.length - EARLIER_KEEP) };
}

/** 现在这三个方向的示意图还在出时选之前的：先说清会停下它们（页面问、AI 问，一样的话） */
export const earlierWhileSampling = (name: string): string => `现在这三个方向的示意图还在出，换成之前的「${name}」会停下它们（出好的留着，收进「之前的」）。`;

/** 选了之前的一批里的方向：那一批换回现在的，现在这批收进「之前的」（走同一条选方向的路） */
export function restoreDirections(b: Storyboard, k: number, at: string): Storyboard {
  const batch = b.earlier[k];
  if (!batch) throw new Error("没有这一批方向");
  const rest = { ...b, earlier: b.earlier.filter((_, j) => j !== k) };
  const shelved = shelveDirections(rest, at);
  return { ...rest, ...shelved, directions: batch.directions, ...(batch.oneThing ? { oneThing: batch.oneThing } : {}), scripts: batch.scripts, samples: batch.samples, outlines: batch.outlines, directionsAt: batch.at };
}

// ---------- 之前的分镜（版本） ----------

/** 最多留几版之前的分镜 */
export const VERSIONS_KEEP = 5;

/** 一次改到几镜算「大改」（整份重写，先留一版）：至少 3 镜，或三分之一以上；只改一两镜照旧 */
export const bigChange = (changed: number, total: number): boolean => changed >= Math.max(3, Math.ceil(total / 3)) || (total > 0 && changed >= total);

/** 把现在这一版分镜收进「之前的分镜」（整份重写之前）：新的在前，多出的丢掉并记下丢了几版。还没有镜头时什么都不收 */
export function shelveBoard(b: Storyboard, why: string, at: string): Pick<Storyboard, "versions" | "versionsDropped"> {
  if (!b.shots.length) return { versions: b.versions, versionsDropped: b.versionsDropped };
  const v: BoardVersion = {
    id: newId("ver"), at, why: why.slice(0, 20), shots: b.shots, parts: b.parts, compose: b.compose,
    ...(b.chosen !== undefined ? { chosen: b.chosen } : {}), ...(b.chosenName ? { chosenName: b.chosenName } : {}),
    ...(b.music ? { music: b.music } : {}), ...(b.style ? { style: b.style } : {}), ...(b.opening ? { opening: b.opening } : {}),
    ...(b.film ? { film: b.film } : {}), ratio: b.brief.ratio,
    asked: { ...(b.brief.seconds !== undefined ? { seconds: b.brief.seconds } : {}), ...(b.brief.long ? { long: true } : {}) },
  };
  const all = [v, ...b.versions];
  return { versions: all.slice(0, VERSIONS_KEEP), versionsDropped: b.versionsDropped + Math.max(0, all.length - VERSIONS_KEEP) };
}

/** 换回一版时的长度：那一版记着的（短片改成长片以前那一版又是短片）；没记的照现在的 */
function briefOf(brief: Brief, asked: BoardVersion["asked"]): Brief {
  if (!asked) return brief;
  const { seconds: _s, long: _l, ...rest } = brief;
  return { ...rest, ...(asked.seconds !== undefined ? { seconds: asked.seconds } : {}), ...(asked.long ? { long: true } : {}) };
}

/**
 * 换回之前那一版：现在这一版先收进去（不丢），再换成那一版——镜头、示意图、做好的动画、方向、音乐、风格、成片记录。
 * 时间线不动（片段还是现在放着的那些，下次生成成品时换掉）；那一版的动画按内容认，直接用，不重做。
 */
export function restoreVersion(b: Storyboard, k: number, at: string): Storyboard {
  const v = b.versions[k];
  if (!v) throw new Error("没有这一版分镜");
  const rest = { ...b, versions: b.versions.filter((_, j) => j !== k) };
  const shelved = shelveBoard(rest, "换回之前那一版", at);
  const { chosen: _c, chosenName: _n, music: _m, style: _s, opening: _o, film: _f, ...base } = rest;
  return {
    ...base, ...shelved, shots: v.shots, parts: v.parts,
    ...(v.chosen !== undefined ? { chosen: v.chosen } : {}), ...(v.chosenName ? { chosenName: v.chosenName } : {}),
    ...(v.music ? { music: v.music } : {}), ...(v.style ? { style: v.style } : {}), ...(v.opening ? { opening: v.opening } : {}),
    ...(v.film ? { film: v.film } : {}),
    // the timeline stays as it is: the film's clips there are still the current ones (the next film replaces them)
    // the film that comes back is that version's own (the card says so and offers 重新生成成品): no 「还没导出好」 from back then
    compose: { ...v.compose, clipIds: rest.compose.clipIds, ...(rest.compose.at ? { at: rest.compose.at } : { at: undefined }), unexported: undefined },
    brief: { ...briefOf(rest.brief, v.asked), ...(v.ratio ? { ratio: v.ratio } : {}) },
    producing: false, filmError: undefined,
  };
}

/** 一版做到哪了：有成片 / 动画做了几镜 / 只有示意图 / 只有字 */
export function versionProgress(v: Pick<BoardVersion, "shots" | "film">): string {
  if (v.film) return "有成片";
  const animated = v.shots.filter((s) => s.clip.status === "ok" && s.clip.assetId).length;
  if (animated) return `动画做了 ${animated} 镜`;
  return v.shots.some((s) => s.frame.status === "ok") ? "只有示意图" : "只有字";
}
