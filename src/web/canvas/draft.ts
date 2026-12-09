import { CanvasDraft, genCardSize, placeGroup, type CanvasItem, type CanvasKind, type ProjectCanvas } from "../../core/canvas/model.ts";
import type { CanvasGenAskInput } from "../../server/canvas/ask.ts";
import { newId } from "./place.ts";
import { t } from "../../core/i18n/index.ts";

/**
 * 占位卡（照 TapNow）：加号菜单里选了一种（或空白处新建、Tab、重做），先在画布上放一张占位卡，
 * 生成框挂在它旁边。卡上记着生成框里的东西（core/canvas/model.ts CanvasDraft），关掉生成框卡留着，再点回来都在；
 * 点了发送，服务端拿这张卡来用，变成「生成中」。
 */

export type GenKind = Exclude<CanvasKind, "audio">;

/** 一张新的占位卡：有参考就放在参考右边，没有就放在 at（空白处点的那个点），都不压到别的卡 */
export function newDraftCard(canvas: ProjectCanvas, kind: GenKind, refs: readonly string[], at: string, opts: { point?: { x: number; y: number }; prompt?: string } = {}): CanvasItem {
  const draft = CanvasDraft.parse({ prompt: opts.prompt ?? "" });
  const size = genCardSize(kind, draft.aspect);
  const [rect] = placeGroup(canvas, refs, [size], opts.point);
  return { id: newId(canvas), kind, ...rect!, x: Math.round(rect!.x), y: Math.round(rect!.y), from: [...refs], by: "user", at, draft };
}

/** 占位卡要发出去的那一次请求（和卡上记的一样：服务端会校对） */
export function draftAsk(card: CanvasItem): CanvasGenAskInput {
  const d = card.draft!;
  return {
    kind: card.kind as GenKind, refs: card.from, anchors: d.anchors, prompt: d.prompt.trim() || t("canvas.notWritten"), count: d.count, aspect: d.aspect, seconds: d.seconds,
    ...(d.model ? { model: d.model } : {}), draft: card.id,
  };
}

/** a kind's name in the interface language */
export const kindName = (k: GenKind): string => t(`canvas.kind.${k}`);
