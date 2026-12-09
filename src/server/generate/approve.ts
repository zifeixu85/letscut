import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, parse, resolve, sep } from "node:path";
import { nanoid } from "nanoid";
import { fitParams, OVERSEAS } from "../../core/generate/models.ts";
import { checkSpend, clipsShowing, groupItems, groupOf, isGeneration, itemCost, musicProblem, nextVersion, retryable, round2, versionWord, type GenerationItem, type GenItem, type GenPlan, type GenTake, type ItemEdit } from "../../core/generate/plan.ts";
import type { OpInput } from "../../core/ops.ts";
import { readSettings } from "../services.ts";
import { refusePaidInDev } from "../dev-ai.ts";
import type { Author } from "../store.ts";
import { grantAllowance, stopAllowance, takeAllowance } from "./allowance.ts";
import type { GenerationCenter } from "./center.ts";
import { musicHooks, opsOf } from "./kinds.ts";
import { counted, countSpend, estimateCredits, GENERATED, generationModels, spentToday } from "./client.ts";
import { runTake, safeName, takeLabel } from "./runner.ts";
import { oneSpendAtATime } from "./spend-queue.ts";
import { recordSwap, showIn } from "./swap.ts";
import { repriceVoice } from "./voice-card.ts";
import { AppError } from "../base/app-error.ts";

/**
 * The user's side of the gate. Approving asks the platform for each item's price again: when it differs from what the
 * card showed (the platform changed a price, or an edit was not priced yet) nothing is approved and the card shows the
 * new prices. Then the limits are checked, every version gets its id and is counted against today before the approval
 * is saved, and the runner starts. Only page endpoints and the user's own allowance call this; no AI tool does.
 */

export class GenerationConflict extends Error {
  constructor(message: string, readonly code: "price_changed" | "off" | "card" | "day" | "unpriced" | "allowance", readonly plan: GenPlan) { super(message); }
}

/** `skip`: items the user left out of this approval, declined with it (that alone does not end the allowance) */
export interface ApproveBody { items: ItemEdit[]; expectTotal: number; allowance?: number; skip?: string[] }

/** one approval at a time (with retries), so two cards approved together cannot both squeeze under today's limit or the allowance */
export function approve(c: GenerationCenter, projectId: string, planId: string, body: ApproveBody, by: "user" | "allowance", chatId?: string): Promise<GenPlan> {
  return oneSpendAtATime(() => approveNow(c, projectId, planId, body, by, chatId));
}

/** Items an allowance never approves on its own: the user should see the pictures and where they go. */
export const needsEyes = (i: GenItem): boolean => Boolean(i.first || i.last || i.references?.length || OVERSEAS.has(i.model));

async function approveNow(c: GenerationCenter, projectId: string, planId: string, body: ApproveBody, by: "user" | "allowance", chatId?: string): Promise<GenPlan> {
  const s = await readSettings();
  const project = await c.services.store.get(projectId);
  const catalog = await generationModels().catch(() => null);
  const spent = await spentToday();
  // version numbers run on across a group's rerolls (approvals are one at a time, so none is handed out twice)
  const others = (await c.list(projectId)).filter((p) => p.id !== planId);
  type Made = { id: string; label: string; kind: GenItem["kind"]; takes: Array<{ id: string; n: number; credits: number }> };
  type Outcome = { kind: "none" } | { kind: "conflict"; error: GenerationConflict } | { kind: "ok"; items: Made[]; total: number };
  const { plan, out } = await c.update<Outcome>(projectId, planId, async (plan) => {
    const conflict = (message: string, code: GenerationConflict["code"]): Outcome => ({ kind: "conflict", error: new GenerationConflict(message, code, plan) });
    const chosen = body.items.map((e) => ({ e, item: plan.items.find((i) => i.id === e.id) })).filter((x): x is { e: ItemEdit; item: GenItem } => x.item?.status === "pending");
    // a second click, or items another window already approved: nothing to do
    if (!chosen.length) return { kind: "none" };
    // a dev data folder does not generate for real unless paid work was switched on there: refused before the card
    // is changed or anything is counted (lines to read are not refused: they read a stand-in)
    if (chosen.some(({ item }) => isGeneration(item))) refusePaidInDev("花钱的生成（图片、视频、音乐）");
    for (const { e, item } of chosen) {
      // a line to read: its text may have been changed on the card, and it is priced again (it may be read by now)
      if (!isGeneration(item)) { await repriceVoice(c, projectId, item, e.prompt); continue; }
      if (e.prompt) item.prompt = e.prompt;
      if (e.takes) item.takes = e.takes;
      if (e.stage && item.kind === "video") item.stage = e.stage;
      if (e.model || e.params) {
        const model = e.model ?? item.model;
        const info = item.kind === "music" ? undefined : catalog?.[item.kind].models.find((m) => m.key === model);
        if (catalog && !info && catalog.canChoose && item.kind !== "music") throw new AppError("generate.server.noModel", { model });
        const fit = fitParams(info, item.kind, { ...item.params, ...e.params }, project.settings, item.stage);
        item.model = model;
        item.params = fit.params;
        item.notes = fit.notes.length ? fit.notes : undefined;
      }
      if (e.music) item.music = { ...item.music, ...e.music };
      const problem = item.kind === "music" ? musicProblem(item.label, item.prompt, item.music) : null;
      if (problem) throw new AppError("generate.server.fixOnCard", { problem });
      try {
        item.credits = await estimateCredits(item.kind, item.model, item.params, { first: Boolean(item.first), last: Boolean(item.last), references: item.references?.length ?? 0, promptChars: item.prompt.length, music: item.music, fresh: true });
        item.estimateError = undefined;
      } catch (err) {
        item.credits = null;
        item.estimateError = err instanceof Error ? err.message : String(err);
      }
    }
    const unpriced = chosen.find(({ item }) => item.credits === null);
    if (unpriced) return conflict(`「${unpriced.item.label}」估不出价格：${unpriced.item.estimateError ?? "平台没回应"}`, "unpriced");
    // each item at the price the card showed for it (the platform's price is what gets sent as max_credits)
    const moved = chosen.find(({ e, item }) => e.credits !== undefined && Math.abs(e.credits - item.credits!) > 0.005);
    const total = round2(chosen.reduce((sum, { item }) => sum + itemCost(item), 0));
    if (moved || Math.abs(total - body.expectTotal) > 0.005 * chosen.length + 0.005) {
      return conflict(`价格变了：现在要 ${total} 积分（卡上是 ${round2(body.expectTotal)}）。看一下新价格再确认`, "price_changed");
    }
    const limit = checkSpend(total, { perCard: s.generationMaxPerCall, perDay: s.generationMaxPerDay, spentToday: spent });
    if (!limit.ok) return conflict(limit.message, limit.code);
    if (by === "allowance") {
      if (chosen.some(({ item }) => needsEyes(item))) return conflict("这张卡要发出你的画面或用境外模型，要你亲自看过再确认", "allowance");
      // checked and taken in one step, inside the one-at-a-time approval
      if (!takeAllowance(projectId, chatId, total)) return conflict("这段对话的授权额度不够了，要你亲自确认", "allowance");
    }
    const at = new Date().toISOString();
    for (const item of plan.items) if (item.status === "pending" && body.skip?.includes(item.id) && !chosen.some((x) => x.item === item)) item.status = "declined";
    const made: Made[] = chosen.map(({ item }) => {
      item.status = "approved";
      const first = nextVersion([...others, plan], groupOf(item));
      const takes = Array.from({ length: item.takes }, (_, k) => ({ id: `gtk_${nanoid(10)}`, n: first + k, status: "approved" as const, credits: item.credits!, at }));
      item.results.push(...takes);
      return { id: item.id, label: item.label, kind: item.kind, takes };
    });
    // counted against today before the approval is saved: a crash in between can only overcount. A line to read is
    // counted by its voice service when it is read (voice-take.ts), not twice
    for (const m of made) if (m.kind !== "voice") for (const t of m.takes) await countSpend(t.id, t.credits);
    plan.approvals.push({ at, by, items: made.map((m) => m.id), total });
    return { kind: "ok", items: made, total };
  });
  if (out.kind === "conflict") throw new GenerationConflict(out.error.message, out.error.code, plan);
  if (out.kind === "none") return plan;
  if (by === "user" && body.allowance && body.allowance > 0) grantAllowance(projectId, body.allowance, chatId);
  for (const item of out.items) for (const t of item.takes) runTake(c, projectId, planId, t.id, takeLabel(item, t.n));
  return plan;
}

/** The user said no to the listed items (default: every item still waiting). Saying no to a whole card also ends the allowance. */
export async function decline(c: GenerationCenter, projectId: string, planId: string, ids?: string[]): Promise<GenPlan> {
  if (!ids) stopAllowance(projectId);
  return (await c.update(projectId, planId, (plan) => {
    for (const item of plan.items) if (item.status === "pending" && (!ids || ids.includes(item.id))) item.status = "declined";
  })).plan;
}

/**
 * Try a failed version again. It needs no new approval — the user agreed to pay once for a version that works — but it
 * is counted against today again unless it still is, so the limits apply. A version that was made and paid keeps its
 * task and is fetched again; one the platform failed (nothing charged) is sent again under the same client_ref.
 */
export function retry(c: GenerationCenter, projectId: string, planId: string, takeId: string): Promise<GenPlan> {
  // checked, counted and written in one turn with approvals: two retries at once cannot both pass today's limit
  return oneSpendAtATime(() => retryNow(c, projectId, planId, takeId));
}

async function retryNow(c: GenerationCenter, projectId: string, planId: string, takeId: string): Promise<GenPlan> {
  const before = (await c.get(projectId, planId)).items.flatMap((i) => i.results.map((t) => ({ item: i, take: t }))).find((x) => x.take.id === takeId);
  if (!before) throw new AppError("generate.server.noVersion");
  if (!retryable(before.take)) {
    throw new AppError(before.take.status !== "failed" ? "generate.server.notFailed" : before.take.code === "over_budget" ? "generate.server.priceBackOnCard" : "generate.server.tooOld");
  }
  const voice = !isGeneration(before.item);
  if (!voice) refusePaidInDev("花钱的生成（图片、视频、音乐）");
  if (!voice && !(await counted(before.take.id))) {
    const s = await readSettings();
    const limit = checkSpend(before.take.credits, { perCard: s.generationMaxPerCall, perDay: s.generationMaxPerDay, spentToday: await spentToday() });
    if (!limit.ok) throw new Error(limit.message);
  }
  // counted against today before the card says 已确认 again, as an approval is: a crash in between can only overcount
  // (counting is once per version id, so a second click counts nothing more)
  if (!voice) await countSpend(before.take.id, before.take.credits);
  const { plan, out } = await c.update(projectId, planId, (p) => {
    for (const item of p.items) {
      const take = item.results.find((t) => t.id === takeId);
      if (!take || !retryable(take)) continue;
      // the platform failed it: a new task under the same client_ref; anything else keeps (and re-reads) its task
      Object.assign(take, { status: "approved", error: undefined, code: undefined, ...(take.code === "failed" ? { taskId: undefined } : {}) });
      return { item, take: { ...take } };
    }
    throw new AppError("generate.server.alreadyRetrying");
  });
  runTake(c, projectId, planId, takeId, takeLabel(out.item, out.take.n));
  return plan;
}

/**
 * Show another version where this place in the edit is on the timeline: every clip showing a version of the group
 * (or one clip of them), one undoable change. A version nothing shows yet goes where its card said.
 */
/**
 * The downloaded file of a finished version whose asset is no longer in the project (an undo took the canvas's or the
 * timeline's generation step back): the file the take recorded, or, for versions made before takes kept it, the one
 * named after its task in generated/<project>/. Null when the file is gone too.
 */
async function fileOfTake(projectId: string, item: GenerationItem, take: GenTake): Promise<string | null> {
  const dir = join(GENERATED, projectId);
  // only a file in this project's generated folder: an edited record must not bring a file from elsewhere into the project
  const inside = (file: string): boolean => resolve(file).startsWith(`${resolve(dir)}${sep}`);
  if (take.file && inside(take.file) && existsSync(take.file)) return take.file;
  if (!take.taskId) return null;
  const tail = `-v${take.n}-${safeName(take.taskId.slice(-6))}`;
  const name = existsSync(dir) ? (await readdir(dir)).find((f) => f.startsWith(item.kind === "video" ? "AI视频-" : "AI图片-") && parse(f).name.endsWith(tail)) : undefined;
  return name ? join(dir, name) : null;
}

export async function useTake(c: GenerationCenter, projectId: string, takeId: string, opts: { clipId?: string; author: Author; turnId?: string }): Promise<{ changed: number; label: string }> {
  const plans = await c.list(projectId);
  const hit = plans.flatMap((plan) => plan.items.map((item) => ({ plan, item, take: item.results.find((t) => t.id === takeId) }))).find((x) => x.take);
  if (!hit?.take) throw new AppError("generate.server.noVersion");
  const { item, take } = hit;
  if (!isGeneration(item)) throw new AppError("generate.server.voiceOneVersion");
  if (take.status !== "done" || !take.assetId) throw new AppError("generate.server.notReady");
  const label = `换成第 ${take.n} ${versionWord(item.kind)}：${item.label}`;
  // bringing a version back that an undo took out of the project, and showing it, is one undoable step
  return c.services.store.step(label, () => useTakeIn(c, projectId, hit.plan, item, take, label, opts));
}

async function useTakeIn(c: GenerationCenter, projectId: string, plan: GenPlan, item: GenerationItem, take: GenTake, label: string, opts: { clipId?: string; author: Author; turnId?: string }): Promise<{ changed: number; label: string }> {
  const plans = await c.list(projectId);
  const takeId = take.id;
  const hit = { plan };
  let p = await c.services.store.get(projectId);
  let asset = p.assets.find((a) => a.id === take.assetId);
  if (!asset) {
    // the version was paid for and its file is still here: import it again (tagged ai-generated) instead of refusing
    const file = item.kind === "music" ? null : await fileOfTake(projectId, item, take);
    if (!file) throw new AppError("generate.server.fileRemoved");
    asset = (await c.services.importMedia(projectId, [file], { place: false, role: item.kind === "video" ? "footage" : "image", transcribe: false, author: opts.author, keepCanvas: true, tags: ["ai-generated"] })).assets[0];
    if (!asset) throw new AppError("generate.server.notReimported");
    const id = asset.id;
    await c.update(projectId, plan.id, (pl) => { const t = pl.items.flatMap((i) => i.results).find((r) => r.id === takeId); if (t) t.assetId = id; });
    p = await c.services.store.get(projectId);
  }
  const versions = new Set(groupItems(plans, groupOf(item)).flatMap(({ item: it }) => it.results.map((t) => t.assetId)).filter((x): x is string => Boolean(x)));
  if (opts.clipId && !p.tracks.some((t) => t.clips.some((cl) => cl.id === opts.clipId))) throw new AppError("generate.server.noClip");
  // only clips showing a version of this group (or a fitted copy of one): never someone else's clip
  const showing = clipsShowing(p, versions).filter(({ clip }) => !opts.clipId || clip.id === opts.clipId);
  if (opts.clipId && !showing.length) throw new AppError("generate.server.notThisItem");
  const swapped = showing.filter(({ version }) => version !== asset.id).map(({ clip }) => clip);
  const ops = await showIn(c, projectId, item.kind, swapped, asset);
  if (!showing.length && item.kind === "music" && item.place) {
    const hooks = musicHooks();
    if (hooks) ops.push(...opsOf(await hooks.placeOps(c.services, projectId, asset.id, item.place)).ops);
  }
  if (!showing.length && item.kind !== "music" && item.at !== undefined) {
    ops.push({ type: "addClip", trackKind: "overlay", clip: { assetId: asset.id, start: Math.round(item.at * 1e6), duration: asset.kind === "image" ? 3_000_000 : asset.duration, fit: "cover", ...(asset.kind === "video" ? { volume: item.volume ?? 0 } : {}) } });
  }
  if (!ops.length) return { changed: 0, label };
  await c.services.store.edit(projectId, ops, { author: opts.author, label, turnId: opts.turnId });
  // one clip swapped: 「撤销」 can put it back exactly as it was
  if (swapped.length === 1 && item.kind !== "music") await recordSwap(c, projectId, hit.plan.id, takeId, swapped[0]!);
  return { changed: swapped.length || 1, label };
}
