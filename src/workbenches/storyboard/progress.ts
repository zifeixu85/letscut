import type { Storyboard } from "../../core/storyboard/model.ts";

/**
 * 画面做到哪了（等了很久一张画面都没出来时，界面上要看得出在生成）。每镜在第几轮、在干什么、做了多久，
 * 全片几镜做好、大约还要多久。只记在内存里：每一下都写进项目会挤满撤销记录；App 关了也就没在做了。
 */

/** 同时画几镜（瓶颈是本机 AI 调用，代码动画会话也建议 3） */
export const SHOTS_AT_ONCE = 3;

/** 几件事同时做 size 件，做完一件接下一件（每镜的动画、示意图） */
export async function pool<T>(items: readonly T[], size: number, fn: (x: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => {
    for (let x = queue.shift(); x !== undefined; x = queue.shift()) await fn(x);
  }));
}
/** 这次还没有做完的镜头可参照时，一镜按多久估（改两轮就出片：写、出小样、检查、改，约 6 分钟） */
export const SHOT_GUESS_S = 6 * 60;

export type ShotStep = "write" | "sample" | "review" | "fix" | "render" | "hook";

/** 每一步给人看的说法（和分镜页卡片上的一样） */
export const STEP_NAME: Record<ShotStep, string> = { write: "写画面", sample: "出小样", review: "自己检查", fix: "改问题", render: "渲成片", hook: "查开头 3 秒" };

/** 多久，给人看的：不到 1 分钟、4 分钟 */
export const minutesSay = (seconds: number): string => (seconds < 60 ? "不到 1 分钟" : `${Math.round(seconds / 60)} 分钟`);

/** 一镜现在怎样：什么时候开始的、第几轮（共几轮）、在干什么 */
export interface ShotNow { since: string; round?: number; of?: number; step?: ShotStep }

/** 全片：几镜做好、几镜在做、大约还要几秒；measured：按这次做完的镜头估的（否则按 SHOT_GUESS_S） */
export interface Pace { done: number; total: number; working: number; etaSeconds: number; perShot: number; measured: boolean }

const shots = new Map<string, Map<string, ShotNow>>();
const took = new Map<string, number[]>();

export function shotStarted(boardId: string, shotId: string, at = Date.now()): void {
  const m = shots.get(boardId) ?? new Map<string, ShotNow>();
  m.set(shotId, { since: new Date(at).toISOString() });
  shots.set(boardId, m);
}

export function shotStage(boardId: string, shotId: string, stage: { round: number; of: number; step: ShotStep } | undefined): void {
  const s = shots.get(boardId)?.get(shotId);
  if (s && stage) shots.get(boardId)!.set(shotId, { ...s, round: stage.round, of: stage.of, step: stage.step });
}

/** 这一镜不做了：做出来了（made）就记下用了多久，给后面的镜头估时间 */
export function shotEnded(boardId: string, shotId: string, made: boolean, at = Date.now()): void {
  const s = shots.get(boardId)?.get(shotId);
  shots.get(boardId)?.delete(shotId);
  if (!s || !made) return;
  took.set(boardId, [...(took.get(boardId) ?? []), (at - Date.parse(s.since)) / 1000].slice(-12));
}

export function shotsNow(boardId: string): Record<string, ShotNow> {
  return Object.fromEntries(shots.get(boardId) ?? []);
}

/** 一镜的动画做好了吗（有动画、不用重做） */
export const clipMade = (s: Storyboard["shots"][number]): boolean => Boolean(s.clip.assetId) && s.clip.status === "ok" && !s.stale.includes("clip");

/**
 * 全片的进度：在做的每镜还要（估的一镜 − 已经做了的，至少 1 分钟），排着的每镜一整镜，3 路分着做；
 * 不会比在做的里最慢那一镜还快。
 */
export function paceOf(b: Pick<Storyboard, "id" | "shots">, at = Date.now()): Pace {
  const now = shotsNow(b.id);
  const total = b.shots.length;
  const done = b.shots.filter(clipMade).length;
  const working = b.shots.filter((s) => now[s.id]).length;
  const queued = Math.max(0, total - done - working);
  const seen = took.get(b.id) ?? [];
  const perShot = seen.length ? seen.reduce((t, x) => t + x, 0) / seen.length : SHOT_GUESS_S;
  const left = Object.values(now).map((s) => Math.max(60, perShot - (at - Date.parse(s.since)) / 1000));
  const work = left.reduce((t, x) => t + x, 0) + queued * perShot;
  const etaSeconds = total - done === 0 ? 0 : Math.round(Math.max(Math.max(0, ...left), work / SHOTS_AT_ONCE));
  return { done, total, working, etaSeconds, perShot: Math.round(perShot), measured: seen.length > 0 };
}
