import { z } from "zod";
import { Said } from "./ledger.ts";
import type { Shot, Storyboard } from "./model.ts";

/**
 * 分段长片：要的长度超过 SHORT_SECONDS 的片子先写大纲分 3—8 段，
 * 再一段一段写镜头；同一个主角、画风、音乐。镜头还是一个平的数组（按段的顺序排），每镜带 partId，所以按镜头工作的
 * 地方（示意图、单做一镜、成品、换上时间线、画布认素材）都不用分段。短片没有段（parts 空），一切照旧。
 * 代码里叫 part：Shot.sectionId、Script.sections 是早先七步流程留下的，老分镜里可能有值，不混用。纯函数，有测试。
 */

/** 不超过它（或没说多长）是短片：一次写完，不分段 */
export const SHORT_SECONDS = 90;
/** 长片最长 */
export const LONG_SECONDS = 360;
/**
 * 分段长片开没开。开着：开分镜收到 LONG_SECONDS，要得超过 SHORT_SECONDS 的按长片写；短片说一句要更长，就改写成长片。
 * 关着：开分镜收在 model.ts 的 MAX_SECONDS，短片一直是短片。分镜页面按段显示做好以前关着：几十镜平铺在页面上看不过来。
 */
export const LONG_FILMS = false;
/** 长片分几段 */
export const MIN_PARTS = 3;
export const MAX_PARTS = 8;
/** 一段最多几镜：和一次写分镜的上限一样 */
export const PART_SHOTS = 12;
/** 长片最多几镜（8 段，一般一段 6—9 镜） */
export const MAX_LONG_SHOTS = 72;

/** 长片的一段：大纲里的一条 */
export const Part = z.object({
  id: z.string(),
  /** 段名：「解决方案」；这一段第一镜的画面上写「02 / 解决方案」 */
  title: z.string().max(24),
  /** 这一段讲清什么（大纲那一句） */
  goal: z.string().max(200),
  /** 大纲给的目标长度（秒） */
  seconds: z.number().min(10).max(120),
  /** 开头怎么接住上一段（第一段：全片的钩子） */
  bridge: z.string().max(200).default(""),
  /** 这一段看完记住的一句 */
  takeaway: z.string().max(200).default(""),
  /** 这一段的已讲账本（ledger.ts）：写好这一段时记；还没写、或在有账本以前写的没有 */
  said: Said.optional(),
});
export type Part = z.infer<typeof Part>;

/** 这条分镜是长片吗（有段） */
export const isLong = (b: Pick<Storyboard, "parts">): boolean => b.parts.length > 0;

/** 要的长度该不该分段写 */
export const wantsParts = (seconds: number | undefined): boolean => (seconds ?? 0) > SHORT_SECONDS;

/** 这条分镜按长片写吗：开分镜时定的（brief.long），要的长度也确实超过短片 */
export const isLongBrief = (b: { brief: { long?: boolean; seconds?: number } }): boolean => Boolean(b.brief.long) && wantsParts(b.brief.seconds);

/** 长片按多长写（秒）：要的长度，最多 LONG_SECONDS */
export const longSeconds = (b: { brief: { seconds?: number } }): number => Math.min(b.brief.seconds ?? LONG_SECONDS, LONG_SECONDS);

/** 长片里还没有镜头的段（还没写、没写成、被删光了）；短片没有 */
export function missingParts(b: Pick<Storyboard, "parts" | "shots">): Part[] {
  if (!b.parts.length) return [];
  return partsOf(b).filter((g) => !g.shots.length).map((g) => g.part!);
}

/** 一组镜头：长片的一段（part），短片整条一组（part 为 null） */
export interface PartGroup {
  part: Part | null;
  /** 第几段（0 起；短片 0） */
  index: number;
  shots: Shot[];
  /** 这一组的第一镜在整条里是第几镜（0 起；这一段还没有镜头时是下一段开始的地方） */
  from: number;
}

/**
 * 按段分好的镜头。短片一组。长片每段一组，没有镜头的段也在（还没写、没写成、删光了），按 parts 的顺序；
 * 镜头的 partId 认不出（手加的、段被删了）时跟着前一镜的段，第一镜认不出就算第一段。
 */
export function partsOf(b: Pick<Storyboard, "parts" | "shots">): PartGroup[] {
  if (!b.parts.length) return [{ part: null, index: 0, shots: [...b.shots], from: 0 }];
  const known = new Set(b.parts.map((p) => p.id));
  const by = new Map<string, Shot[]>(b.parts.map((p) => [p.id, []]));
  let last = b.parts[0]!.id;
  for (const s of b.shots) {
    const id = s.partId && known.has(s.partId) ? s.partId : last;
    by.get(id)!.push(s);
    last = id;
  }
  let from = 0;
  return b.parts.map((part, index) => {
    const shots = by.get(part.id)!;
    const g = { part, index, shots, from };
    from += shots.length;
    return g;
  });
}

/** 这一镜在哪一段（短片、找不到这一镜：null） */
export function partOfShot(b: Pick<Storyboard, "parts" | "shots">, shotId: string): PartGroup | null {
  if (!b.parts.length) return null;
  return partsOf(b).find((g) => g.shots.some((s) => s.id === shotId)) ?? null;
}

/** 一组镜头估的长度（秒，按字数估的，成片时按小节定准） */
export const partSeconds = (shots: readonly Pick<Shot, "seconds">[]): number => Math.round(shots.reduce((t, s) => t + s.seconds, 0) * 10) / 10;

/** 一段做到哪了：几镜、几张示意图出好了、几镜动画做好了、几镜在做 */
export interface PartProgress { shots: number; stills: number; clips: number; working: number }
export function partProgress(shots: readonly Shot[]): PartProgress {
  return {
    shots: shots.length,
    stills: shots.filter((s) => s.frame.status === "ok").length,
    clips: shots.filter((s) => s.clip.status === "ok" && !s.stale.includes("clip")).length,
    working: shots.filter((s) => s.frame.status === "working" || s.clip.status === "working").length,
  };
}

/** 一段第一镜画面上写的段名：「02 / 解决方案」 */
export const partLabel = (index: number, p: Pick<Part, "title">): string => `${String(index + 1).padStart(2, "0")} / ${p.title}`;

/**
 * 写好（或改好）的一段放回整条：这一段原来的镜头换成这些（都带上这一段的 partId），别的段一镜不动，按段的顺序排。
 * 段不在大纲里就原样返回。
 */
export function withPartShots(b: Pick<Storyboard, "parts" | "shots">, partId: string, shots: readonly Shot[]): Shot[] {
  if (!b.parts.some((p) => p.id === partId)) return [...b.shots];
  return partsOf(b).flatMap((g) => (g.part!.id === partId ? shots.map((s) => ({ ...s, partId })) : g.shots));
}

/** 长片的总长（大纲的长度加起来，秒） */
export const outlineSeconds = (parts: readonly Pick<Part, "seconds">[]): number => parts.reduce((t, p) => t + p.seconds, 0);

/** 给 AI 看的全片大纲：段数，每段多长、讲清什么、记住哪句 */
export const outlineText = (parts: readonly Pick<Part, "title" | "seconds" | "goal" | "takeaway">[]): string =>
  `这是一条分 ${parts.length} 段的长片，全片大纲：\n${parts.map((p, i) => `${i + 1}. ${p.title}（约 ${p.seconds} 秒）：${p.goal}${p.takeaway ? `｜记住：${p.takeaway}` : ""}`).join("\n")}`;

/** 每镜算在哪一段：没带 partId 的跟着前一镜（手加的镜头）；短片都是 undefined */
export const partIdsOf = (shots: ReadonlyArray<Pick<Shot, "partId">>): Array<string | undefined> =>
  shots.reduce<Array<string | undefined>>((acc, s) => [...acc, s.partId ?? acc[acc.length - 1]], []);

/** 长片第一段以后，每段第一镜的配乐最多这么满：段和段之间音乐先落下来，再往这一段的落点走 */
export const PART_START_ENERGY = 0.4;

/**
 * 长片成品配乐的强度，每镜一个（给 barEnergy）。还是一段整片的音乐，按段起落：第一段以后每段第一镜压到
 * PART_START_ENERGY（本来就不高的照旧），每段的落点那一镜（没标落点就是最后一镜）是这一段最满的。
 * 全片第一镜是开头的钩子，照 AI 写的。没有段（短片）全照 AI 写的。
 */
export function partEnergy(shots: ReadonlyArray<{ partId?: string; energy: number; landing: boolean }>): number[] {
  const e = shots.map((s) => s.energy);
  if (!shots.some((s) => s.partId)) return e;
  // runs of shots of the same part: [first, last]
  const runs = shots.reduce<Array<[number, number]>>((acc, s, i) => (i > 0 && s.partId === shots[i - 1]!.partId ? [...acc.slice(0, -1), [acc.at(-1)![0], i]] : [...acc, [i, i]]), []);
  return runs.reduce((acc, [from, to], k) => {
    const top = Math.max(...e.slice(from, to + 1));
    const marked = shots.slice(from, to + 1).map((s) => s.landing).lastIndexOf(true);
    const land = from + (marked >= 0 ? marked : to - from);
    return acc.map((x, i) => (i === land ? top : k > 0 && i === from ? Math.min(x, PART_START_ENERGY) : x));
  }, e);
}
