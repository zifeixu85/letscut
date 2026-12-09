import type { Shot } from "../../core/storyboard/model.ts";
import type { BoardView, ShotNow } from "./api.ts";

/**
 * 一镜在卡片和大图上是什么样子（设计稿「一镜的几种样子」）。界面上只说「示意图」，不说草稿：
 * - 只有字：分镜刚写好，示意图在出（光条扫过）或排着队（光条呼吸）
 * - 示意图：一张静图，角上标「示意图」
 * - 示意图有硬伤：不放图，留着字，写「示意图没放：原因」
 * - 在做动画（点了「生成成品」或「先做这一镜的动画」）：示意图变淡留着，下面写第几轮、在干什么、做了多久
 * - 动画做好：换成这一镜的动画，「示意图」三个字去掉
 * 纯函数，前后端的测试都能用。
 */

/** 画面下面那一条：在做（光条扫过）、排队（呼吸）、出了问题（红） */
export interface Strip {
  tone: "working" | "queued" | "failed";
  /** 写什么；做动画时不给，按 now 写「第 2/3 轮 · 自己检查」「已经 4 分钟」 */
  say?: string;
  now?: ShotNow;
}

export interface Face {
  /** 动画做好了：播这一段（素材 id） */
  clip?: string;
  /** 示意图（素材 id） */
  still?: string;
  /** 角上标「示意图」 */
  tag: boolean;
  /** 示意图变淡（在做、排着做动画） */
  dim: boolean;
  strip?: Strip;
  /** 有示意图、动画没做成：角上一个红标，原因在点开的大图下面 */
  bad?: string;
}

type Busy = Pick<BoardView, "running" | "stillsJob" | "animating" | "now" | "staleStills">;

/** 这一镜的动画正在做吗（生成成品，或单独做这一镜） */
export const animatingShot = (b: Busy, s: Pick<Shot, "id" | "clip">): boolean => s.clip.status === "working" && (b.running || Boolean(b.animating?.includes(s.id)));

/** 示意图没交时卡上写的 */
export const stillReason = (s: Pick<Shot, "frame">): string => `示意图没放：${s.frame.error ?? "页面出错，画不出来"}`;

export function faceOf(b: Busy, s: Shot): Face {
  const clip = s.clip.assetId && s.clip.status !== "failed" ? s.clip.assetId : undefined;
  // an animation made before (even one to redo): it is what the shot looks like; the corner tag says the rest
  if (clip) return { clip, tag: false, dim: false };
  // a still for words since changed is not this shot's picture any more (it is drawn again)
  const stale = Boolean(b.staleStills?.includes(s.id));
  const still = s.frame.status === "ok" && s.frame.assetId && !stale ? s.frame.assetId : undefined;
  if (animatingShot(b, s)) return { still, tag: false, dim: Boolean(still), strip: { tone: "working", now: b.now?.[s.id] } };
  // failed in this very film: said at once, not left waiting its turn
  if (s.clip.status === "failed") return still ? { still, tag: false, dim: false, bad: "动画没做成" } : { tag: false, dim: false, strip: { tone: "failed", say: "动画没做成" } };
  if (b.running) return { still, tag: false, dim: Boolean(still), strip: { tone: "queued", say: "排队做动画" } };
  if (still) return { still, tag: true, dim: false };
  const stills = Boolean(b.stillsJob);
  if (s.frame.status === "working" && stills) return { tag: false, dim: false, strip: { tone: "working", say: "正在出示意图" } };
  if ((s.frame.status === "waiting" || stale) && stills) return { tag: false, dim: false, strip: { tone: "queued", say: "排队出示意图" } };
  if (s.frame.status === "failed" && !stale) return { tag: false, dim: false, strip: { tone: "failed", say: stillReason(s) } };
  return { tag: false, dim: false };
}

/** 顶上一行「示意图 4/6」：几镜已经有示意图或动画（没交图的也算出过） */
export function stillCount(b: Pick<BoardView, "shots">): { done: number; total: number } {
  const done = b.shots.filter((s) => (s.clip.assetId && s.clip.status === "ok") || s.frame.status === "ok" || s.frame.status === "failed").length;
  return { done, total: b.shots.length };
}

/** 动画还没做好的镜头（生成成品要做的） */
export const toAnimate = (b: Pick<BoardView, "shots">): number => b.shots.filter((s) => !(s.clip.assetId && s.clip.status === "ok" && !s.stale.includes("clip"))).length;

/** 合成音乐、放进项目、导出、出片体检，大约几秒 */
const FINISH_S = 2 * 60;
/** 同时做几镜动画（和后端 SHOTS_AT_ONCE 一样） */
const AT_ONCE = 3;

/** 点「生成成品」大约要几秒：没做好的镜头 3 镜一批，每批按一镜的时间，最后合成导出 */
export const filmSeconds = (b: Pick<BoardView, "shots" | "perShot">): number => Math.ceil(toAnimate(b) / AT_ONCE) * b.perShot + FINISH_S;
