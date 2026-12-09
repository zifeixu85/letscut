import type { Asset } from "../../core/model.ts";
import { ITEM_GAP_Y, type CanvasItem, type ProjectCanvas } from "../../core/canvas/model.ts";

/** 画布界面用的纯函数：新卡多大、放哪，挪动并成一步的键。和 React 无关，单测在 tests/canvas-web.test.ts。 */

export { CARD_W, kindOfAsset, sizeOfAsset } from "../../core/canvas/auto.ts";
import { CARD_W, kindOfAsset, sizeOfAsset } from "../../core/canvas/auto.ts";
import { t } from "../../core/i18n/index.ts";
export const TEXT_W = 240;
export const TEXT_H = 88;

/** 新卡的 id：短、在这张画布里不重 */
export function newId(canvas: ProjectCanvas, prefix = "c"): string {
  for (;;) {
    const id = `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
    if (!(id in canvas.items) && !(id in canvas.groups)) return id;
  }
}

/**
 * 拖进来、传上来的素材放成一排：从落点开始往右排，隔 24；一排放不下 6 张就换行。
 * 已经在画布上的素材不再放第二张。
 */
export function cardsForAssets(canvas: ProjectCanvas, assets: ReadonlyArray<Pick<Asset, "id" | "kind" | "width" | "height" | "name">>, at: { x: number; y: number }, now: string): CanvasItem[] {
  const onCanvas = new Set(Object.values(canvas.items).map((i) => i.media).filter(Boolean));
  const out: CanvasItem[] = [];
  let x = at.x;
  let y = at.y;
  let rowH = 0;
  let taken: ProjectCanvas = canvas;
  for (const a of assets) {
    if (onCanvas.has(a.id)) continue;
    const { w, h } = sizeOfAsset(a);
    if (out.length && out.length % 6 === 0) {
      x = at.x;
      y += rowH + ITEM_GAP_Y;
      rowH = 0;
    }
    const id = newId(taken);
    const item: CanvasItem = { id, kind: kindOfAsset(a), x, y, w, h, media: a.id, from: [], by: "user", at: now };
    out.push(item);
    taken = { ...taken, items: { ...taken.items, [id]: item } };
    // room for the plus button between two cards (it sits just right of each card)
    x += w + 48;
    rowH = Math.max(rowH, h);
  }
  return out;
}

/** 挪完停多久，下一次挪就算新的一步（毫秒） */
export const MOVE_BURST_MS = 20_000;

/**
 * 连着挪的几下用同一个 merge 键（store.edit 的 meta.merge），撤销一次退回这一串挪动之前；
 * 停 20 秒，或者中间做了别的（reset），就换一串。
 */
export class MoveBurst {
  private key = "";
  private last = 0;
  constructor(private readonly clock: () => number = Date.now) {}
  next(): string {
    const t = this.clock();
    if (!this.key || t - this.last > MOVE_BURST_MS) this.key = `canvas-move:${Math.random().toString(36).slice(2, 10)}`;
    this.last = t;
    return this.key;
  }
  reset(): void {
    this.key = "";
  }
}

/** 卡片下面那行字：名字 · 来路 */
export function captionOf(item: CanvasItem, assetName: string | undefined): { name: string; origin: string } {
  const name = item.kind === "text" ? t("canvas.textKind") : item.text?.trim() || assetName || t("canvas.mediaName");
  const origin = item.by === "ai" ? t("canvas.aiMade") : item.media ? t("canvas.youAdded") : "";
  return { name, origin };
}

/** 看到哪、缩放多少只记在本机（每个项目一份），不进项目、不进撤销 */
export interface Viewport { x: number; y: number; zoom: number }
const vpKey = (pid: string): string => `aicut-canvas-viewport:${pid}`;

export function loadViewport(pid: string): Viewport | null {
  try {
    const raw = localStorage.getItem(vpKey(pid));
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<Viewport>;
    return typeof v.x === "number" && typeof v.y === "number" && typeof v.zoom === "number" ? { x: v.x, y: v.y, zoom: v.zoom } : null;
  } catch {
    return null;
  }
}

export function saveViewport(pid: string, v: Viewport): void {
  try { localStorage.setItem(vpKey(pid), JSON.stringify(v)); } catch { /* storage blocked: start fitted next time */ }
}
