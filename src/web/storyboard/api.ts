import type { Shot, Sound, Stage, Storyboard } from "../../core/storyboard/model.ts";
import type { Job } from "../lib/api.ts";

/**
 * 剪辑台分镜看法的接口客户端：一个项目一份分镜，都按项目 id（/api/projects/:pid/storyboard/…）。
 * 三步：一句话开始、选方向、说一句改（走左边的对话）、出片、换声音。
 */

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, { method, headers: { "x-aicut-client": "1", ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const data = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok || data.error) throw new Error(data.error ?? `请求失败（${r.status}）`);
  return data as T;
}

/** 服务给的分镜：数据本身，加上现在在哪一步、估的长度、反差和落点、正在跑的任务 */
export type BoardView = Storyboard & {
  stage: Stage; seconds: number; turn: number; landing: number; running: boolean;
  writingJob?: string; filmJob?: string; stillsJob?: string; samplingJob?: string;
  /** 正在单独做动画的镜头（点了「先做这一镜的动画」） */
  animating?: string[];
  /** AI 正在写的是什么（出方向 / 按某个方向写分镜 / 按一句话改），按方向写时是哪一个（0 起） */
  writingFor?: "directions" | "choose" | "ask"; choosing?: number;
  /** 做动画时：每镜在第几轮、在干什么、从什么时候开始；全片几镜做好、大约还要几秒 */
  now?: Record<string, ShotNow>;
  pace?: { done: number; total: number; working: number; etaSeconds: number; perShot: number; measured: boolean };
  /** 做一镜动画大约几秒（按钮旁边写大约多久） */
  perShot: number;
  /** 挂着的示意图不是按现在的样子出的（改了还没重出） */
  staleStills?: string[];
  /** 换了转场、声音以后那次导出没导出好（没在导出时才有）：成片卡上放的还是换之前那一份，text 是那一句 */
  unexported?: { what: "转场" | "声音"; at: string; text: string };
  /** AI 正在写的那件事什么时候开始的，按最近几次估大约要多久（秒） */
  writingSince?: string;
  expect?: Expect;
  /** 一镜的动画大约要多久（秒）：low 单做、重做；fine 用更细的再做一次 */
  expectShot: { low: Expect; fine: Expect };
  /** 单独做动画的这一批做到哪了 */
  singles?: { shots: number[]; done: number; total: number; etaSeconds: number; say: string };
  /** 时间线上已经手放了这条分镜的几镜（生成成品前先问） */
  onTimeline?: { shots: number; total: number; captions: number; music: boolean };
  /** 时间线上另一条片子（不是这条分镜做的画面）：几段、到第几秒（看法上写一句，生成成品前先问换掉还是取消） */
  elsewhere?: { pictures: number; seconds: number };
  /** 用户自己定的画幅（卡上不用再标横竖屏）；自动时没有 */
  aspectFixed?: "9:16" | "16:9" | "1:1";
};
/** 大约要等多久（秒）：最少到最多 */
export interface Expect { lo: number; hi: number }
export interface ShotNow { since: string; round?: number; of?: number; step?: "write" | "sample" | "review" | "fix" | "render" | "hook" }
export type ShotPatch = Partial<Pick<Shot, "picture" | "narration" | "lines">>;

const at = (pid: string, path = "") => `/api/projects/${encodeURIComponent(pid)}/storyboard${path}`;

export const sbApi = {
  /** 没有分镜时带上出方向一般要多久 */
  get: (pid: string) => req<{ storyboard: BoardView | null; expect?: Expect }>("GET", at(pid)),
  /** 重新想：停下这次在写的，同一件事再来一次 */
  retry: (pid: string) => req<{ job: Job }>("POST", at(pid, "/retry")),
  start: (pid: string, topic: string) => req<{ job: Job }>("POST", at(pid, "/start"), { topic }),
  directions: (pid: string, o: { more?: boolean; ask?: string } = {}) => req<{ job: Job }>("POST", at(pid, "/directions"), o),
  /** replace：换方向会丢掉画好的镜头，用户已经点头；batch：之前的一批（0 是最近那批） */
  choose: (pid: string, index: number, replace = false, batch?: number) => req<{ job: Job }>("POST", at(pid, "/choose"), { index, ...(replace ? { replace } : {}), ...(batch !== undefined ? { batch } : {}) }),
  shot: (pid: string, shotId: string, patch: ShotPatch) => req<{ board: Storyboard }>("PATCH", at(pid, `/shots/${shotId}`), patch),
  /** placed：时间线上已经手放了镜头时，在它们上面补（keep）还是另起重排（fresh）；others：时间线上另一条片子，用户说换掉 */
  film: (pid: string, placed?: "keep" | "fresh", others?: "replace") => req<{ job: Job }>("POST", at(pid, "/film"), { ...(placed ? { placed } : {}), ...(others ? { others } : {}) }),
  /** 先做这一镜的动画 */
  animate: (pid: string, shotId: string, o: { fine?: boolean } = {}) => req<{ job: Job }>("POST", at(pid, `/shots/${shotId}/animate`), o),
  sound: (pid: string, sound: Sound) => req<{ job?: Job; sound: Sound }>("POST", at(pid, "/sound"), { sound }),
  /** 换回之前那一版分镜（k：versions 里第几个，0 是最近那版） */
  restoreVersion: (pid: string, k: number) => req<{ board: Storyboard }>("POST", at(pid, `/versions/${k}/restore`)),
  /** 成片卡上的「重试」：换了转场、声音以后那次导出没导出好，按时间线现在的样子再导出 */
  reexport: (pid: string) => req<{ job: Job }>("POST", at(pid, "/reexport")),
  /** 镜头之间的转场：fade 叠化 / dip-black 闪黑 / blur 模糊 / cut 硬切 */
  transition: (pid: string, transition: string) => req<{ job?: Job; transition: string }>("POST", at(pid, "/transition"), { transition }),
  /** 停下：给了 shotId 只停这一镜的动画 */
  stop: (pid: string, shotId?: string) => req<{ stopped: boolean }>("POST", at(pid, "/stop"), shotId ? { shotId } : {}),
};

/** 最近一次导出的成片（v 换了就重新取） */
export const filmUrl = (pid: string, v = "") => `${at(pid, "/video")}${v ? `?v=${encodeURIComponent(v)}` : ""}`;
