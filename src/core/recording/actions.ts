import { z } from "zod";

/**
 * 「照脚本录网页」的脚本：一串带时间（秒）的动作。录制器在虚拟时钟走到 at 的那一帧做这件事。
 * go / next / prev 是翻页：页面是网页 PPT（有 Deck 接口）时调它的接口，别的页面退回按方向键。
 */

const At = z.number().min(0).max(6 * 3600).describe("在第几秒做（从录制开始算）");
const Selector = z.string().min(1).max(300).describe("CSS 选择器");

export const PageAction = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("go"), at: At, page: z.number().int().min(1).max(2000).describe("第几页（从 1 数）"), step: z.number().int().min(0).max(200).optional().describe("这一页的第几步（0 = 刚翻到）") }),
  z.object({ kind: z.literal("next"), at: At }),
  z.object({ kind: z.literal("prev"), at: At }),
  z.object({ kind: z.literal("click"), at: At, selector: Selector }),
  z.object({ kind: z.literal("scroll"), at: At, selector: Selector.optional(), y: z.number().min(0).max(1e6).optional().describe("滚到页面的第几像素") }),
  z.object({ kind: z.literal("key"), at: At, key: z.enum(["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "Space", "Enter", "PageDown", "PageUp", "Home", "End"]) }),
]);
export type PageAction = z.infer<typeof PageAction>;

/** 页面窗口有多大、录多少帧 */
export const RecordSize = z.object({
  width: z.number().int().min(320).max(3840).default(1920),
  height: z.number().int().min(240).max(2160).default(1080),
  fps: z.number().int().min(10).max(60).default(30),
});
export type RecordSize = z.infer<typeof RecordSize>;

/** 按时间排好；同一时刻的保留原来的先后 */
export function sortActions(actions: readonly PageAction[]): PageAction[] {
  return actions.map((a, i) => ({ a, i })).sort((x, y) => x.a.at - y.a.at || x.i - y.i).map((x) => x.a);
}

/** 动作在第几帧做：落在两帧之间的，算到后一帧（不会比写的时间早） */
export function actionFrame(at: number, fps: number): number {
  return Math.ceil(at * fps - 1e-6);
}

/** 一段录制里的一段：frames 是逐帧算出来的，hold 是画面没在动、用最后一帧定格 */
export interface Span {
  kind: "frames" | "hold";
  /** 第一帧（含） */
  from: number;
  /** 最后一帧之后那一帧（不含） */
  to: number;
}

/** 总帧数对不上、段之间有缝或重叠就报错（录制器交回来的结果要先过这一关再拼接） */
export function checkSpans(spans: readonly Span[], total: number): string | null {
  let at = 0;
  for (const s of spans) {
    if (s.from !== at) return `第 ${at} 帧处不连续（下一段从 ${s.from} 开始）`;
    if (s.to <= s.from) return `空段：${s.from}–${s.to}`;
    at = s.to;
  }
  return at === total ? null : `一共 ${at} 帧，应为 ${total}`;
}

/** 把相邻的同类段并起来（定格接定格是同一张图时由录制器保证不会出现，这里只并逐帧段） */
export function mergeSpans(spans: readonly Span[]): Span[] {
  const out: Span[] = [];
  for (const s of spans) {
    const last = out[out.length - 1];
    if (last && last.kind === "frames" && s.kind === "frames" && last.to === s.from) out[out.length - 1] = { ...last, to: s.to };
    else out.push({ ...s });
  }
  return out;
}
