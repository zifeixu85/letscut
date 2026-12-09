import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { nanoid } from "nanoid";
import { z } from "zod";
import { PRODUCT } from "../../core/product.ts";
import { checkSpend } from "../../core/generate/plan.ts";
import { clipEnd, type Asset, type Project } from "../../core/model.ts";
import { OpsBuilder, newGroup } from "../../core/visuals/packaging.ts";
import { TALK_TAG, TalkScope, photoAvatarClip, talkChunks, talkClipsOver, talkingOps, type Span } from "../../core/visuals/talking.ts";
import { timelineSentences } from "../../core/visuals/transcript.ts";
import { CACHE_DIR } from "../config.ts";
import { FFMPEG, probe } from "../media.ts";
import { run } from "../process.ts";
import { PlatformError, spentToday } from "../generate/client.ts";
import { readSettings, type Services } from "../services.ts";
import { recordUsage } from "../usage.ts";
import { emptiestCorner, footageAsset, type Meta } from "./actions.ts";
import { pickModel, pickResolution, pieceSeconds, talkPrice, talkingModels, talkingVideo, type TalkCharge, type TalkModel } from "./talking-platform.ts";
import { keepForProject } from "../base/project-media.ts";
import { AppError } from "../base/app-error.ts";

/** A talking photo: the speech cut into pieces, each sent with the photo to a lip-sync model on 平台, placed back. */

export const TalkInput = z.object({
  /** platform model code (万相数字人, HeyGen …); the account's default when omitted */
  model: z.string().min(1).max(80).regex(/^[\w.:-]+$/).optional(),
  /** one of the model's resolutions; its default when omitted */
  resolution: z.string().max(20).optional(),
  /** the photo; the project's photo avatar when omitted */
  photo: z.union([z.object({ assetId: z.string() }), z.object({ path: z.string().min(2) })]).optional(),
  /** "first": only the first piece of speech (a cheap test); "all": every piece; or a range in µs */
  scope: TalkScope.default("first"),
  mode: z.enum(["corner", "full"]).default("corner"),
  /** the user agreed to send this photo and voice to the service */
  consent: z.literal(true),
});
export type TalkInput = z.infer<typeof TalkInput>;

const TALK_WORK = join(CACHE_DIR, "talking", "work");
const TRY_SECONDS = 10;

/** The pieces of speech a run would send, each no longer than `maxSeconds`. */
export function talkPlan(p: Project, maxSeconds: number, scope: TalkInput["scope"]): Span[] {
  const sentences = timelineSentences(p).map((s) => ({ start: s.start, end: s.end }));
  const range = typeof scope === "object" ? scope : undefined;
  // a first try stays short (about 10 s) so testing a model costs little
  const max = scope === "first" ? Math.min(maxSeconds, TRY_SECONDS) : maxSeconds;
  const chunks = talkChunks(sentences, Math.floor(max * 1e6), { range });
  return scope === "first" ? chunks.slice(0, 1) : chunks;
}

const spanSeconds = (spans: Span[]) => spans.reduce((n, c) => n + (c.end - c.start) / 1e6, 0);
const round2 = (x: number) => Math.round(x * 100) / 100;

/** Today's limits from 「设置 › 云端生成」: a message when `credits` would go over them. */
async function overLimit(credits: number): Promise<string | undefined> {
  const s = await readSettings();
  const r = checkSpend(credits, { perCard: s.generationMaxPerCall, perDay: s.generationMaxPerDay, spentToday: await spentToday() });
  return r.ok ? undefined : r.message;
}

const NOT_OPEN = `${PRODUCT.platform.nameZh}还没开放「照片说话」的模型：开放后这里就能用`;

export interface TalkEstimate {
  /** ok; no_key: the platform is not connected; off: the platform offers no talking model to this account */
  platform: "ok" | "no_key" | "off" | "error";
  message?: string;
  models: TalkModel[];
  model?: string;
  resolution?: string;
  pieces: number;
  seconds: number;
  credits?: number;
  typicalSeconds?: number;
  crossBorder?: boolean;
  /** the project already has a photo avatar to use */
  photo: boolean;
  /** why it cannot run now (over the limits in settings) */
  blocked?: string;
}

/** What a run would send and cost (only the length of the speech is sent, to ask the price). */
export async function talkEstimate(p: Project, q: { model?: string; resolution?: string; scope: TalkInput["scope"] }): Promise<TalkEstimate> {
  const photo = Boolean(photoAvatarClip(p));
  const none = { models: [], pieces: 0, seconds: 0, photo };
  let list;
  try { list = await talkingModels(); } catch (e) {
    return { ...none, platform: e instanceof PlatformError && e.code === "no_key" ? "no_key" : "error", message: e instanceof Error ? e.message : String(e) };
  }
  const model = pickModel(list, q.model);
  if (!model) return { ...none, platform: "off", message: NOT_OPEN };
  const resolution = pickResolution(model, q.resolution);
  const chunks = talkPlan(p, pieceSeconds(model), q.scope);
  const seconds = spanSeconds(chunks);
  const base = { platform: "ok" as const, models: list.models, model: model.key, resolution, pieces: chunks.length, seconds: Math.round(seconds * 10) / 10, crossBorder: model.crossBorder, photo };
  if (!chunks.length) return base;
  try {
    const price = await talkPrice(model.key, resolution, seconds);
    return { ...base, credits: round2(price.credits), typicalSeconds: price.typicalSeconds, crossBorder: price.crossBorder || model.crossBorder, blocked: await overLimit(price.credits) };
  } catch (e) {
    // the purpose is open but none of its models is switched on yet (503 purpose_unconfigured): not a busy platform
    if (e instanceof PlatformError && e.code === "purpose_unconfigured") return { ...base, platform: "off", message: NOT_OPEN };
    return { ...base, platform: "error", message: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * The speech heard on the timeline in [start, end): the main picture's sound and voice tracks, as a mono wav
 * (what a lip-sync service listens to). Cached by what goes into it.
 */
export async function speechAudio(p: Project, span: Span): Promise<string> {
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const parts = p.tracks.filter((t) => (t.kind === "video" || t.kind === "voice") && !t.muted)
    .flatMap((t) => t.clips)
    .filter((c) => c.start < span.end && clipEnd(c) > span.start && c.volume !== 0)
    .map((c) => ({ c, a: c.assetId ? assets.get(c.assetId) : undefined }))
    .filter((x): x is { c: typeof x.c; a: Asset } => Boolean(x.a) && (x.a!.kind === "audio" || (x.a!.kind === "video" && x.a!.hasAudio)));
  if (!parts.length) throw new AppError("errors.visualsNoVoicePart");
  const dur = (span.end - span.start) / 1e6;
  const inputs: string[] = [];
  const chains: string[] = [];
  parts.forEach(({ c, a }, i) => {
    const from = Math.max(span.start, c.start);
    const to = Math.min(span.end, clipEnd(c));
    const srcIn = (c.in + (from - c.start) * c.speed) / 1e6;
    const srcLen = ((to - from) * c.speed) / 1e6;
    inputs.push("-ss", srcIn.toFixed(3), "-t", srcLen.toFixed(3), "-i", a.path);
    const tempo = Math.abs(c.speed - 1) > 1e-3 ? `,atempo=${Math.min(2, Math.max(0.5, c.speed)).toFixed(4)}` : "";
    chains.push(`[${i}:a]asetpts=PTS-STARTPTS${tempo},volume=${c.volume},aformat=sample_rates=44100:channel_layouts=mono,adelay=${Math.round((from - span.start) / 1000)}:all=1[a${i}]`);
  });
  const tail = `apad,atrim=0:${dur.toFixed(3)}[out]`;
  const mix = parts.length > 1 ? `${parts.map((_, i) => `[a${i}]`).join("")}amix=inputs=${parts.length}:normalize=0:dropout_transition=0,${tail}` : `[a0]${tail}`;
  const filter = `${chains.join(";")};${mix}`;
  const key = createHash("sha1").update(JSON.stringify([inputs, filter])).digest("hex").slice(0, 16);
  await mkdir(TALK_WORK, { recursive: true });
  const out = join(TALK_WORK, `speech-${key}.wav`);
  if (existsSync(out)) return out;
  const tmp = `${out}.${nanoid(5)}.wav`;
  try {
    await run(FFMPEG, ["-y", "-v", "error", ...inputs, "-filter_complex", filter, "-map", "[out]", "-ac", "1", "-ar", "44100", "-c:a", "pcm_s16le", tmp]);
    await rename(tmp, out);
  } finally {
    await rm(tmp, { force: true });
  }
  return out;
}

/** The photo as a jpg the services accept (short side at least 400 px, long side at most 2048 px, well under 10 MB). */
async function photoFile(a: Asset): Promise<string> {
  const key = createHash("sha1").update(`${a.path}|${a.width}x${a.height}`).digest("hex").slice(0, 16);
  await mkdir(TALK_WORK, { recursive: true });
  const out = join(TALK_WORK, `photo-${key}.jpg`);
  if (existsSync(out)) return out;
  const w = a.width ?? 0;
  const h = a.height ?? 0;
  const short = Math.min(w, h) || 1;
  const long = Math.max(w, h) || 1;
  const k = short < 400 ? 400 / short : long > 2048 ? 2048 / long : 1;
  const tmp = `${out}.${nanoid(5)}.jpg`;
  try {
    await run(FFMPEG, ["-y", "-v", "error", "-i", a.path, "-frames:v", "1", "-vf", `scale=${Math.round((w * k) / 2) * 2 || -2}:-2:flags=lanczos`, "-q:v", "2", tmp]);
    await rename(tmp, out);
  } finally {
    await rm(tmp, { force: true });
  }
  return out;
}

/** Writes a piece's charge in the project's ledger; a ledger that cannot be written never costs a video already paid for. */
const ledgerFor = (projectDir: string, piece: string, turnId?: string) => (c: TalkCharge): Promise<void> =>
  recordUsage(projectDir, {
    kind: "generate", source: PRODUCT.platform.nameZh, what: "talking", model: c.model, credits: c.credits, seconds: round2(c.seconds), ref: c.ref,
    label: `照片说话 ${piece}${c.unsure ? "，可能已扣费（没等到平台的结果）" : ""}`, ...(turnId ? { turnId } : {}),
  }).catch((e: unknown) => console.error("usage not recorded:", e));

/** Generate the talking clips for the chosen speech and place them (one undoable edit). */
export async function makeTalking(services: Services, projectId: string, input: TalkInput, report: (progress: number, message?: string) => void, meta: Omit<Meta, "label">) {
  const model = pickModel(await talkingModels(), input.model);
  if (!model) throw new Error(NOT_OPEN);
  if (input.model && model.key !== input.model) throw new AppError("errors.visualsTalkModelGone");
  const resolution = pickResolution(model, input.resolution);
  let p = await services.store.get(projectId);
  const photoId = input.photo ? await footageAsset(services, projectId, input.photo, { author: meta.author, label: "导入头像照片", turnId: meta.turnId }) : photoAvatarClip(p)?.assetId;
  if (!photoId) throw new AppError("errors.visualsPickPhoto");
  p = await services.store.get(projectId);
  const photo = p.assets.find((a) => a.id === photoId);
  if (photo?.kind !== "image") throw new AppError("errors.visualsPhotoOnly");
  if (!existsSync(photo.path)) throw new AppError("errors.visualsPhotoGone", { name: photo.name });
  const chunks = talkPlan(p, pieceSeconds(model), input.scope);
  if (!chunks.length) throw new AppError("errors.visualsNoSpeech");
  const price = await talkPrice(model.key, resolution, spanSeconds(chunks)).catch((e: unknown) => {
    throw e instanceof PlatformError && e.code === "purpose_unconfigured" ? new Error(NOT_OPEN) : e;
  });
  const over = await overLimit(price.credits);
  if (over) throw new Error(over);
  const photoPath = await photoFile(photo);
  const made: Array<{ asset: Asset; span: Span }> = [];
  let cached = 0;
  let credits = 0;
  for (const [i, span] of chunks.entries()) {
    const label = `第 ${i + 1}/${chunks.length} 段（${(span.start / 1e6).toFixed(1)}s，${((span.end - span.start) / 1e6).toFixed(1)} 秒）`;
    const step = (x: number, m?: string) => report((i + x) / chunks.length * 0.92, m && `${label}：${m}`);
    step(0, "准备声音");
    const audio = await speechAudio(p, span);
    const r = await talkingVideo({ model: model.key, resolution, photo: photoPath, audio }, { typicalSeconds: price.typicalSeconds, report: step, spent: ledgerFor(services.store.projectDir(projectId), label, meta.turnId) });
    if (r.cached) cached++;
    credits += r.credits;
    // a paid video: the project keeps it in its own folder, not only in the cache (server-base.md 10.5)
    const file = await keepForProject(r.file, services.store.projectDir(projectId), "talking");
    const known = p.assets.find((a) => a.path === file || a.path === r.file);
    const asset = known ?? { ...(await probe(file, "footage")), name: `说话头像 ${i + 1}.mp4`, tags: [TALK_TAG, model.name] };
    made.push({ asset, span });
  }
  report(0.95, "放到时间线上");
  const b = new OpsBuilder(p);
  const fresh = made.filter((m, i, all) => !p.assets.some((a) => a.id === m.asset.id) && all.findIndex((x) => x.asset.id === m.asset.id) === i).map((m) => m.asset);
  if (fresh.length) b.add([{ type: "addAssets", assets: fresh }]);
  // made again over the same speech: it takes the place of what was there
  const replaced = talkClipsOver(p, chunks);
  if (replaced.length) b.add([{ type: "removeClips", clipIds: replaced, ripple: false }]);
  const group = newGroup();
  const corner = photoAvatarClip(p) ? undefined : await emptiestCorner(p, 0.24, chunks.slice(0, 3).map((c) => Math.round(c.start / 1e5) / 10));
  talkingOps(b, made.map((m) => ({ assetId: m.asset.id, start: m.span.start, duration: m.span.end - m.span.start })), { mode: input.mode, corner, size: 0.24, group });
  const edit = await services.store.edit(projectId, b.ops, { author: meta.author, label: `照片说话（${model.name}，${made.length} 段）`, turnId: meta.turnId });
  return { version: edit.project.version, pieces: made.length, cached, seconds: Math.round(spanSeconds(chunks) * 10) / 10, credits: round2(credits), group, model: model.key, assetIds: [...new Set(made.map((m) => m.asset.id))] };
}
