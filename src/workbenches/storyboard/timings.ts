import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { workbenchDir } from "../../server/workbenches.ts";

/**
 * 「大约要等多久」：按这台电脑最近几次实际用时估（说完一句话，等方向那一屏要说清大约多久）。
 * 每一步留最近 8 次（秒），存在分镜工作台的目录里；没有记录时按默认的范围。
 */

export type TimedStep = "directions" | "choose" | "shot-low" | "shot-fine";

/** 等多久（秒）：最少到最多 */
export interface Expect { lo: number; hi: number }

/**
 * 没有记录时：出方向、按方向写分镜一般 1–3 分钟；一镜的动画，低思考（单做、重做）约 3–5 分钟，默认思考约 6–12 分钟
 * （代码动画会话 11-12 同一镜对比：默认约 11 分钟、低思考约 3.4 分钟）
 */
const DEFAULT: Record<TimedStep, Expect> = { directions: { lo: 60, hi: 180 }, choose: { lo: 60, hi: 180 }, "shot-low": { lo: 150, hi: 300 }, "shot-fine": { lo: 360, hi: 720 } };
const KEEP = 8;

const FILE = () => join(workbenchDir("storyboard"), "timings.json");
let cache: Partial<Record<TimedStep, number[]>> | null = null;

async function load(): Promise<Partial<Record<TimedStep, number[]>>> {
  if (cache) return cache;
  try {
    cache = existsSync(FILE()) ? (JSON.parse(await readFile(FILE(), "utf8")) as Partial<Record<TimedStep, number[]>>) : {};
  } catch (e) {
    console.warn("storyboard: the timings could not be read", e);
    cache = {};
  }
  return cache;
}

/** 记下一次实际用时（只记做成了的） */
export async function recordTiming(step: TimedStep, seconds: number): Promise<void> {
  // under a second is nothing that was really made (a cache, a test's stand-in): it would make every later estimate say 1 minute
  if (!(seconds >= 1)) return;
  const all = await load();
  cache = { ...all, [step]: [...(all[step] ?? []), Math.round(seconds)].slice(-KEEP) };
  try {
    await mkdir(workbenchDir("storyboard"), { recursive: true });
    await writeFile(FILE(), JSON.stringify(cache));
  } catch (e) {
    console.warn("storyboard: the timings could not be written", e);
  }
}

/** 按最近几次估：最快到最慢，各往外留一点（四舍五入到分钟时不至于说少了） */
export function expectFrom(seen: readonly number[] | undefined, fallback: Expect): Expect {
  if (!seen?.length) return fallback;
  const lo = Math.min(...seen);
  const hi = Math.max(...seen);
  return { lo: Math.max(30, Math.round(lo * 0.9)), hi: Math.max(60, Math.round(hi * 1.1)) };
}

export async function expectOf(step: TimedStep): Promise<Expect> {
  return expectFrom((await load())[step], DEFAULT[step]);
}

/** 测试用：换了数据目录时清掉读过的 */
export function forgetTimings(): void {
  cache = null;
}
