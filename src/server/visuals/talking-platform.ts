import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { CACHE_DIR } from "../config.ts";
import { call, countSpend, download, follow, PlatformError, TaskId, type Task } from "../generate/client.ts";
import { serverLang, wordsOf } from "../base/words.ts";
import { AppError } from "../base/app-error.ts";

/**
 * 照片说话 through the AI platform (接入协议 4.4f): the platform holds the lip-sync services (万相数字人, HeyGen) and
 * their accounts; this app picks the model, the resolution and the speech, and asks the user's consent for each run.
 * Results are cached by content here, and the same piece sent again within a day returns the platform's own task
 * (client_ref), so running again does not pay again.
 */

export interface TalkModel {
  /** model code, or "talking" (the purpose) for an account that may not choose */
  key: string;
  name: string;
  vendor?: string;
  /** the service is outside China: the photo and the voice leave the country */
  crossBorder: boolean;
  /** longest piece of speech one request takes, seconds */
  maxSeconds: number;
  resolutions: string[];
  defaultResolution: string;
  /** credits per second of speech, by resolution */
  perSecond: Record<string, number>;
  typicalSeconds?: number;
}

export interface TalkModels { canChoose: boolean; default: string | null; models: TalkModel[] }

/** a piece the platform takes longer than this is still sent in shorter pieces, so one request stays a few MB */
const MAX_PIECE_SECONDS = 60;
const FALLBACK_MAX_SECONDS = 19.9;
const TYPICAL_SECONDS = 180;

const Param = z.object({ name: z.string(), values: z.array(z.unknown()).optional(), default: z.unknown().optional() });
const Entry = z.object({
  key: z.string().min(1).max(80).optional(), id: z.string().optional(), kind: z.string().optional(), label: z.string().optional(), display_name: z.string().optional(),
  vendor: z.string().optional(), per_second: z.record(z.string(), z.number()).optional(), params: z.array(Param).optional(),
  max_audio_seconds: z.number().positive().optional(), cross_border: z.boolean().optional(), typical_seconds: z.number().positive().optional(),
});
type Entry = z.infer<typeof Entry>;
const Listing = z.object({ choice: z.boolean().default(false), defaults: z.record(z.string(), z.string()).default({}), models: z.array(z.unknown()).default([]), data: z.array(z.unknown()).default([]) });

const entries = (list: unknown[]): Entry[] => list.flatMap((x) => { const r = Entry.safeParse(x); return r.success ? [r.data] : []; });

function toModel(x: Entry, key: string): TalkModel {
  const res = x.params?.find((p) => p.name === "resolution");
  const resolutions = (res?.values ?? Object.keys(x.per_second ?? {})).filter((v): v is string => typeof v === "string");
  return {
    key, name: x.display_name ?? x.label ?? key, vendor: x.vendor, crossBorder: x.cross_border ?? false,
    maxSeconds: x.max_audio_seconds ?? FALLBACK_MAX_SECONDS, resolutions,
    defaultResolution: typeof res?.default === "string" ? res.default : resolutions[0] ?? "",
    perSecond: x.per_second ?? {}, ...(x.typical_seconds ? { typicalSeconds: x.typical_seconds } : {}),
  };
}

let cache: { at: number; value: TalkModels } | null = null;
export const forgetTalkModels = () => { cache = null; };

/** The talking models this account may use; an account that may not choose gets the purpose itself. */
export async function talkingModels(): Promise<TalkModels> {
  if (cache && Date.now() - cache.at < 5 * 60_000) return cache.value;
  const m = Listing.parse(await call<unknown>("GET", "/v1/models", undefined, { retries: 2 }));
  const listed = entries(m.models).filter((x) => x.kind === "talking" && x.key).map((x) => toModel(x, x.key!));
  const purpose = entries(m.data).find((x) => x.id === "talking");
  const models = listed.length || !purpose ? listed : [toModel(purpose, "talking")];
  const value: TalkModels = { canChoose: m.choice, default: m.choice ? m.defaults.talking ?? null : purpose ? "talking" : null, models };
  cache = { at: Date.now(), value };
  return value;
}

/** The model a run uses: the one asked for, else the account's default, else the first one offered. */
export function pickModel(list: TalkModels, wanted?: string): TalkModel | undefined {
  const find = (k?: string | null) => (k ? list.models.find((m) => m.key === k) : undefined);
  return find(wanted) ?? find(list.default) ?? list.models[0];
}

export const pickResolution = (m: TalkModel, wanted?: string) => (wanted && m.resolutions.includes(wanted) ? wanted : m.defaultResolution || undefined);

/** Longest piece to send to this model. */
export const pieceSeconds = (m: TalkModel) => Math.min(m.maxSeconds, MAX_PIECE_SECONDS);

export interface TalkPrice { credits: number; typicalSeconds: number; crossBorder: boolean }

/** Price of `seconds` of speech (free to ask, nothing is sent but the length). */
export async function talkPrice(model: string, resolution: string | undefined, seconds: number): Promise<TalkPrice> {
  const r = await call<{ credits?: unknown; typical_seconds?: unknown; cross_border?: unknown }>("POST", "/v1/talking/estimate", { model, ...(resolution ? { resolution } : {}), seconds: Math.round(seconds * 100) / 100 }, { retries: 2 });
  if (typeof r.credits !== "number" || !Number.isFinite(r.credits)) throw new PlatformError(wordsOf(serverLang(), "errors.visualsNoPrice"), "no_price", 0, null, { key: "errors.visualsNoPrice" });
  return { credits: r.credits, typicalSeconds: typeof r.typical_seconds === "number" && r.typical_seconds > 0 ? r.typical_seconds : TYPICAL_SECONDS, crossBorder: r.cross_border === true };
}

/** Length of a wav file's sound, read from its header the way the platform prices it. */
export function wavSeconds(b: Buffer): number {
  if (b.length < 12 || b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WAVE") throw new AppError("errors.visualsNotWav");
  let byteRate = 0;
  for (let at = 12; at + 8 <= b.length;) {
    const id = b.toString("ascii", at, at + 4);
    const size = b.readUInt32LE(at + 4);
    if (id === "fmt " && at + 20 <= b.length) byteRate = b.readUInt32LE(at + 16);
    if (id === "data") return byteRate ? Math.min(size, b.length - at - 8) / byteRate : 0;
    at += 8 + size + (size % 2);
  }
  return 0;
}

export interface TalkPiece { model: string; resolution?: string; photo: string; audio: string }

const TALK_DIR = join(CACHE_DIR, "talking");

/** Content key of one piece: same photo, same speech, same model and resolution = same video. */
export async function talkKey(piece: TalkPiece, photo?: Buffer, audio?: Buffer): Promise<string> {
  const h = createHash("sha1").update(`${piece.model}|${piece.resolution ?? ""}|`);
  h.update(photo ?? await readFile(piece.photo));
  h.update("|");
  h.update(audio ?? await readFile(piece.audio));
  return h.digest("hex").slice(0, 20);
}

const dataUrl = (type: string, b: Buffer) => `data:${type};base64,${b.toString("base64")}`;
const errorCode = (e: unknown) => (e instanceof PlatformError ? e.code : "");
const answerLost = (e: unknown) => ["timeout", "unreachable"].includes(errorCode(e));

/** One piece the platform charged for, or (`unsure`) may have: what the project's ledger writes down. */
export interface TalkCharge { ref: string; model: string; credits: number; seconds: number; unsure?: boolean }

/**
 * The talking video for one piece of speech: from the cache, or priced, counted against today's limit, generated on
 * the platform and downloaded once. The photo must be a jpg and the speech a wav (what speechAudio and photoFile make).
 * `spent` hears of every charge: once the platform says the video is done, before the file is fetched, so a failed
 * download is still written down; and when nobody knows, because the answer was lost or a task it took never ended.
 * Only a refusal and a task the platform failed are certain to cost nothing. The cache costs nothing and says nothing.
 */
export async function talkingVideo(piece: TalkPiece, opts: { typicalSeconds?: number; report: (x: number, message: string) => void; spent: (charge: TalkCharge) => Promise<void> }): Promise<{ file: string; cached: boolean; credits: number }> {
  const [photo, audio] = await Promise.all([readFile(piece.photo), readFile(piece.audio)]);
  const key = await talkKey(piece, photo, audio);
  await mkdir(TALK_DIR, { recursive: true });
  const file = join(TALK_DIR, `${piece.model.replace(/[^\w.-]/g, "_")}-${key}.mp4`);
  if (existsSync(file)) return { file, cached: true, credits: 0 };
  const seconds = wavSeconds(audio);
  const price = await talkPrice(piece.model, piece.resolution, seconds);
  const ref = `talk:${key}`;
  await countSpend(ref, price.credits);
  let task: Task | undefined;
  try {
    opts.report(0.02, "发送照片和这段声音");
    task = await call<Task>("POST", "/v1/talking/generations", {
      model: piece.model, ...(piece.resolution ? { resolution: piece.resolution } : {}),
      image: dataUrl("image/jpeg", photo), audio: dataUrl("audio/wav", audio), consent: true,
      // the user agreed to this price; the platform's own reading of the length may differ in the last digit
      max_credits: Math.ceil(price.credits * 101 + 1) / 100, client_ref: ref,
    }, { timeoutMs: 120_000, retries: 6 });
    TaskId.parse(task.id);
    // this card shows plain words: the platform's table words are said in the server's language
    if (task.status !== "succeeded") task = await follow(`/v1/talking/generations/${encodeURIComponent(task.id)}`, opts.typicalSeconds ?? price.typicalSeconds, (x, m) => opts.report(x, typeof m === "string" ? m : wordsOf(serverLang(), m.key, m.params)));
  } catch (e) {
    // refused or failed on the platform: nothing was charged. A lost answer may still be running there, so it stays counted.
    if (!answerLost(e)) await countSpend(ref, price.credits, true);
    const taken = task !== undefined && errorCode(e) !== "failed";
    if (answerLost(e) || taken) await opts.spent({ ref, model: piece.model, credits: price.credits, seconds, unsure: true });
    throw e;
  }
  const credits = task.billing?.credits ?? price.credits;
  await opts.spent({ ref, model: task.billing?.model ?? piece.model, credits, seconds });
  const url = task.videos?.[0]?.url;
  if (!url) throw new PlatformError(wordsOf(serverLang(), "errors.visualsNoVideoUrl"), "no_result", 0, null, { key: "errors.visualsNoVideoUrl" });
  opts.report(0.95, "下载生成的视频");
  await download(url, file);
  return { file, cached: false, credits };
}
