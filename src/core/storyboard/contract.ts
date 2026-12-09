/**
 * 分镜 → 成片的共用约定。分镜台（src/workbenches/storyboard）把每一镜
 * 交给一种做法去做；每种做法由各自的会话实现：代码动画在 src/server/motion，AI 生图生视频在 src/server/generate。
 * 这里只放几方都要用的类型。以后只加可选字段，不改、不删已有字段（别的会话依赖它们编译）。
 *
 * 时间用秒（编辑器内部的 µs 留在各做法自己的代码里）。
 */

/** 一镜怎么做 */
export type ShotMethod =
  /** 代码动画：AI 写网页动画，逐帧渲染（知识讲解的主力） */
  | "code"
  /** AI 生图生视频：先出分镜图，确认后图生视频（写实画面） */
  | "generate"
  /** 用户已有的素材、录屏 */
  | "footage"
  /** 数字人、照片说话 */
  | "avatar";

/** 一镜里的一个时刻：说到这几个字时，画面上必须看清什么（一张截图就能证明） */
export interface ShotBeat {
  /** 从这一镜开头算起的秒数 */
  at: number;
  /** 这时正在说的字（取自旁白） */
  words: string;
  /** 这时观众必须看清的东西，如「公式完整可读」「人物的脸不被挡住」 */
  mustSee?: string;
}

/** 角色卡：每一镜都要保持一致的人、动物或物件 */
export interface CastRef {
  id: string;
  name: string;
  /** 外观的文字描述：脸、发型、衣服、颜色、比例 */
  look: string;
  /** 确认过的参考图（项目里的图片素材 id），正面在前 */
  refAssetIds: string[];
}

/** 场景卡：每一镜都要保持一致的地点 */
export interface PlaceRef {
  id: string;
  name: string;
  look: string;
  refAssetIds: string[];
}

/**
 * 锚点：一部片子里要前后保持一样的东西，种类由内容决定——人物、地点，也可以是一个产品、一个物件、一只吉祥物、
 * 一套配色或画风（不只是人和场景）。cast / place 是它的两种特例，为兼容保留。
 */
export interface AnchorRef {
  id: string;
  /** 种类，一个词，由内容定：人物、地点、产品、物件、吉祥物、配色、画风、字体…… */
  kind: string;
  name: string;
  /** 要保持一样的地方，写成能照着做的样子（颜色值、比例、材质、脸型、衣服） */
  look: string;
  /** 确认过的参考图（项目图片素材 id），最要紧的在前；配色、画风这类可以没有 */
  refAssetIds: string[];
  /** 状态名，如「换上西装」「车头撞坏后」；不写就是原样 */
  state?: string;
  /** 状态是一条单独的锚点：原样那条的 id。look 写变化，refAssetIds 放它自己的设定图（出图时用原样的参考图打底） */
  stateOf?: string;
}

/** 用户自己的片段：这一镜直接用它（原文件只读） */
export interface ShotSource {
  /** 已导入项目的素材 */
  assetId?: string;
  /** 还没导入时的文件路径 */
  path?: string;
  /** 用这段素材的哪一截（秒），不给就从头 / 到尾 */
  in?: number;
  out?: number;
  /** 保留片段自己的声音（比如口播），这一镜就不另配旁白 */
  keepAudio?: boolean;
}

/** 事实：AI 只能照用、不能编的东西（品牌色、logo、产品截图、人名职位的准确写法、数字） */
export interface FactsRef {
  /** 品牌色，如 "#D97757" */
  colors?: string[];
  /** logo、产品截图等项目素材 id */
  assetIds?: string[];
  /** 必须一字不差的名字、头衔、产品名、数字 */
  words?: string[];
}

/** 交给某种做法的一镜 */
export interface ShotSpec {
  projectId: string;
  storyboardId: string;
  shotId: string;
  /** 在分镜里的序号，从 1 开始 */
  index: number;
  method: ShotMethod;
  /** 在时间线上的长度；旁白配好音之后，以配音长度为准 */
  seconds: number;
  width: number;
  height: number;
  fps: number;
  /** 画面说明：画面上有什么、发生了什么，用大白话写 */
  picture: string;
  /** 旁白：这一镜里读的字（没有旁白时为 ""） */
  narration: string;
  beats?: ShotBeat[];
  /** 景别与运镜（generate 用），如「近景，缓慢推近」 */
  camera?: string;
  /** 风格：风格卡 id 或一句描述 */
  style?: string;
  cast?: CastRef[];
  place?: PlaceRef;
  facts?: FactsRef;
  /** 确认过的分镜图（项目图片素材 id） */
  frameAssetId?: string;
  /** 上一镜：用于前后连贯（它的最后一帧、它的样子） */
  previous?: { shotId: string; assetId?: string };
  /** 第一镜：它的第一帧就是信息流里的封面（静音、手机大小），必须单独站得住 */
  isOpening?: boolean;
  /** 这一镜里要保持一致的所有锚点（含 cast / place 对应的那些） */
  anchors?: AnchorRef[];
  /** method 为 footage：用户自己的片段 */
  source?: ShotSource;
}

/** 做法交回的一镜 */
export interface ShotResult {
  shotId: string;
  /** 播放这一镜的项目素材（视频或图片） */
  assetId: string;
  seconds: number;
  /** 做法交回之前自己做的检查 */
  review?: ShotReview;
  /** 几镜共用一个素材文件时（一次生成几个小镜头），这一镜取其中的哪一截（秒） */
  in?: number;
  out?: number;
}

/** 自查结果：小样图 + 还剩的问题 */
export interface ShotReview {
  /** 每个时刻一张截图拼成的小样图（项目缓存里的文件） */
  sheet?: string;
  /** 还没解决的问题；没发现问题时为空数组 */
  findings: Array<{
    /** 这一镜里的秒数 */
    at?: number;
    what: string;
    /** 亲眼看到 / 推断 / 不确定 */
    kind: "observed" | "inferred" | "unknown";
    /** 最小的改法 */
    fix?: string;
  }>;
}

/**
 * 会花钱的做法（generate、avatar）不自己开跑：把这几镜放上确认卡（propose_generation），用户在窗口里确认后才生成。
 * 生成结果用这个 ref 认回是哪一镜的。
 */
export const shotRef = (storyboardId: string, shotId: string): string => `shot:${storyboardId}/${shotId}`;
