import { readCanvas } from "../../core/canvas/model.ts";
import type { Services } from "../services.ts";
import { fromWindow } from "../window-gate.ts";
import { assetsOf, isPaid, refsOf, type CanvasGenAsk } from "./ask.ts";
import { CanvasGenRefused, paidItem } from "./paid.ts";

export type AskQuote =
  | { total: 0; tokenOnly: true }
  | { total: number | null; model: string; modelName: string; maxRefs: number; refs: number; assets: string[]; notes: string[]; error?: string; /** 花钱只能在 应用窗口里点（和生成台 limits.windowOnly 同一个意思） */ windowOnly: boolean }
  | { error: string; code?: string };

/** 生成栏上的价钱（免费，不花积分）：生成栏和 AI 的 canvas_propose 共用 */
export async function quoteAsk(services: Services, pid: string, ask: CanvasGenAsk): Promise<AskQuote> {
  if (!isPaid(ask.kind)) return { total: 0, tokenOnly: true };
  try {
    const project = await services.store.get(pid);
    const refs = refsOf(readCanvas(project.canvas), project, ask.refs, ask.kind);
    const assets = assetsOf(project, ask.anchors);
    const images = [...new Set([...refs.images, ...(ask.kind === "image" ? assets.images : ask.kind === "video" && !refs.images.length ? assets.images.slice(0, 1) : [])])];
    const q = await paidItem(project, services.store.projectDir(pid), ask, images, false);
    return { total: q.total, model: q.item.model, modelName: q.modelName, maxRefs: q.maxRefs, refs: images.length, assets: assets.used.map((a) => a.name), notes: q.notes, windowOnly: !fromWindow(undefined), ...(q.item.estimateError ? { error: q.item.estimateError } : {}) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e), ...(e instanceof CanvasGenRefused ? { code: e.code } : {}) };
  }
}
