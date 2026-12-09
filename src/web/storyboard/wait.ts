import { WRITE_RETRYING } from "../../core/storyboard/tasks.ts";
import type { Expect } from "./api.ts";

/**
 * 等 AI 时那一行字（说完一句话那一屏太空，要让人知道现在在做什么、大约要等多久）。
 * 过程折叠成一行；比平时久很多时才改口，给「重新想」。纯函数，有测试。
 */

/** 还没有记录时：出方向、写分镜一般 1–3 分钟 */
const USUAL: Expect = { lo: 60, hi: 180 };

/** 「大约 1–3 分钟」「大约 2 分钟」「大约不到 1 分钟」 */
export function aboutText(e: Expect): string {
  if (e.hi < 60) return "大约不到 1 分钟";
  const lo = Math.max(1, Math.round(e.lo / 60));
  const hi = Math.max(lo, Math.ceil(e.hi / 60));
  return lo === hi ? `大约 ${lo} 分钟` : `大约 ${lo}–${hi} 分钟`;
}

/** 比估的最长还久一半以上（至少多一分钟）才算「久了」 */
const lateAfter = (e: Expect): number => Math.max(e.hi * 1.5, e.hi + 60);

/**
 * 「正在想 3 个方向 · 大约 1–3 分钟」，过了一分钟后面加「· 已经 2 分钟」；久了改成「比平时久了点 · 已经 6 分钟」。
 * since 不知道（分镜还没开）时不写已经多久。retrying：本机 AI 没有动静、正在自动重来，说的就是这个，
 * 不算「久了」（已经在重来了，不再给「重新想」）。
 */
export function waitLine(what: string, o: { since?: string; expect?: Expect; at?: number; retrying?: boolean } = {}): { text: string; late: boolean } {
  const e = o.expect ?? USUAL;
  const took = o.since ? Math.max(0, ((o.at ?? Date.now()) - Date.parse(o.since)) / 1000) : 0;
  const minutes = Math.floor(took / 60);
  if (o.retrying) return { text: `${WRITE_RETRYING}${took >= 60 ? ` · 已经 ${minutes} 分钟` : ""}`, late: false };
  if (o.since && took > lateAfter(e)) return { text: `比平时久了点 · 已经 ${minutes} 分钟`, late: true };
  return { text: `${what} · ${aboutText(e)}${took >= 60 ? ` · 已经 ${minutes} 分钟` : ""}`, late: false };
}
