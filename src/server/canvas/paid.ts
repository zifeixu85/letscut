import { nanoid } from "nanoid";
import { fitParams, FINAL_VIDEO, IMAGE_DEFAULT } from "../../core/generate/models.ts";
import { checkSpend, round2, type GenFrame, type GenItem, type GenPlan } from "../../core/generate/plan.ts";
import { maxReferences } from "../../core/generate/storyboard.ts";
import type { Project } from "../../core/model.ts";
import { approve, GenerationConflict } from "../generate/approve.ts";
import type { GenerationCenter } from "../generate/center.ts";
import { estimateCredits, generationModels, saveFrame, spentToday } from "../generate/client.ts";
import { readSettings } from "../services.ts";
import type { CanvasGenAsk } from "./ask.ts";

/**
 * 画布上花积分的生成（图片、视频）：照 reroll 的做法，用户点了带价钱的发送键，就是在窗口里确认——
 * 建一张卡、按按钮上的价钱批准，一步做完；价钱变了、超了上限就不做，也不留卡。
 * 图片：选中的图片都当参考（最多按模型来）。视频：第一张是首帧，第二张是尾帧（视频接口只收首尾帧）。
 */

export class CanvasGenRefused extends Error {
  constructor(message: string, readonly code: string, readonly total?: number) { super(message); }
}

export interface PaidQuote {
  item: GenItem;
  /** 这次一共多少积分（一个的价钱 × 出几个）；估不出是 null */
  total: number | null;
  modelName: string;
  /** 这个模型最多吃几张参考 */
  maxRefs: number;
  notes: string[];
}

const pathOf = (p: Project, id: string): string => p.assets.find((a) => a.id === id)!.path;
/** 报价时的参考图只占个数，不写文件 */
const COUNT_ONLY: GenFrame = { file: "" };

/** 做出要生成的那一项，带上价钱（免费，不花积分）。只报价（save: false）时不存参考图，只数张数 */
export async function paidItem(project: Project, projectDir: string, ask: CanvasGenAsk, images: readonly string[], save = true): Promise<PaidQuote> {
  const catalog = await generationModels();
  const kind = ask.kind === "video" ? "video" : "image";
  const shelf = catalog[kind];
  if (!shelf.enabled) throw new CanvasGenRefused(kind === "video" ? "这个账号还没开通 AI 视频" : "这个账号还没开通 AI 图片", "off");
  const model = ask.model && shelf.models.some((m) => m.key === ask.model) ? ask.model : (kind === "video" ? (shelf.models.some((m) => m.key === FINAL_VIDEO.model) ? FINAL_VIDEO.model : shelf.default) : shelf.default) ?? kind;
  const info = shelf.models.find((m) => m.key === model);
  const notes: string[] = [];
  let first: GenFrame | undefined;
  let last: GenFrame | undefined;
  const references: GenFrame[] = [];
  const maxRefs = kind === "video" ? 2 : maxReferences(model);
  if (kind === "video") {
    const frame = (id: string): Promise<GenFrame> => (save ? saveFrame(project, pathOf(project, id), projectDir) : Promise.resolve(COUNT_ONLY));
    if (images[0]) first = await frame(images[0]);
    if (images[1]) last = await frame(images[1]);
    if (info?.modes && first && !info.modes.includes("image")) throw new CanvasGenRefused(`${info.name} 不能从图片生视频，换一个模型`, "model");
  } else {
    for (const id of images.slice(0, maxRefs)) references.push(save ? await saveFrame(project, pathOf(project, id), projectDir) : COUNT_ONLY);
    if (images.length > maxRefs) notes.push(`${info?.name ?? model} 最多 ${maxRefs} 张参考，多的 ${images.length - maxRefs} 张没用上`);
  }
  const want = kind === "video" ? { duration: ask.seconds, aspect_ratio: ask.aspect, audio: false } : { size: ask.aspect, resolution: IMAGE_DEFAULT.resolution, quality: IMAGE_DEFAULT.quality };
  const fit = fitParams(info, kind, want, project.settings, "final");
  notes.push(...fit.notes);
  const item: GenItem = {
    id: `gi_${nanoid(8)}`, label: `画布：${ask.prompt.slice(0, 24)}`, kind, prompt: ask.prompt, model, params: fit.params, takes: ask.count, credits: null, status: "pending", results: [],
    ...(first ? { first } : {}), ...(last ? { last } : {}), ...(references.length ? { references } : {}), ...(notes.length ? { notes } : {}),
  };
  try {
    item.credits = await estimateCredits(kind, model, item.params, { first: Boolean(first), last: Boolean(last), references: references.length, promptChars: item.prompt.length });
  } catch (e) {
    item.estimateError = e instanceof Error ? e.message : String(e);
  }
  return { item, total: item.credits === null ? null : round2(item.credits * item.takes), modelName: info?.name ?? model, maxRefs, notes };
}

/** 用户点了带价钱的发送键：按这个价钱建卡并批准。价钱变了、超了上限都不做，也不留卡 */
export async function createAndApprove(c: GenerationCenter, projectId: string, quote: PaidQuote, expectTotal: number | undefined): Promise<GenPlan> {
  const { item, total } = quote;
  if (total === null) throw new CanvasGenRefused(`估不出价格：${item.estimateError ?? "平台没回应"}`, "unpriced");
  if (expectTotal === undefined || Math.abs(total - expectTotal) > 0.005) throw new CanvasGenRefused(`价格变了：现在要 ${total} 积分（按钮上是 ${round2(expectTotal ?? 0)}）。看一下新价格再点`, "price_changed", total);
  const s = await readSettings();
  const limit = checkSpend(total, { perCard: s.generationMaxPerCall, perDay: s.generationMaxPerDay, spentToday: await spentToday() });
  if (!limit.ok) throw new CanvasGenRefused(limit.message, limit.code, total);
  const plan = await c.create({ id: `gp_${nanoid(10)}`, projectId, title: item.label, createdAt: new Date().toISOString(), by: "user", surface: "app", items: [item], approvals: [] });
  try {
    return await approve(c, projectId, plan.id, { items: [{ id: item.id, credits: item.credits! }], expectTotal: total }, "user");
  } catch (e) {
    await c.discard(projectId, plan.id);
    if (e instanceof GenerationConflict) throw new CanvasGenRefused(e.message, e.code, total);
    throw e;
  }
}

/** 等这一项的每个版本做完或做不成（最多等 30 分钟），按版本号排好：做好的给素材 id，做不成的给原因 */
export async function waitTakes(c: GenerationCenter, projectId: string, plan: GenPlan, itemId: string, ms = 30 * 60_000): Promise<Array<{ assetId?: string; error?: string }>> {
  const settled = (p: GenPlan): boolean => {
    const it = p.items.find((i) => i.id === itemId);
    return !it || it.status === "pending" || it.status === "declined" || (it.results.length > 0 && it.results.every((t) => t.status === "done" || t.status === "failed"));
  };
  const done = await c.waitFor(projectId, plan.id, settled, ms);
  const it = done.items.find((i) => i.id === itemId);
  if (!it || it.status !== "approved") return [{ error: "这一项退回了卡片（多半是价格变了），去右下「AI 生成」看看" }];
  return [...it.results].sort((a, b) => a.n - b.n).map((t) => (t.status === "done" && t.assetId ? { assetId: t.assetId } : { error: t.error ?? (t.status === "failed" ? "平台没做出来" : "还没做完") }));
}
