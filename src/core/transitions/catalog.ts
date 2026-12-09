import type { Direction } from "./model.ts";

/**
 * The transitions the editor offers (the first batch of 8; default durations as in 剪映).
 * Preview (core/transitions/looks.ts), export (server/transitions) and the 剪映 draft all read this list.
 */

export interface TransitionType {
  id: string;
  /** shown in the library and the inspector */
  name: string;
  /** default duration (µs), 剪映's own default for its counterpart */
  duration: number;
  /** when it fits, one short line */
  use: string;
  /** the transition moves one way and the user picks it */
  directions?: readonly Direction[];
  /** FFmpeg xfade transition by direction, or a recipe of ours (server/transitions/ffmpeg.ts) */
  ffmpeg: { xfade: string | Record<Direction, string> } | { recipe: "pull-out" | "blur" };
  /** the free 剪映 transition it becomes in a draft, by direction (names as 剪映 shows them) */
  jianying: string | Record<Direction, string>;
}

export const MIN_DURATION = 100_000;
export const MAX_DURATION = 2_000_000;
const DIRS: readonly Direction[] = ["left", "right", "up", "down"];

export const TRANSITION_TYPES: readonly TransitionType[] = [
  { id: "fade", name: "叠化", duration: 500_000, use: "最通用：换话题、时间过去", ffmpeg: { xfade: "fade" }, jianying: "叠化" },
  { id: "dip-black", name: "闪黑", duration: 500_000, use: "段落、章节之间，像翻页", ffmpeg: { xfade: "fadeblack" }, jianying: "闪黑" },
  { id: "dip-white", name: "闪白", duration: 500_000, use: "揭晓、高光、回忆", ffmpeg: { xfade: "fadewhite" }, jianying: "闪白" },
  { id: "push-in", name: "推近", duration: 1_000_000, use: "往细节里走，强调下一句", ffmpeg: { xfade: "zoomin" }, jianying: "推近" },
  { id: "pull-out", name: "拉远", duration: 1_000_000, use: "退出来看全局，新段落开场", ffmpeg: { recipe: "pull-out" }, jianying: "拉远" },
  {
    id: "slide", name: "推移", duration: 1_000_000, use: "并列的几条、翻到下一页", directions: DIRS,
    ffmpeg: { xfade: { left: "slideleft", right: "slideright", up: "slideup", down: "slidedown" } },
    jianying: { left: "向左", right: "向右", up: "向上", down: "向下" },
  },
  { id: "blur", name: "模糊", duration: 500_000, use: "柔和换场，由虚到实", ffmpeg: { recipe: "blur" }, jianying: "模糊" },
  {
    id: "wipe", name: "擦除", duration: 500_000, use: "前后对比、换场景", directions: DIRS,
    ffmpeg: { xfade: { left: "smoothleft", right: "smoothright", up: "smoothup", down: "smoothdown" } },
    jianying: { left: "向左擦除", right: "向右擦除", up: "向上擦除", down: "向下擦除" },
  },
];

const BY_ID = new Map(TRANSITION_TYPES.map((t) => [t.id, t]));

export const transitionType = (id: string): TransitionType | undefined => BY_ID.get(id);

/** The direction a transition plays in: its own when the type has directions, else none. */
export function directionOf(type: TransitionType, direction: Direction | undefined): Direction | undefined {
  if (!type.directions) return undefined;
  return direction && type.directions.includes(direction) ? direction : type.directions[0];
}

const DIR_NAMES: Record<Direction, string> = { left: "向左", right: "向右", up: "向上", down: "向下" };
export const directionName = (d: Direction): string => DIR_NAMES[d];

/** 「推移 · 向左」 or 「叠化」 */
export function transitionLabel(type: TransitionType, direction?: Direction): string {
  const d = directionOf(type, direction);
  return d ? `${type.name} · ${DIR_NAMES[d]}` : type.name;
}
