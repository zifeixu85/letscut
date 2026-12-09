import { nanoid } from "nanoid";
import { z } from "zod";
import { extendSeconds, secondsText } from "../../core/generate/extend.ts";
import { fitParams } from "../../core/generate/models.ts";
import { round2, type GenItem, type GenParams, type GenPlan } from "../../core/generate/plan.ts";
import { recommend } from "../../core/generate/recommend.ts";
import { clipEnd, type Clip } from "../../core/model.ts";
import type { GenerationCenter } from "./center.ts";
import { estimateCredits, frameAt, generationModels, lastFrame } from "./client.ts";
import { versionOf } from "./groups.ts";
import { generationRecords } from "./records.ts";

/**
 * 「AI 接着生成」: the seconds a drag asked for past the end of a clip's file,
 * made from the clip's last frame — with its own prompt and model when it was generated, a plain 「接着往下拍」
 * otherwise. The card waits in the dock for the user's confirmation like any other; its first version goes right after
 * the clip (runner.ts).
 */

export const ExtendAsk = z.object({
  clipId: z.string().min(1).max(40),
  /** how far past the end (or start) of the file (seconds) */
  seconds: z.number().positive().max(60),
  /** start: dragged past the start — the clip moves that much earlier and the new part follows it */
  side: z.enum(["start", "end"]).default("end"),
});
export type ExtendAsk = z.infer<typeof ExtendAsk>;

/** What the model is asked when it continues a shot (the clip's own prompt follows, when it has one). */
export const CONTINUE = "从这一帧接着往下拍，动作自然延续，人物、场景、光线、色调和镜头运动保持一致，不要切换镜头";

/** A clip that cannot be continued, and why. */
export class ExtendRefused extends Error {}

/** What the clip is called in the card's title: its label, else what it was generated as, else its file's name (a continuation's name again). */
const nameOf = (clip: Clip, fallback: string): string =>
  (clip.label ?? fallback).replace(/^\d{1,2}:\d{2}\s*/, "").replace(/\.[a-z0-9]{2,4}$/i, "").replace(/(（续）)+$/, "").trim().slice(0, 24) || "这个镜头";

/** The card item for it: fitted to its model and priced, not saved anywhere. */
export async function extendItem(c: GenerationCenter, projectId: string, ask: ExtendAsk): Promise<{ item: GenItem; of: string; modelName?: string }> {
  const project = await c.services.store.get(projectId);
  const clip = project.tracks.flatMap((t) => t.clips).find((x) => x.id === ask.clipId);
  if (!clip) throw new ExtendRefused("找不到这个片段，可能已经删掉了");
  const asset = clip.assetId ? project.assets.find((a) => a.id === clip.assetId) : undefined;
  if (!asset || asset.kind !== "video") throw new ExtendRefused("只有视频片段能接着生成");
  const length = Math.round(ask.seconds * 1e6);
  const shift = ask.side === "start" ? length : 0;
  if (shift) {
    const track = project.tracks.find((t) => t.clips.some((x) => x.id === clip.id))!;
    const from = clip.start - shift;
    if (from < 0 || track.clips.some((x) => x.id !== clip.id && x.start < clip.start && clipEnd(x) > from)) throw new ExtendRefused("原片段前面没有这么多空位");
  }
  const made = versionOf(await c.list(projectId), project, asset.id)?.item;
  const base = made?.kind === "video" ? made : undefined;
  const of = nameOf(clip, base?.label ?? asset.name);
  const catalog = await generationModels();
  const kinds = catalog.video;
  if (!kinds.enabled) throw new ExtendRefused("这个账号还没开通 AI 视频");
  const seconds = extendSeconds(ask.seconds * 1e6);
  // the clip's own model while it can start from a picture (the same look); else what is recommended for a finished video
  const own = base ? kinds.models.find((m) => m.key === base.model && (!m.modes || m.modes.includes("image"))) : undefined;
  let model = own?.key ?? kinds.default ?? "video";
  // sound only when the clip is heard and was made with it
  let want: GenParams = { ...(own ? base!.params : {}), duration: seconds, audio: Boolean(own && base!.params.audio && clip.volume > 0) };
  if (!own && catalog.canChoose) {
    const records = await generationRecords(c).catch(() => ({}));
    const pick = recommend({ kind: "video", stage: "final", params: { duration: seconds }, stills: true, frames: true, ...(base?.use ? { use: base.use } : {}) },
      kinds.models, { canvas: project.settings, purpose: kinds.default, records }).pick;
    if (pick) { model = pick.model; want = { ...want, resolution: pick.params.resolution }; }
  }
  const info = kinds.models.find((m) => m.key === model);
  const stage = (own && base!.stage) || "final";
  const fit = fitParams(info, "video", want, project.settings, stage);
  // the picture it starts from: where the clip ends (its file's very last frame, when it plays to the end)
  const outUs = clip.in + Math.round(clip.duration * clip.speed);
  const still = outUs >= asset.duration - 100_000 ? await lastFrame(projectId, asset) : await frameAt(projectId, asset, Math.max(0, outUs - 40_000));
  const end = round2(clipEnd(clip) / 1e6);
  const item: GenItem = {
    id: `gi_${nanoid(8)}`, label: `${of}（续）`, kind: "video", prompt: base ? `${CONTINUE}。原镜头：${base.prompt.slice(0, 1500)}` : CONTINUE,
    model, params: fit.params, stage, takes: 1, credits: null, status: "pending", results: [],
    ...(base?.use ? { use: base.use } : {}),
    // moved earlier, it has no place over the edit to fall back to: then it stays in the media
    first: { ...still, at: end }, ...(shift ? {} : { at: end }), volume: clip.volume,
    after: { clipId: clip.id, of, length, ...(shift ? { shift } : {}) },
    ...(fit.notes.length ? { notes: fit.notes } : {}),
  };
  try {
    item.credits = await estimateCredits("video", item.model, item.params, { first: true, promptChars: item.prompt.length });
  } catch (e) {
    item.estimateError = e instanceof Error ? e.message : String(e);
  }
  return { item, of, ...(info ? { modelName: info.name } : {}) };
}

/** What it would cost (free): the model, the seconds it makes and the price. */
export async function extendPrice(c: GenerationCenter, projectId: string, ask: ExtendAsk) {
  const { item, modelName } = await extendItem(c, projectId, ask);
  return {
    model: item.model, ...(modelName ? { modelName } : {}), seconds: item.params.duration ?? extendSeconds(ask.seconds * 1e6), notes: item.notes ?? [], credits: item.credits,
    ...(item.estimateError ? { error: item.estimateError } : {}),
  };
}

/** 「AI 接着生成」: the card, waiting for the user's confirmation in the dock (nothing is spent before). */
export async function extendCard(c: GenerationCenter, projectId: string, ask: ExtendAsk): Promise<GenPlan> {
  const { item, of } = await extendItem(c, projectId, ask);
  const s = secondsText(ask.seconds);
  return c.create({ id: `gp_${nanoid(10)}`, projectId, title: ask.side === "start" ? `往前挪 ${s} 秒，后面接着生成：${of}` : `往后接 ${s} 秒：${of}`, createdAt: new Date().toISOString(), by: "user", surface: "app", items: [item], approvals: [] });
}
