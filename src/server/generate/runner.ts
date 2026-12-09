import { PRODUCT } from "../../core/product.ts";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { extname, join } from "node:path";
import { secondsText } from "../../core/generate/extend.ts";
import { ACTIVE_TAKE, clipsShowing, groupOf, isGeneration, isVoiceItem, lyricsOf, nextVersion, versionWord, type GenerationItem, type GenItem, type GenPlan, type GenTake } from "../../core/generate/plan.ts";
import { hasSpeech, SUNG_VOLUME } from "../../core/generate/sung.ts";
import { clipEnd, type Asset, type Project } from "../../core/model.ts";
import type { OpInput } from "../../core/ops.ts";
import type { Author } from "../store.ts";
import { recordPaid, settleLedger } from "./ledger.ts";
import type { GenerationCenter } from "./center.ts";
import { nanoid } from "nanoid";
import { countSpend, download, estimateCredits, follow, frameDataUrl, GENERATED, generationModels, PlatformError, submit, taskPath, type Task } from "./client.ts";
import { musicHooks, opsOf, voiceHooks } from "./kinds.ts";
import { fingerprint, noteSwap, recordSwap, showIn } from "./swap.ts";
import { readVoiceTake } from "./voice-take.ts";
import { AppError, errorWords, userText } from "../base/app-error.ts";
import { serverLang, wordsOf } from "../base/words.ts";
import type { Msg } from "../../core/tasks.ts";
import { defineKinds } from "../base/tasks/kinds.ts";

/** what a running version says it is doing: plain words, or table words the page shows in its language */
type Report = (x: number, msg?: string | Msg) => void;

/**
 * Makes the versions the user approved: submit (client_ref = the version's id, max_credits = its approved price),
 * follow, download, import into the project (tagged ai-generated), place the first finished version when the card
 * said where (or, for a reroll asked from a clip, swap it into that clip), record what it cost. A version the platform fails costs nothing and gives back its share of today's
 * limit; one that was made and paid but could not be fetched keeps its task, so 重试 fetches it instead of paying again.
 */

const AUTHORS: readonly Author[] = ["user", "codex", "claude", "host", "system"];
const authorOf = (by: string): Author => (AUTHORS.includes(by as Author) ? (by as Author) : "host");
export const safeName = (s: string) => s.replace(/[\\/:*?"<>|\s，。！？、「」\u0000-\u001f\u007f]+/g, "").slice(0, 16) || "生成";
export const clientRef = (projectId: string, takeId: string) => `aicut:${projectId.slice(-12)}:${takeId}`;
/** the platform recognises a client_ref for 24 hours; after 20 a submission whose answer was lost is not sent again */
const RESUBMIT_WITHIN_MS = 20 * 3600_000;
/** platform tasks this app runs at once (the account allows 30; more just queue here, nothing is lost) */
const AT_ONCE = 6;

/** The job's title in the editor, as table words: 「AI 生成视频：深夜城市空镜（第 2 版）」 */
export const takeLabel = (item: Pick<GenItem, "kind" | "label">, n: number): Msg => item.kind === "voice"
  ? { key: "generate.server.voiceTake", params: { label: item.label } }
  : { key: "generate.server.take", params: { kind: item.kind, label: item.label, n } };

let active = 0;
const waiting: Array<() => void> = [];
async function slot(report: Report): Promise<() => void> {
  if (active >= AT_ONCE) {
    report(0.01, { key: "generate.server.waitSlot", params: { n: AT_ONCE } });
    await new Promise<void>((r) => waiting.push(r));
  }
  active++;
  return () => { active--; waiting.shift()?.(); };
}

function find(plan: GenPlan, takeId: string): { item: GenItem; take: GenTake } {
  for (const item of plan.items) {
    const take = item.results.find((t) => t.id === takeId);
    if (take) return { item, take };
  }
  throw new AppError("generate.server.noVersion");
}

/** Start (or join) the job that makes one approved version; returns the job id. */
/** what one version's task is about: plain ids (the card in generations.json says the rest) */
interface TakeInput { projectId: string; planId: string; takeId: string }

/** the center a version is made for, while its task runs (tests make more than one center on the same services) */
const centerOf = new Map<string, GenerationCenter>();

/**
 * One approved version is one task of kind "generate" (task-runner.md 十, 5). The runner keeps one per version: asked
 * again while it is waiting or running (resumeAll at start, a retry, a second click) it hands back the same task, so
 * a version is never sent twice by this process. Not kept on disk: after a restart, what is still to be made is read
 * from generations.json by resumeAll, the one source; a kept task would be a second road to the same version.
 */
function defineTakeKind(services: object): void {
  defineKinds(services, "generate.take", (runner) => runner.define<TakeInput, { assetId: string }>("generate", {
    dedupe: (i) => i.takeId,
    run: async (ctx) => {
      const { projectId, planId, takeId } = ctx.input;
      const c = centerOf.get(takeId)!;
      const report: Report = (x, m) => ctx.report(x, m);
      const done = await slot(report);
      try { return await make(c, projectId, planId, takeId, report); } finally { done(); centerOf.delete(takeId); }
    },
  }));
}

export function runTake(c: GenerationCenter, projectId: string, planId: string, takeId: string, label: string | Msg = "AI 生成"): string {
  defineTakeKind(c.services);
  if (!centerOf.has(takeId)) centerOf.set(takeId, c);
  const view = c.services.jobs.runner.start<TakeInput>("generate", { topic: projectId, label, input: { projectId, planId, takeId }, ref: `take:${takeId}` });
  // the job id only links the card to the progress line; without it the version is made all the same
  void c.update(projectId, planId, (p) => { find(p, takeId).take.jobId = view.id; }).catch((e: unknown) => console.error("生成：没能记下任务编号", e));
  return view.id;
}

class Failed extends Error {
  constructor(message: string, readonly code: NonNullable<GenTake["code"]>, readonly words?: Msg) { super(message); }
}

/** table words and the sentence they make in the server's language (what is stored next to them on the card) */
const sayMsg = (m: Msg): string => wordsOf(serverLang(), m.key, m.params);
/** a version failed with these words */
const failWith = (m: Msg, code: NonNullable<GenTake["code"]>): Failed => new Failed(sayMsg(m), code, m);
/** a version failed because of `e`: its words when it has them */
const failOf = (e: unknown, code: NonNullable<GenTake["code"]>): Failed => {
  const w = errorWords(e);
  return w ? failWith(w, code) : new Failed(userText(e), code);
};
/** made and paid, then something after failed: the reason, and that a retry only downloads again */
const afterPaid = (e: unknown): Failed => failWith({ key: "generate.server.afterPaid", params: { reason: userText(e) } }, "after_paid");
/** a placement that did not happen, as card words */
const placeFail = (key: string, e: unknown): { placeError: string; placeErrorMsg: Msg } => {
  const m: Msg = { key, params: { reason: userText(e) } };
  return { placeError: sayMsg(m), placeErrorMsg: m };
};

async function make(c: GenerationCenter, projectId: string, planId: string, takeId: string, report: Report): Promise<{ assetId: string }> {
  const set = (patch: Partial<GenTake>) => c.update(projectId, planId, (p) => { Object.assign(find(p, takeId).take, patch); });
  const plan = await c.get(projectId, planId);
  const { item, take } = find(plan, takeId);
  if (take.status === "done" && take.assetId) return { assetId: take.assetId };
  if (isVoiceItem(item)) return readVoiceTake(c, plan, item, take, authorOf(plan.by), report);
  if (!isGeneration(item)) throw new Error("这一条缺了要读的文字");
  report(0.02, { key: "generate.server.preparing", params: { label: item.label, n: take.n } });
  const ref = clientRef(projectId, take.id);
  let taskId = take.taskId;
  try {
    if (!taskId) {
      if (take.submittedAt && Date.now() - Date.parse(take.submittedAt) > RESUBMIT_WITHIN_MS) {
        throw failWith({ key: "generate.server.tooOld" }, "stale");
      }
      await set({ status: "submitting", error: undefined, code: undefined });
      let body: Record<string, unknown>;
      try {
        body = await requestBody(projectId, item, take, ref);
      } catch (e) {
        // nothing was sent: today's share goes back, and a higher picture price goes back on the card
        await countSpend(take.id, take.credits, true);
        if (e instanceof PlatformError && e.code === "over_budget") throw await backOnCard(c, projectId, planId, item, take, e);
        throw failOf(e, "failed");
      }
      if (!take.submittedAt) await set({ submittedAt: new Date().toISOString() });
      let t: Task;
      try {
        t = await submit(item.kind, body, `${PRODUCT.name}·${plan.by}`);
      } catch (e) {
        // refused before anything was charged: give back today's share. A timeout may still have gone through:
        // it stays counted, and 重试 resubmits the same client_ref, which returns that task instead of paying again.
        if (e instanceof PlatformError && e.status >= 400) {
          await countSpend(take.id, take.credits, true);
          if (e.code === "over_budget") throw await backOnCard(c, projectId, planId, item, take, e);
          throw failOf(e, "failed");
        }
        throw failOf(e, "unknown");
      }
      taskId = t.id;
      await set({ taskId, status: t.status === "queued" ? "queued" : "running" });
    }
    // the platform says how long its model usually takes (music); otherwise a guess per kind
    const typical = (await generationModels().catch(() => null))?.[item.kind].models.find((m) => m.key === item.model)?.typicalSeconds ?? (item.kind === "image" ? 90 : 150);
    const done = await follow(taskPath(item.kind, taskId), typical, report, (s) => {
      // queued / running is shown on the card only; the next poll says it again
      if (s === "queued" || s === "running") void set({ status: s }).catch((e: unknown) => console.error("生成：没能更新进度", e));
    }).catch(async (e) => {
      // the platform made nothing and charged nothing: a retry asks for a new task
      if (e instanceof PlatformError && e.code === "failed") {
        await countSpend(take.id, take.credits, true);
        throw failOf(e, "failed");
      }
      throw failOf(e, "unknown");
    });
    // from here on the version is made and paid: whatever fails, 重试 fetches this task again
    if (item.kind === "music") {
      try {
        return await fetchMusic(c, plan, item, take, taskId, done, report);
      } catch (e) {
        throw afterPaid(e);
      }
    }
    try {
      const url = item.kind === "video" ? done.videos?.[0]?.url : done.images?.[0]?.url;
      if (!url) throw new AppError("generate.server.noResultUrl");
      await set({ status: "downloading" });
      report(0.95, { key: "generate.server.downloading" });
      const dir = join(GENERATED, projectId);
      await mkdir(dir, { recursive: true });
      const ext = item.kind === "video" ? ".mp4" : [".png", ".jpg", ".jpeg", ".webp"].find((x) => new URL(url).pathname.toLowerCase().endsWith(x)) ?? ".png";
      const file = join(dir, `${item.kind === "video" ? "AI视频" : "AI图片"}-${safeName(item.label)}-v${take.n}-${safeName(taskId.slice(-6))}${ext === ".jpeg" ? ".jpg" : ext}`);
      if (!existsSync(file)) await download(url, file);
      const { assetId, placeError, placeErrorMsg } = await addToProject(c, plan, item.id, take.id, file);
      // paid: a ledger line that cannot be written now is kept on the version and written later (ledger.ts)
      const unrecorded = await recordPaid(c.services.store.projectDir(projectId), { kind: "generate", source: PRODUCT.platform.nameZh, model: done.billing?.model ?? item.model, credits: done.billing?.credits ?? take.credits, ref: `asset:${assetId}`, label: plan.title, turnId: plan.turnId, what: item.kind, ...(item.kind === "video" && item.params.duration ? { seconds: item.params.duration } : {}) });
      await set({ status: "done", assetId, file, billed: done.billing?.credits ?? take.credits, doneAt: new Date().toISOString(), error: undefined, code: undefined, ...(placeError ? { placeError, ...(placeErrorMsg ? { placeErrorMsg } : {}) } : {}), ...(unrecorded ? { unrecorded } : {}) });
      report(1, { key: "generate.server.finished" });
      return { assetId };
    } catch (e) {
      throw afterPaid(e);
    }
  } catch (e) {
    const failed = e instanceof Failed ? e : failOf(e, "unknown");
    // a version that could not be marked failed stays active and is followed again after a restart (the same task, never a new charge)
    if (failed.code !== "over_budget") await set({ status: "failed", error: failed.message, errorMsg: failed.words, code: failed.code }).catch((e: unknown) => console.error("生成：没能记下失败", e));
    throw failed;
  }
}

/**
 * The platform's price is now above what the user approved: nothing was sent or charged. The version is closed and
 * the item goes back on the card, waiting for the user, at the new price.
 */
async function backOnCard(c: GenerationCenter, projectId: string, planId: string, item: GenerationItem, take: GenTake, e: PlatformError): Promise<Failed> {
  // the platform did not say the new price and asking for it failed: the card says why instead of 「现在 ? 积分」
  //; approve refuses an item without a price, so nothing more is charged
  let unpriced: string | undefined;
  const now = typeof e.details?.credits === "number" ? e.details.credits : await estimateCredits(item.kind, item.model, item.params, { first: Boolean(item.first), last: Boolean(item.last), references: item.references?.length ?? 0, promptChars: item.prompt.length, fresh: true })
    .catch((err: unknown) => { unpriced = err instanceof Error ? err.message : String(err); return null; });
  const words: Msg = now === null
    ? { key: "generate.server.priceUnknown", params: { reason: unpriced ?? "平台没回应" } }
    : { key: "generate.server.priceUp", params: { now, was: take.credits } };
  const message = sayMsg(words);
  await c.update(projectId, planId, (p) => {
    const { item: it, take: tk } = find(p, take.id);
    Object.assign(tk, { status: "failed", error: message, errorMsg: words, code: "over_budget" });
    it.status = "pending";
    it.credits = now;
    it.estimateError = now === null ? unpriced ?? "平台没回应" : undefined;
  });
  return new Failed(message, "over_budget", words);
}

/**
 * A music request returns several pieces for one price (Suno: two). Every piece is downloaded and imported through the
 * AI 音乐 hooks; the first fills this version, the others become versions of the same item that cost nothing. The first
 * one is placed when the card said where and nothing of this item is on the music track yet.
 */
async function fetchMusic(c: GenerationCenter, plan: GenPlan, item: GenItem, take: GenTake, taskId: string, done: Task, report: Report): Promise<{ assetId: string }> {
  const hooks = musicHooks();
  if (!hooks) throw new AppError("generate.server.musicNotReady");
  const pieces = hooks.resultUrls(done);
  if (!pieces.length) throw new AppError("generate.server.noMusicUrl");
  await c.update(plan.projectId, plan.id, (p) => { Object.assign(find(p, take.id).take, { status: "downloading" }); });
  report(0.92, { key: "generate.server.downloadingSongs", params: { n: pieces.length } });
  const dir = join(GENERATED, plan.projectId);
  await mkdir(dir, { recursive: true });
  const author = authorOf(plan.by);
  // the model's licence goes with each piece into the AI 音乐 library (null: not confirmed yet)
  const commercial = (await generationModels().catch(() => null))?.music.models.find((m) => m.key === item.model)?.commercial;
  const assets: Array<{ assetId: string; music: NonNullable<GenTake["music"]> }> = [];
  for (const [k, piece] of pieces.entries()) {
    const file = join(dir, `AI音乐-${safeName(item.label)}-v${take.n}${pieces.length > 1 ? `-${k + 1}` : ""}-${safeName(taskId.slice(-6))}.mp3`);
    if (!existsSync(file)) await download(piece.url, file);
    // levelling, importing, beats and voices, the library: the last stretch of the bar instead of a stop at 92 %
    const onProgress = (x: number, message: string) => report(0.92 + (0.07 * (k + x)) / pieces.length, message);
    const r = await hooks.importTake(c.services, plan.projectId, file, { label: item.label, model: item.model, prompt: item.prompt, ...(k === 0 ? { credits: done.billing?.credits ?? take.credits } : {}), author, turnId: plan.turnId, ...(commercial !== undefined ? { commercial } : {}), onProgress });
    assets.push({ assetId: r.assetId, music: { seconds: r.seconds ?? piece.seconds, bpm: r.bpm, vocals: r.vocals } });
  }
  const at = new Date().toISOString();
  const billed = done.billing?.credits ?? take.credits;
  // every piece is recorded before anything is placed, so a second request of this item sees them all; the extra
  // pieces are numbered on after every version of the group
  const first = assets[0]!;
  const others = (await c.list(plan.projectId)).filter((p) => p.id !== plan.id);
  await c.update(plan.projectId, plan.id, (p) => {
    const { item: it, take: tk } = find(p, take.id);
    Object.assign(tk, { assetId: first.assetId, music: first.music });
    // the other pieces are written in this one step: when a restart fetches them again they are on the card already
    // (task-runner.md 十 M2), and are not numbered on a second time
    if (it.results.some((t) => t.from === take.id)) return;
    for (const a of assets.slice(1)) it.results.push({ id: `gtk_${nanoid(10)}`, n: nextVersion([...others, p], groupOf(it)), status: "done", credits: 0, billed: 0, taskId, assetId: a.assetId, music: a.music, from: take.id, at, doneAt: at });
  });
  const swapped = item.place ? null : item.replace ? await intoClipOnce(c, plan, item.id, take.id, first.assetId) : null;
  const placed: { why?: string; error?: string; errorMsg?: Msg } = item.place ? await placeMusic(c, plan, item.id, first.assetId)
    : swapped ? { error: swapped.placeError, errorMsg: swapped.placeErrorMsg } : {};
  const unrecorded = await recordPaid(c.services.store.projectDir(plan.projectId), { kind: "generate", source: PRODUCT.platform.nameZh, model: done.billing?.model ?? item.model, credits: billed, ref: `asset:${first.assetId}`, label: plan.title, turnId: plan.turnId, what: "music", ...(first.music.seconds ? { seconds: first.music.seconds } : {}) });
  // done only once it is where the card said: whoever waits for it finds it placed
  await c.update(plan.projectId, plan.id, (p) => {
    const tk = find(p, take.id).take;
    Object.assign(tk, { status: "done", billed, doneAt: at, error: undefined, code: undefined, ...(placed.error ? { placeError: placed.error, ...(placed.errorMsg ? { placeErrorMsg: placed.errorMsg } : {}) } : {}), ...(placed.why ? { music: { ...tk.music, why: placed.why } } : {}), ...(unrecorded ? { unrecorded } : {}) });
  });
  report(1, { key: "generate.server.finished" });
  return { assetId: first.assetId };
}

/** The first piece of an item goes on the music track (through the AI 音乐 hooks), once; says how it was fitted. */
function placeMusic(c: GenerationCenter, plan: GenPlan, itemId: string, assetId: string): Promise<{ why?: string; error?: string; errorMsg?: Msg }> {
  const next = (placing.get(itemId) ?? Promise.resolve()).then(async () => {
    const hooks = musicHooks();
    const item = (await c.get(plan.projectId, plan.id)).items.find((i) => i.id === itemId);
    if (!hooks || !item?.place) return {};
    const versions = new Set(item.results.map((t) => t.assetId).filter((x): x is string => Boolean(x)));
    const p = await c.services.store.get(plan.projectId);
    if (clipsShowing(p, versions).length) return {};
    // a song that sings is the sound of a film without speech (an MV): full volume unless the card said how loud
    const sungAlone = lyricsOf(item.music) && item.place.volume === undefined && !hasSpeech(p);
    const place = sungAlone ? { ...item.place, volume: SUNG_VOLUME } : item.place;
    try {
      const { ops, why } = opsOf(await hooks.placeOps(c.services, plan.projectId, assetId, place));
      if (ops.length) await c.services.store.edit(plan.projectId, ops, { author: authorOf(plan.by), label: `AI 音乐：${item.label}${why ? `（${why}）` : ""}`, turnId: plan.turnId });
      return { why };
    } catch (e) {
      const { placeError, placeErrorMsg } = placeFail("generate.server.notOnMusicTrack", e);
      return { error: placeError, errorMsg: placeErrorMsg };
    }
  });
  // the queue only keeps one placement per item at a time: whoever awaits `next` gets its error
  placing.set(itemId, next.catch(() => {}));
  return next;
}

async function requestBody(projectId: string, item: GenerationItem, take: GenTake, ref: string): Promise<Record<string, unknown>> {
  const p = item.params;
  if (item.kind === "music") {
    const hooks = musicHooks();
    if (!hooks) throw new AppError("generate.server.musicNotReady");
    return hooks.requestBody({ model: item.model, prompt: item.prompt, label: item.label, music: item.music ?? {} }, take.credits, ref);
  }
  if (item.kind === "video") {
    return {
      model: item.model, prompt: item.prompt, resolution: p.resolution, duration: p.duration, aspect_ratio: p.aspect_ratio, audio: p.audio,
      max_credits: take.credits, client_ref: ref,
      ...(item.first ? { first_frame: await frameDataUrl(projectId, item.first.file) } : {}),
      ...(item.last ? { last_frame: await frameDataUrl(projectId, item.last.file) } : {}),
    };
  }
  // pictures have no platform-side budget: ask for the price again (not from memory) right before sending
  const refs = item.references ?? [];
  const now = await estimateCredits("image", item.model, p, { references: refs.length, promptChars: item.prompt.length, fresh: true });
  if (now > take.credits + 0.005) throw new PlatformError(`价格变了：现在约 ${now} 积分，确认的是 ${take.credits} 积分`, "over_budget", 409, { credits: now, max_credits: take.credits });
  return {
    model: item.model, prompt: item.prompt, size: p.size, resolution: p.resolution, quality: p.quality, n: 1, client_ref: ref,
    ...(refs.length ? { reference_images: await Promise.all(refs.map((r) => frameDataUrl(projectId, r.file))) } : {}),
  };
}

/** one import-and-place at a time per item: two versions finishing together must not both be placed */
const placing = new Map<string, Promise<unknown>>();

/**
 * Import a finished version (tagged ai-generated) and record it on the card before anything else can look. The first
 * version of an item that says where it goes is placed over the edit filling the frame; a video plays muted under the
 * speech unless the card asked for its sound. A placement that fails leaves the version in the project, noted.
 */
function addToProject(c: GenerationCenter, plan: GenPlan, itemId: string, takeId: string, path: string): Promise<{ assetId: string; placeError?: string; placeErrorMsg?: Msg }> {
  const next = (placing.get(itemId) ?? Promise.resolve()).then(async () => {
    const { services } = c;
    const author = authorOf(plan.by);
    const item = (await c.get(plan.projectId, plan.id)).items.find((i) => i.id === itemId);
    if (!item) throw new Error("找不到这一条");
    const p = await services.store.get(plan.projectId);
    const known = p.assets.find((a) => a.path === path);
    // tagged as it comes in (one undo step with the import); a file already in the project from before gets it now
    const asset = known ?? (await services.importMedia(plan.projectId, [path], { place: false, role: extname(path) === ".mp4" ? "footage" : "image", transcribe: false, author, keepCanvas: true, tags: ["ai-generated"] })).assets[0];
    if (!asset) throw new Error("生成的文件没能导入项目");
    if (!asset.tags.includes("ai-generated")) await services.store.edit(plan.projectId, [{ type: "updateAsset", assetId: asset.id, patch: { tags: [...asset.tags, "ai-generated"] } }], { author, label: `AI 生成：${item.label}`, turnId: plan.turnId });
    // recorded before the next version of this item looks at what is already placed
    await c.update(plan.projectId, plan.id, (pl) => { find(pl, takeId).take.assetId = asset.id; });
    if (item.replace) return { assetId: asset.id, ...(await intoClip(c, plan, item, takeId, asset, await services.store.get(plan.projectId))) };
    const versions = new Set([asset.id, ...item.results.map((t) => t.assetId).filter((x): x is string => Boolean(x))]);
    if (clipsShowing(p, versions).length) return { assetId: asset.id };
    if (item.after) {
      const placed = await afterClip(c, plan, item, asset, await services.store.get(plan.projectId));
      if (placed) return { assetId: asset.id, ...placed };
    }
    if (item.at === undefined) return { assetId: asset.id };
    // an extension that could not go after its clip keeps the length it was asked for
    const duration = asset.kind === "image" ? 3_000_000 : item.after ? Math.min(item.after.length, asset.duration) : asset.duration;
    const ops: OpInput[] = [{ type: "addClip", trackKind: "overlay", clip: { assetId: asset.id, start: Math.round(item.at * 1e6), duration, fit: "cover", ...(asset.kind === "video" ? { volume: item.volume ?? 0 } : {}) } }];
    try {
      await services.store.edit(plan.projectId, ops, { author, label: `AI 生成：${item.label}`, turnId: plan.turnId });
      return { assetId: asset.id };
    } catch (e) {
      return { assetId: asset.id, ...placeFail("generate.server.notPlaced", e) };
    }
  });
  // the queue only keeps one placement per item at a time: whoever awaits `next` gets its error
  placing.set(itemId, next.catch(() => {}));
  return next;
}

/**
 * A reroll asked from a clip: its first finished version goes into that clip, one undoable change — unless the clip is
 * gone or was changed meanwhile, when the version only joins the version strip and the card says why.
 */
async function intoClip(c: GenerationCenter, plan: GenPlan, item: GenItem, takeId: string, asset: Asset, p: Project): Promise<{ placeError?: string; placeErrorMsg?: Msg }> {
  const r = item.replace!;
  if (r.takeId || r.skipped || !isGeneration(item)) return {};
  const take = item.results.find((t) => t.id === takeId);
  const clip = p.tracks.flatMap((t) => t.clips).find((cl) => cl.id === r.clipId);
  const note = (patch: Partial<NonNullable<GenItem["replace"]>>) => c.update(plan.projectId, plan.id, (pl) => {
    const it = pl.items.find((i) => i.id === item.id);
    if (it?.replace) it.replace = { ...it.replace, ...patch };
  });
  // the clip shows this version already: it was swapped in before a restart cut this step off, not changed by the
  // user (task-runner.md 十 G8). What 撤销 puts back was noted before the swap
  if (clip?.assetId === asset.id) {
    if (item.kind !== "music") await recordSwap(c, plan.projectId, plan.id, takeId);
    await note({ takeId });
    return {};
  }
  const why = !clip ? "generate.server.skippedDeleted" : fingerprint(clip) !== r.fingerprint ? "generate.server.skippedChanged" : null;
  if (why) {
    const skippedMsg: Msg = { key: why, params: { n: String(take?.n ?? "?") } };
    await note({ skipped: sayMsg(skippedMsg), skippedMsg });
    return {};
  }
  try {
    const ops = await showIn(c, plan.projectId, item.kind, [clip!], asset);
    // the clip as it is goes on the version before it changes, so 撤销 can put it back even after a restart
    if (ops.length && item.kind !== "music") await noteSwap(c, plan.projectId, plan.id, takeId, clip!);
    if (ops.length) await c.services.store.edit(plan.projectId, ops, { author: authorOf(plan.by), label: `换成第 ${take?.n ?? "?"} ${versionWord(item.kind)}：${item.label}`, turnId: plan.turnId });
    if (ops.length && item.kind !== "music") await recordSwap(c, plan.projectId, plan.id, takeId, clip!);
    await note({ takeId });
    return {};
  } catch (e) {
    return placeFail("generate.server.notSwapped", e);
  }
}

/** What makes a clip look and sound the way it does: the part right after it gets the same. */
const LOOK = ["volume", "transform", "mask", "fit", "backdrop", "focus", "formats", "duck"] as const;

/**
 * An extension's first version: right after its clip on the same track, as
 * long as was dragged, looking the same — one undoable step (with moving the clip earlier, when it was dragged past
 * the start). When the clip is gone or the place was taken meanwhile: null, the card notes why, and it goes over the
 * edit at the card's time instead (moved earlier: into the media only).
 */
async function afterClip(c: GenerationCenter, plan: GenPlan, item: GenItem, asset: Asset, p: Project): Promise<{ placeError?: string; placeErrorMsg?: Msg } | null> {
  const a = item.after!;
  const shift = a.shift ?? 0;
  const hit = p.tracks.flatMap((t) => t.clips.map((clip) => ({ t, clip }))).find(({ clip }) => clip.id === a.clipId);
  // a file a little shorter than asked is slowed to fill the gap (unseen); a much shorter one leaves the rest of it
  const speed = asset.duration < a.length ? Math.max(0.9, asset.duration / a.length) : 1;
  const duration = Math.min(a.length, Math.floor(asset.duration / speed));
  // past the start of the file: the clip first moves earlier, then the new part follows it
  const from = hit ? hit.clip.start - shift : 0;
  const start = hit ? clipEnd(hit.clip) - shift : 0;
  const free = hit && !hit.t.locked && from >= 0 && !hit.t.clips.some((x) => x.id !== hit.clip.id && x.start < start + duration && clipEnd(x) > from);
  if (!hit || !free) {
    const movedMsg: Msg = { key: !hit ? "generate.server.movedDeleted" : hit.t.locked ? "generate.server.movedLocked" : shift ? "generate.server.movedBefore" : "generate.server.movedAfter" };
    const moved = sayMsg(movedMsg);
    await c.update(plan.projectId, plan.id, (pl) => {
      const it = pl.items.find((i) => i.id === item.id);
      if (it?.after) it.after = { ...it.after, moved, movedMsg };
    });
    return null;
  }
  const look = Object.fromEntries(LOOK.filter((k) => hit.clip[k] !== undefined).map((k) => [k, hit.clip[k]]));
  const ops: OpInput[] = [
    ...(shift ? [{ type: "moveClip" as const, clipId: hit.clip.id, start: from }] : []),
    { type: "addClip", trackId: hit.t.id, clip: { ...look, assetId: asset.id, start, duration, in: 0, speed } },
  ];
  const s = secondsText(a.length / 1e6);
  try {
    await c.services.store.edit(plan.projectId, ops, { author: authorOf(plan.by), label: shift ? `往前挪「${a.of}」${s} 秒，后面接上` : `接上「${a.of}」${s} 秒`, turnId: plan.turnId });
    return {};
  } catch (e) {
    return placeFail("generate.server.notJoined", e);
  }
}

/** The same, for a piece of music (one at a time per item, like placing). */
function intoClipOnce(c: GenerationCenter, plan: GenPlan, itemId: string, takeId: string, assetId: string): Promise<{ placeError?: string; placeErrorMsg?: Msg }> {
  const next = (placing.get(itemId) ?? Promise.resolve()).then(async () => {
    const item = (await c.get(plan.projectId, plan.id)).items.find((i) => i.id === itemId);
    const p = await c.services.store.get(plan.projectId);
    const asset = p.assets.find((a) => a.id === assetId);
    return item && asset ? intoClip(c, plan, item, takeId, asset, p) : {};
  });
  // the queue only keeps one placement per item at a time: whoever awaits `next` gets its error
  placing.set(itemId, next.catch(() => {}));
  return next;
}

/** After a restart: carry on with every approved version that had not finished (a submitted one is only followed). */
export async function resumeAll(c: GenerationCenter): Promise<number> {
  if (c.resumed) return 0;
  c.resumed = true;
  let n = 0;
  const projects = await c.services.store.list().catch((e: unknown) => { process.stderr.write(`继续生成：读不到项目列表：${String(e)}\n`); return []; });
  for (const proj of projects) {
    // paid reads a stop cut off go in the ledger as 可能已扣费 before any line of this project is read again
    const settled = await voiceHooks()?.recover?.(c.services, proj.id).catch((e: unknown) => { process.stderr.write(`没能记下 ${proj.id} 上次中断的配音：${String(e)}\n`); return 0; });
    if (settled) process.stdout.write(`上次中断的配音记进账本 ${settled} 笔（可能已扣费，${proj.id}）\n`);
    const plans = await c.list(proj.id).catch((e: unknown) => { process.stderr.write(`继续生成：读不到 ${proj.id} 的生成卡：${String(e)}\n`); return []; });
    for (const plan of plans) {
      for (const item of plan.items) {
        for (const take of item.results) {
          if (!ACTIVE_TAKE.includes(take.status)) continue;
          runTake(c, plan.projectId, plan.id, take.id, takeLabel(item, take.n));
          n++;
        }
      }
    }
    // paid versions whose ledger line could not be written then
    if (plans.some((p) => p.items.some((i) => i.results.some((t) => t.unrecorded)))) {
      void settleLedger(c, proj.id).then((k) => { if (k) process.stdout.write(`补记账本 ${k} 笔（${proj.id}）\n`); }, (e: unknown) => process.stderr.write(`补记账本失败：${String(e)}\n`));
    }
  }
  return n;
}
