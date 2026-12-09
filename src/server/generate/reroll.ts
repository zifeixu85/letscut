import { nanoid } from "nanoid";
import { z } from "zod";
import { fitParams } from "../../core/generate/models.ts";
import { freshBoard } from "../../core/generate/storyboard.ts";
import { checkSpend, clipsShowing, GenParams, groupItems, isGeneration, musicProblem, round2, type GenerationItem, type GenItem, type GenPlan, type GenReplace } from "../../core/generate/plan.ts";
import { recommend } from "../../core/generate/recommend.ts";
import { readSettings } from "../services.ts";
import { approve, GenerationConflict } from "./approve.ts";
import type { GenerationCenter } from "./center.ts";
import { estimateCredits, firstFrame, generationModels, spentToday } from "./client.ts";
import { generationRecords } from "./records.ts";
import { fingerprint } from "./swap.ts";

/**
 * Rerolls: another version of something already generated — the same
 * recipe again, another model, another prompt, or the final tier (from this version's first frame). Each is a new item
 * of the same version group, so its versions number on (v3, v4…) and switch in place with the others; one asked from
 * a clip swaps its first version into that clip if the clip is still as it was. The user's click on a priced button
 * approves it at once (a page request); the AI's reroll_generation only puts it on a card.
 */

export const RerollMode = z.enum(["again", "model", "prompt", "final"]);
export const RerollChange = z.object({
  /** the version to start from (default: the newest one made) */
  from: z.string().max(40).optional(),
  mode: RerollMode,
  model: z.string().min(1).max(80).optional(),
  params: GenParams.optional(),
  prompt: z.string().trim().min(2).max(2000).optional(),
  takes: z.number().int().min(1).max(4).default(1),
  /** swap the first finished version into this clip (if nothing changed it by then) */
  clipId: z.string().max(40).optional(),
  /** final: start from this version's first frame */
  frame: z.boolean().optional(),
});
export type RerollChange = z.infer<typeof RerollChange>;

/** A reroll the user's click could not approve: the new price (price_changed) or the limit it ran into. */
export class RerollRefused extends Error {
  constructor(message: string, readonly code: string, readonly credits: number | null = null) { super(message); }
}

/** The new item: the recipe of the version it starts from, changed as asked, fitted to its model and priced. */
export async function rerollItem(c: GenerationCenter, projectId: string, group: string, change: RerollChange): Promise<GenItem> {
  const members = groupItems(await c.list(projectId), group);
  if (!members.length) throw new Error("找不到这一组生成的版本");
  const from = change.from
    ? members.find(({ item }) => item.results.some((t) => t.id === change.from))
    : [...members].reverse().find(({ item }) => item.results.some((t) => t.status === "done"));
  if (change.from && !from) throw new Error("找不到这一版");
  const base = (from ?? members.at(-1)!).item;
  if (!isGeneration(base)) throw new Error("配音不能再来一版：改了字重新配音就行");
  const take = base.results.find((t) => t.id === change.from) ?? [...base.results].reverse().find((t) => t.status === "done");
  const project = await c.services.store.get(projectId);
  const catalog = await generationModels();
  const kinds = catalog[base.kind];
  const stage = change.mode === "final" ? "final" : base.stage;
  let model = change.model ?? base.model;
  let want: GenParams = { ...base.params, ...change.params };
  // the stills the group was made with (saved files), or this version's own first frame
  let first = base.first;
  let last = base.last;
  if (change.frame) {
    const asset = take?.assetId ? project.assets.find((a) => a.id === take.assetId) : undefined;
    if (base.kind !== "video" || !asset) throw new Error("只有生成好的视频能拿它的画面当首帧");
    first = await firstFrame(projectId, asset);
    last = undefined;
  }
  if (change.mode === "final" && !change.model) {
    // the final tier's recommendation, at its resolution (unless one was asked for)
    const records = await generationRecords(c).catch(() => ({}));
    const pick = recommend({ kind: base.kind, stage: "final", params: { ...want, resolution: undefined }, stills: Boolean(first || last || base.references?.length), frames: Boolean(first || last), ...(base.text ? { text: true } : {}), ...(base.use ? { use: base.use } : {}) },
      kinds.models, { canvas: project.settings, purpose: kinds.default, records }).pick;
    if (pick) { model = pick.model; want = { ...want, resolution: change.params?.resolution ?? pick.params.resolution }; }
  }
  const info = kinds.models.find((m) => m.key === model);
  if (base.kind !== "music" && catalog.canChoose && !info) throw new Error(`没有这个模型：${model}`);
  if (base.kind === "video" && (first || last) && info?.modes && !info.modes.includes("image")) throw new Error(`${info.name} 不能用首尾帧生成，换一个模型`);
  const prompt = change.prompt ?? base.prompt;
  const problem = base.kind === "music" ? musicProblem(base.label, prompt, base.music) : null;
  if (problem) throw new Error(problem);
  const fit = base.kind === "music" ? { params: {}, notes: [] } : fitParams(info, base.kind, want, project.settings, stage);
  // asked from a clip: the clip must show a version of this group; remembered as it is now
  let replace: GenReplace | undefined;
  if (change.clipId) {
    const versions = new Set(members.flatMap(({ item }) => item.results.map((t) => t.assetId)).filter((x): x is string => Boolean(x)));
    const clip = clipsShowing(project, versions).find(({ clip: cl }) => cl.id === change.clipId)?.clip;
    if (!clip) throw new Error("这个片段不是这一组生成的");
    replace = { clipId: clip.id, fingerprint: fingerprint(clip) };
  }
  const item: GenerationItem = {
    id: `gi_${nanoid(8)}`, label: base.label, kind: base.kind, prompt, model, params: fit.params, takes: change.takes, credits: null, status: "pending", results: [], group,
    ...(base.kind === "video" ? { stage: stage ?? "draft" } : {}), ...(base.use ? { use: base.use } : {}), ...(base.text ? { text: true } : {}),
    ...(first ? { first } : {}), ...(last ? { last } : {}), ...(base.references?.length ? { references: base.references } : {}),
    ...(base.music ? { music: base.music } : {}), ...(base.volume !== undefined ? { volume: base.volume } : {}),
    ...(replace ? { replace } : {}), ...(base.board ? { board: freshBoard(base.board) } : {}), ...(fit.notes.length ? { notes: fit.notes } : {}),
  };
  try {
    item.credits = await estimateCredits(item.kind, item.model, item.params, { first: Boolean(item.first), last: Boolean(item.last), references: item.references?.length ?? 0, promptChars: item.prompt.length, music: item.music });
  } catch (e) {
    item.estimateError = e instanceof Error ? e.message : String(e);
  }
  return item;
}

/** What a reroll would cost (free): the item it would make, fitted and priced. */
export async function rerollPrice(c: GenerationCenter, projectId: string, group: string, change: RerollChange) {
  const item = await rerollItem(c, projectId, group, { ...change, clipId: undefined });
  return { model: item.model, params: item.params, notes: item.notes ?? [], credits: item.credits === null ? null : round2(item.credits * item.takes), ...(item.estimateError ? { error: item.estimateError } : {}) };
}

/**
 * The user's click on a priced reroll button: the reroll is made and approved in one step, at the price the button
 * showed. A price that moved, or a limit, refuses it and leaves no card behind.
 */
export async function rerollNow(c: GenerationCenter, projectId: string, group: string, change: RerollChange, expectTotal: number, chatId?: string): Promise<GenPlan> {
  const item = await rerollItem(c, projectId, group, change);
  if (item.credits === null) throw new RerollRefused(`估不出价格：${item.estimateError ?? "平台没回应"}`, "unpriced");
  const total = round2(item.credits * item.takes);
  if (Math.abs(total - expectTotal) > 0.005) throw new RerollRefused(`价格变了：现在要 ${total} 积分（按钮上是 ${round2(expectTotal)}）。看一下新价格再点`, "price_changed", total);
  const s = await readSettings();
  const limit = checkSpend(total, { perCard: s.generationMaxPerCall, perDay: s.generationMaxPerDay, spentToday: await spentToday() });
  if (!limit.ok) throw new RerollRefused(limit.message, limit.code, total);
  const plan = await c.create({ id: `gp_${nanoid(10)}`, projectId, title: `重抽：${item.label}`, createdAt: new Date().toISOString(), by: "user", surface: "app", items: [item], approvals: [] });
  try {
    return await approve(c, projectId, plan.id, { items: [{ id: item.id, credits: item.credits }], expectTotal: total }, "user", chatId);
  } catch (e) {
    await c.discard(projectId, plan.id);
    if (e instanceof GenerationConflict) throw new RerollRefused(e.message, e.code, total);
    throw e;
  }
}
