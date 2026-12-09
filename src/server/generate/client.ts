import { createHash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { chmod, copyFile, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { dirname, extname, join, parse, sep } from "node:path";
import { Readable } from "node:stream";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebStream } from "node:stream/web";
import { z } from "zod";
import type { ModelInfo } from "../../core/generate/models.ts";
import { lyricsOf, type GenKind, type GenParams, type MusicParams } from "../../core/generate/plan.ts";
import type { Asset, Project } from "../../core/model.ts";
import { chatFilesDir } from "../chat-files.ts";
import { DATA_ROOT } from "../config.ts";
import { refusePaidInDev } from "../dev-ai.ts";
import { FFMPEG, probe } from "../media.ts";
import { run } from "../process.ts";
import { keychain } from "../base/keychain.ts";
import { DEFAULT_PLATFORM_URL, EDITION } from "../../core/edition/index.ts";
import { PRODUCT } from "../../core/product.ts";
import type { CloudSource } from "../../core/keys/units.ts";
import { hasOwnKeys, keysCall } from "../keys/router.ts";
import { VendorError } from "../keys/types.ts";
import { readSettings } from "../services.ts";
import { writeAtomic } from "../base/json-file.ts";
import { ensureRoom } from "../base/disk.ts";
import type { Msg } from "../../core/tasks.ts";
import { AppError } from "../base/app-error.ts";
import { serverLang, wordsOf } from "../base/words.ts";

/**
 * The AI platform's client (its 接入协议 4.4, 4.4b): the only code that talks to the platform.
 * The access key stays on this Mac — in the login Keychain (or AICUT_PLATFORM_KEY) — and only this server sends it;
 * the editor page and the AI's processes never see it. Spending goes through src/server/generate (a card the user
 * approves); this file prices, submits, follows and downloads.
 */

/** The platform this build may use (the private build only; the share build has none, docs/keys.md). */
export const DEFAULT_PLATFORM: string | null = DEFAULT_PLATFORM_URL;
const SERVICE = PRODUCT.storage.keychainPlatform;
const KEY_FILE = join(DATA_ROOT, "secrets", "platform-keys.json");
export const GENERATED = join(DATA_ROOT, "generated");
const VERSION = "2.0";

export class PlatformError extends Error {
  /** the same as table words, when it has them (a Key service's refusal): people read these in their language */
  readonly words?: Msg;
  constructor(message: string, readonly code: string, readonly status = 0, readonly details: Record<string, unknown> | null = null, words?: Msg) {
    super(message);
    if (words) this.words = words;
  }
}

// ---------- key ----------

/**
 * One key per platform address (the Keychain account is the address): pointing the app at another address never
 * sends this key there. Only definite answers are cached; a Keychain that did not answer is asked again next time.
 */
const keys = new Map<string, string | null>();
// null: the Keychain did not answer (timed out, could not start); readKeyStatus takes it for 「unreadable this time」,
// never for 「no key」, and does not cache it
// On Windows the same calls go to a DPAPI-encrypted file instead (base/keychain.ts), so the key is never left in a
// plain file there (chmod 0600 means nothing on Windows)
const security = (args: string[], input?: string) => keychain(args, input);

async function keyFile(): Promise<Record<string, string>> {
  try { return JSON.parse(await readFile(KEY_FILE, "utf8")) as Record<string, string>; } catch { return {}; }
}

/**
 * What reading the key gave: the key; a definite「no key here」(the Keychain's「item not found」, exit 44, and no file);
 * or a Keychain that did not answer this time (locked, busy, timed out). Those two are different (from
 * 2026-11-12 20:00: a key that is there but could not be read must not be taken for no key).
 */
export type KeyRead = { key: string } | { missing: true } | { unreadable: true };

/** Said when the Keychain did not answer: the key is there, ask again. */
export const KEY_UNREADABLE = `暂时读不到${PRODUCT.platform.nameZh}的接入密钥（钥匙串这一下没有应答），请稍后重试`;

export async function readKeyStatus(origin: string): Promise<KeyRead> {
  if (process.env.AICUT_PLATFORM_KEY) return { key: process.env.AICUT_PLATFORM_KEY.trim() };
  if (keys.has(origin)) { const k = keys.get(origin)!; return k ? { key: k } : { missing: true }; }
  const r = await security(["find-generic-password", "-s", SERVICE, "-a", origin, "-w"]);
  const answered = r?.code === 0 || r?.code === 44;
  const key = (r?.code === 0 && r.stdout.trim()) || (await keyFile())[origin] || null;
  if (key || answered) keys.set(origin, key);
  if (key) return { key };
  return answered ? { missing: true } : { unreadable: true };
}

/** For tests: forget every key read (the next read asks the Keychain again). */
export const forgetKeysRead = (): void => { keys.clear(); };

/** The key for an address, or null (no key, or not readable this time: readKeyStatus tells which). */
export async function readKey(origin: string): Promise<string | null> {
  const r = await readKeyStatus(origin);
  return "key" in r ? r.key : null;
}

/** a platform access key: one of the product's prefixes (src/core/product.ts), "_", then 16–200 letters, digits, "_" or "-" */
export const KeyInput = z.string().trim().regex(new RegExp(`^(${PRODUCT.platformKeyPrefixes.join("|")})_[A-Za-z0-9_-]{16,200}$`), `接入密钥应以 ${PRODUCT.platformKeyPrefixes[0]}_ 开头`);

/** Save (or with null remove) the key for an address: login Keychain first, a 0600 file only when it refuses. */
export async function saveKey(origin: string, key: string | null): Promise<void> {
  if (process.platform === "win32") return saveKeyOnWindows(origin, key);
  await security(["delete-generic-password", "-s", SERVICE, "-a", origin]);
  const file = await keyFile();
  if (origin in file) {
    delete file[origin];
    await writeAtomic(KEY_FILE, JSON.stringify(file), 0o600);
  }
  keys.delete(origin);
  if (!key) return;
  const k = KeyInput.parse(key);
  // given to `security` on stdin, never on a command line other processes can read
  await security(["-i"], `add-generic-password -U -s "${SERVICE}" -a "${origin}" -l "${PRODUCT.name} 平台接入密钥" -w ${k}\n`);
  const check = await security(["find-generic-password", "-s", SERVICE, "-a", origin, "-w"]);
  if (check?.stdout.trim() !== k) {
    await mkdir(join(DATA_ROOT, "secrets"), { recursive: true, mode: 0o700 });
    await writeAtomic(KEY_FILE, JSON.stringify({ ...file, [origin]: k }), 0o600);
    await chmod(KEY_FILE, 0o600);
  }
  keys.set(origin, k);
}

/**
 * Windows: the new key is stored and read back before anything is taken away, so a store that refuses (base/keychain.ts)
 * leaves the key that was there and the user is told; never a plain file, which no file mode keeps to this user (as for
 * their own keys, keys/store.ts), so there is none to clear either. The DPAPI store replaces a key in one write (-U).
 */
async function saveKeyOnWindows(origin: string, key: string | null): Promise<void> {
  keys.delete(origin);
  const k = key ? KeyInput.parse(key) : null;
  if (k) {
    await security(["-i"], `add-generic-password -U -s "${SERVICE}" -a "${origin}" -l "${PRODUCT.name} 平台接入密钥" -w ${k}\n`);
    const check = await security(["find-generic-password", "-s", SERVICE, "-a", origin, "-w"]);
    if (check?.stdout.trim() !== k) throw new AppError("errors.keysNotStored", { status: 503 });
  } else {
    await security(["delete-generic-password", "-s", SERVICE, "-a", origin]);
  }
  if (k) keys.set(origin, k);
}

// ---------- requests ----------

const FRIENDLY: Record<string, string> = {
  invalid_key: "平台接入密钥无效或已作废：在「设置 › 云端生成」里换一把新的",
  tenant_suspended: "平台账号已暂停，请联系平台管理员",
  purpose_not_allowed: "平台还没给这个账号开通这项能力",
  model_not_allowed: "这个模型没有对你的账号开放，换一个模型",
  model_choice_off: "这个账号不能自选模型：不指定模型，用平台默认的即可",
  queue_full: "平台上这个模型排队的人太多，请稍后再试",
  media_limit: "同时在生成的图片和视频太多了，等前面的完成",
  tenant_moved: "平台地址变了：在设置里把平台地址改成新地址",
};

/** HTTPS only (plain HTTP just for a test server on this Mac) */
export const secure = (u: URL) => u.protocol === "https:" || (u.protocol === "http:" && ["127.0.0.1", "localhost"].includes(u.hostname));

/** The platform address (its origin): the key belongs to it. */
export async function platformBase(): Promise<string> {
  const at = EDITION === "share" ? null : (await readSettings()).platformUrl ?? DEFAULT_PLATFORM;
  if (!at) throw new PlatformError(`这个版本不接${PRODUCT.platform.nameZh}：云端功能用你自己的 Key，在「设置 › 我的 Key」里填`, "no_platform");
  const u = new URL(at);
  if (!secure(u)) throw new PlatformError("平台地址必须是 https://", "bad_url");
  return u.origin;
}

/**
 * Who pays the cloud features (docs/keys.md): the share build always uses the user's own keys. The private build uses
 * the platform as it always has, unless it has no platform key but does have own keys (AICUT_CLOUD=keys forces them,
 * for tests); with neither it stays on the platform and says to connect it, as before. A platform key that is there
 * but could not be read this time keeps the platform (the call says to try again): own keys are never switched to
 * quietly (「平台还没有开通配音」 for a while, 2026-11-12).
 */
export async function cloudSource(): Promise<CloudSource> {
  if (EDITION === "share" || process.env.AICUT_CLOUD === "keys") return "keys";
  const base = await platformBase().catch(() => null);
  if (base && !("missing" in (await readKeyStatus(base)))) return "platform";
  return (await hasOwnKeys()) ? "keys" : "platform";
}

/** A request answered with the user's own keys, failing the way platform requests fail. */
async function viaKeys<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
  try {
    return await keysCall<T>(method, path, body);
  } catch (e) {
    if (e instanceof VendorError) throw new PlatformError(e.message, e.code, e.status, null, e.words);
    throw e;
  }
}

/** A request that is charged (a generation, a line read, a voice cloned); estimates and GETs are not. */
export const paidRequest = (method: string, path: string): boolean =>
  method === "POST" && /^\/v1\/(?:[\w-]+\/generations|audio\/speech|audio\/voices)$/.test(path.split("?")[0]!);

export async function call<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown, opts: { timeoutMs?: number; actor?: string; retries?: number } = {}): Promise<T> {
  // a dev data folder does not spend unless paid work was switched on there (src/server/dev-ai.ts); the window gate
  // has nothing to do with it (AICUT_WINDOW_GATE=off does not get past this)
  if (paidRequest(method, path)) refusePaidInDev("花钱的生成、配音和复刻");
  if ((await cloudSource()) === "keys") return viaKeys<T>(method, path, body);
  const base = await platformBase();
  const read = await readKeyStatus(base);
  if ("unreadable" in read) throw new PlatformError(KEY_UNREADABLE, "key_unreadable");
  if (!("key" in read)) throw new PlatformError(`还没有连接${PRODUCT.platform.nameZh}：在「设置 › 云端生成」里填入接入密钥`, "no_key");
  const key = read.key;
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(base + path, {
        method,
        redirect: "manual",
        signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
        headers: {
          Authorization: `Bearer ${key}`,
          "User-Agent": `aicut-workbench/${VERSION}`,
          "X-Client-Actor": encodeURIComponent(opts.actor ?? PRODUCT.name),
          "X-Client-Purpose": "creation",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      const timeout = e instanceof Error && e.name === "TimeoutError";
      throw new PlatformError(timeout ? "平台太久没有回应（这次可能已经提交，请稍后看看结果）" : `连不上${PRODUCT.platform.nameZh}：${e instanceof Error ? e.message : String(e)}`, timeout ? "timeout" : "unreachable");
    }
    if (res.status >= 300 && res.status < 400) throw new PlatformError("平台地址不对（被重定向了），请检查设置里的平台地址", "redirect", res.status);
    const text = await res.text().catch(() => "");
    let parsed: unknown = {};
    try { parsed = text.trim() ? JSON.parse(text) : {}; } catch { parsed = undefined; }
    // a 2xx that is not the platform's JSON (a page from a proxy or the network on the way) is not an empty answer:
    // read as {}, a list of models came back empty and said a feature was not open
    if (res.ok && parsed === undefined) throw new PlatformError("平台这次的回应不是正常数据（可能被网络或代理拦了一下），请稍后重试", "bad_answer", res.status);
    const data = (parsed ?? {}) as T & { error?: string; code?: string; details?: Record<string, unknown> | null };
    if (res.ok) return data;
    const code = data.code ?? `http_${res.status}`;
    // 429 and "busy before calling upstream" cost nothing and may be retried (protocol §7)
    const free = res.status === 429 || ["platform_busy", "provider_unavailable", "purpose_unconfigured"].includes(code);
    if (free && attempt < (opts.retries ?? 0)) {
      const wait = Number(res.headers.get("retry-after") ?? data.details?.retry_after ?? 2 ** attempt);
      await new Promise((r) => setTimeout(r, Math.min(30, Math.max(1, wait)) * 1000));
      continue;
    }
    const d = data.details ?? null;
    const message = code === "insufficient_credits" ? `平台积分不够（这次要 ${d?.needed ?? "?"} 积分，现在可用 ${d?.available ?? "?"}）：请充值后再试`
      : code === "over_budget" ? `价格变了：现在要 ${d?.credits ?? "?"} 积分，超过了确认的 ${d?.max_credits ?? "?"} 积分。请在卡片上重新确认`
      : FRIENDLY[code] ?? data.error ?? `平台返回错误 ${res.status}`;
    throw new PlatformError(message, code, res.status, d);
  }
}

// ---------- models ----------

/** a list of values, or (music duration, 接入协议 4.4e) a range */
interface PlatformParam { name: string; values?: unknown[]; default?: unknown; priced?: boolean; min?: number; max?: number }
interface PlatformModel {
  key: string; kind: string; label?: string; display_name?: string; intro?: string; modes?: string[]; params?: PlatformParam[];
  per_second?: Record<string, number>; per_image?: number; per_tier?: Record<string, number>;
  per_call?: number; outputs_per_call?: number; exact_duration?: boolean; typical_seconds?: number; commercial?: boolean | null; license_note?: string;
}
interface ModelsResponse { choice: boolean; defaults: Record<string, string>; models: PlatformModel[]; data: Array<{ id: string; kind: string; label: string; model_key?: string; display_name?: string; params?: PlatformParam[]; per_second?: Record<string, number>; modes?: string[] }> }

let modelsCache: { at: number; value: ModelsResponse } | null = null;
async function models(): Promise<ModelsResponse> {
  if (modelsCache && Date.now() - modelsCache.at < 5 * 60_000) return modelsCache.value;
  const value = await call<ModelsResponse>("GET", "/v1/models", undefined, { retries: 2 });
  modelsCache = { at: Date.now(), value };
  return value;
}
export const forgetModels = () => { modelsCache = null; };

export interface GenerationModels {
  canChoose: boolean;
  video: { enabled: boolean; default: string | null; models: ModelInfo[] };
  image: { enabled: boolean; default: string | null; models: ModelInfo[] };
  /** AI 音乐 (when the platform offers it to this account) */
  music: { enabled: boolean; default: string | null; models: ModelInfo[] };
}

/** What the AI and the card need to pick a model: per kind, the default and (when this account may choose) the choices. */
export async function generationModels(): Promise<GenerationModels> {
  const m = await models();
  const param = (p: PlatformParam) => ({ name: p.name, values: p.values ?? [], default: p.default, ...(p.min !== undefined ? { min: p.min } : {}), ...(p.max !== undefined ? { max: p.max } : {}) });
  const info = (x: PlatformModel, kind: GenKind): ModelInfo => ({
    key: x.key, kind, name: x.display_name ?? x.label ?? x.key, intro: x.intro, modes: x.modes, ...(x.commercial !== undefined ? { commercial: x.commercial } : {}),
    params: x.params?.map(param),
    ...(x.per_second ? { creditsPerSecond: x.per_second } : {}), ...(x.per_image ? { creditsPerImage: x.per_image } : {}), ...(x.per_tier ? { creditsPerTier: x.per_tier } : {}),
    ...(x.per_call !== undefined ? { creditsPerCall: x.per_call } : {}), ...(x.outputs_per_call ? { outputsPerCall: x.outputs_per_call } : {}),
    ...(x.exact_duration !== undefined ? { exactDuration: x.exact_duration } : {}), ...(x.typical_seconds ? { typicalSeconds: x.typical_seconds } : {}),
    ...(x.license_note ? { licenseNote: x.license_note } : {}),
  });
  const purpose = (id: string) => m.data.find((d) => d.id === id);
  // an account that may not choose calls the purpose itself; its parameters come with the purpose
  const own = (kind: GenKind): ModelInfo[] => {
    const listed = m.models.filter((x) => x.kind === kind).map((x) => info(x, kind));
    const p = purpose(kind);
    if (listed.length || !p) return listed;
    return [{ key: kind, kind, name: p.display_name ?? p.label, params: p.params?.map(param), modes: p.modes, ...(p.per_second ? { creditsPerSecond: p.per_second } : {}) }];
  };
  return {
    canChoose: m.choice,
    video: { enabled: Boolean(purpose("video")), default: m.choice ? m.defaults.video ?? null : "video", models: own("video") },
    image: { enabled: Boolean(purpose("image")), default: m.choice ? m.defaults.image ?? null : "image", models: own("image") },
    music: { enabled: Boolean(purpose("music")), default: m.choice ? m.defaults.music ?? null : "music", models: own("music") },
  };
}

// ---------- prices ----------

const prices = new Map<string, { at: number; credits: number }>();

/**
 * Price of one version (credits, free to ask). The same question within 5 minutes is answered from memory while the
 * user edits a card; `fresh` asks the platform again (approving, and the check right before a picture is sent).
 */
export async function estimateCredits(kind: GenKind, model: string, p: GenParams, extra: { first?: boolean; last?: boolean; references?: number; promptChars?: number; music?: MusicParams; fresh?: boolean } = {}): Promise<number> {
  const body = kind === "video"
    ? { model, resolution: p.resolution, duration: p.duration, aspect_ratio: p.aspect_ratio, audio: p.audio, first_frame: extra.first || undefined, last_frame: extra.last || undefined }
    : kind === "music"
      ? { model, duration: extra.music?.duration, instrumental: !lyricsOf(extra.music), ...(lyricsOf(extra.music) ? { lyrics: lyricsOf(extra.music) } : {}) }
      : { model, size: p.size, resolution: p.resolution, quality: p.quality, references: extra.references ?? 0, prompt_chars: Math.max(1, extra.promptChars ?? 200), n: 1 };
  const key = JSON.stringify([kind, body]);
  const hit = prices.get(key);
  if (hit && !extra.fresh && Date.now() - hit.at < 5 * 60_000) return hit.credits;
  const r = await call<{ credits: number }>("POST", `${ENDPOINT[kind]}/estimate`, body, { retries: 2 });
  if (typeof r.credits !== "number" || !Number.isFinite(r.credits)) throw new PlatformError("平台没有给出价格", "no_price");
  prices.set(key, { at: Date.now(), credits: r.credits });
  return r.credits;
}

// ---------- frames ----------

const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };
export const framesDir = (projectId: string) => join(GENERATED, projectId, "frames");
const FRAME_NAME = /^[0-9a-f]{16}\.(png|jpg|jpeg|webp)$/;

/** A saved still of a project, by its file name (null when the name is not one of ours). */
export function framePath(projectId: string, name: string): string | null {
  return FRAME_NAME.test(name) && /^[\w-]+$/.test(projectId) ? join(framesDir(projectId), name) : null;
}

/** The picture on the timeline at `t` (seconds): the top visual clip there. */
function frameSource(p: Project, t: number): { asset: Asset; sourceUs: number } {
  const us = Math.round(t * 1e6);
  for (const kind of ["overlay", "video"] as const) {
    for (const track of p.tracks.filter((x) => x.kind === kind && !x.hidden)) {
      const clip = track.clips.find((c) => c.assetId && c.start <= us && us < c.start + c.duration);
      const asset = clip && p.assets.find((a) => a.id === clip.assetId);
      if (!clip || !asset || (asset.kind !== "video" && asset.kind !== "image")) continue;
      return { asset, sourceUs: asset.kind === "image" ? 0 : clip.in + (us - clip.start) * clip.speed };
    }
  }
  throw new Error(`时间线 ${t} 秒处没有画面`);
}

/**
 * Save the still a request will send — a timeline time (that frame of the edit) or a picture file — into the
 * project's frames folder, so the card can show it and a later version sends the very same picture. A file must be a
 * real png / jpg / webp (not a link) that belongs to the project: one of its image assets, or a picture the user
 * attached in its chat. Anything else could carry a file of this Mac to the platform that the user never chose.
 */
export async function saveFrame(p: Project, f: string | number, projectDir: string): Promise<{ file: string; at?: number; from?: string }> {
  await mkdir(framesDir(p.id), { recursive: true });
  if (typeof f === "number") {
    const { asset, sourceUs } = frameSource(p, f);
    // a picture in another format (HEIC …) is converted like a video frame
    if (asset.kind === "image") {
      const still = await copyStill(p.id, asset.path).catch(() => null);
      if (still) return { ...still, at: f };
    }
    return { file: await grab(p.id, asset, sourceUs), at: f };
  }
  await assertProjectPicture(p, f, projectDir);
  return { ...(await copyStill(p.id, f)), from: f };
}

/** The first bytes of a png, jpg or webp. */
async function isPicture(path: string): Promise<boolean> {
  const fh = await open(path, "r");
  try {
    const { buffer, bytesRead } = await fh.read(Buffer.alloc(12), 0, 12, 0);
    const b = buffer.subarray(0, bytesRead);
    const png = b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const jpg = b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    const webp = b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP";
    return png || jpg || webp;
  } finally {
    await fh.close();
  }
}

async function assertProjectPicture(p: Project, path: string, projectDir: string): Promise<void> {
  const link = await lstat(path).catch(() => null);
  if (!link?.isFile()) throw new Error(`参考图要是一个图片文件（不能是链接）：${path}`);
  const real = await realpath(path);
  const assets = await Promise.all(p.assets.filter((a) => a.kind === "image").map((a) => realpath(a.path).catch(() => null)));
  const attached = await realpath(chatFilesDir(projectDir)).catch(() => null);
  const ok = assets.includes(real) || (attached !== null && real.startsWith(`${attached}${sep}`));
  if (!ok) throw new Error(`参考图只能用项目里的图片素材，或在对话里发来的图片：先用 import_media 导入「${path}」`);
  if (!(await isPicture(real))) throw new Error(`这个文件不是 png / jpg / webp 图片：${path}`);
}

/** The first frame of a generated video, saved as a still (a reroll to the final tier starts from it). */
export const firstFrame = (projectId: string, asset: Asset): Promise<{ file: string; from: string }> => frameAt(projectId, asset, 0);

/** The frame of a video at a point of its file (µs), saved as a still. */
export async function frameAt(projectId: string, asset: Asset, sourceUs: number): Promise<{ file: string; from: string }> {
  await mkdir(framesDir(projectId), { recursive: true });
  return { file: await grab(projectId, asset, sourceUs), from: asset.name };
}

/**
 * The very last frame of a video, saved as a still (「AI 接着生成」 starts from it): its last half second is decoded and
 * each frame written over the one before, as a seek to the exact end finds no frame.
 */
export async function lastFrame(projectId: string, asset: Asset): Promise<{ file: string; from: string }> {
  await mkdir(framesDir(projectId), { recursive: true });
  const name = `${createHash("sha1").update(`${asset.path}|last`).digest("hex").slice(0, 16)}.jpg`;
  const out = join(framesDir(projectId), name);
  if (!existsSync(out)) await run(FFMPEG, ["-y", "-v", "error", "-sseof", "-0.5", "-i", asset.path, "-vf", "scale='min(1920,iw)':-2", "-q:v", "2", "-update", "1", out]);
  return { file: name, from: asset.name };
}

async function grab(projectId: string, asset: Asset, sourceUs: number): Promise<string> {
  const name = `${createHash("sha1").update(`${asset.path}|${sourceUs}`).digest("hex").slice(0, 16)}.jpg`;
  const out = join(framesDir(projectId), name);
  if (!existsSync(out)) await run(FFMPEG, ["-y", "-v", "error", "-ss", (sourceUs / 1e6).toFixed(3), "-i", asset.path, "-frames:v", "1", "-vf", "scale='min(1920,iw)':-2", "-q:v", "2", out]);
  return name;
}

async function copyStill(projectId: string, path: string): Promise<{ file: string }> {
  const ext = extname(path).toLowerCase();
  if (!IMAGE_TYPES[ext]) throw new Error(`首尾帧和参考图要用 png / jpg / webp 图片：${path}`);
  const info = await stat(path);
  if (!info.isFile()) throw new Error(`找不到图片：${path}`);
  if (info.size > 10_000_000) throw new Error("图片太大（超过 10 MB），请先缩小");
  const name = `${createHash("sha1").update(await readFile(path)).digest("hex").slice(0, 16)}${ext === ".jpeg" ? ".jpg" : ext}`;
  const out = join(framesDir(projectId), name);
  if (!existsSync(out)) await copyFile(path, out);
  return { file: name };
}

/** A saved still as the data URL the platform takes. */
export async function frameDataUrl(projectId: string, name: string): Promise<string> {
  const path = framePath(projectId, name);
  if (!path) throw new Error("首尾帧文件名不对");
  return `data:${IMAGE_TYPES[extname(path).toLowerCase()]};base64,${(await readFile(path)).toString("base64")}`;
}

// ---------- tasks ----------

export interface Task { id: string; status: "queued" | "running" | "succeeded" | "failed"; progress?: number; queue?: { ahead?: number; estimated_wait_seconds?: number }; videos?: Array<{ url: string }>; images?: Array<{ url: string }>; audios?: Array<{ url: string; seconds?: number; title?: string }>; error?: string | { message?: string }; expires_at?: string; billing?: { credits: number; balance?: number; model?: string } }

/** each kind's platform endpoints (接入协议 4.4, 4.4b; music as the AI 音乐 session proposed it to the platform) */
const ENDPOINT: Record<GenKind, string> = { video: "/v1/videos", image: "/v1/images", music: "/v1/music" };
export const TaskId = z.string().regex(/^[A-Za-z0-9_-]{4,80}$/, "平台返回的任务号格式不对");
export const taskPath = (kind: GenKind, id: string) => `${ENDPOINT[kind]}/generations/${encodeURIComponent(id)}`;

/** Submit one version. `client_ref` makes a resubmission return the same task instead of paying again. */
export async function submit(kind: GenKind, body: Record<string, unknown>, actor: string): Promise<Task> {
  const t = await call<Task>("POST", `${ENDPOINT[kind]}/generations`, kind === "image" ? { ...body, async: true } : body, { timeoutMs: 60_000, retries: 6, actor });
  TaskId.parse(t.id);
  return t;
}

/** Poll a platform task until it ends, reporting queue position and progress. Network hiccups are waited out. */
export async function follow(path: string, typicalSeconds: number, report: (x: number, msg: string | Msg) => void, onStatus?: (s: Task["status"]) => void): Promise<Task> {
  const started = Date.now();
  let runningSince = 0;
  let misses = 0;
  let last: Task["status"] | null = null;
  for (;;) {
    let t: Task;
    try {
      t = await call<Task>("GET", path, undefined, { retries: 3 });
      misses = 0;
    } catch (e) {
      // reading a task is free: keep asking through short outages (the platform finishes the task either way)
      const transient = e instanceof PlatformError && (e.code === "timeout" || e.code === "unreachable" || e.status >= 500);
      if (!transient || ++misses > 20) throw e;
      report(0.05, { key: "generate.server.retrying" });
      await new Promise((r) => setTimeout(r, 6000));
      continue;
    }
    if (t.status !== last) { last = t.status; onStatus?.(t.status); }
    if (t.status === "succeeded") return t;
    if (t.status === "failed") {
      const reason = typeof t.error === "string" ? t.error : t.error?.message ?? wordsOf(serverLang(), "generate.server.platformNoReason");
      throw new PlatformError(wordsOf(serverLang(), "generate.server.platformFailed", { reason }), "failed", 0, null, { key: "generate.server.platformFailed", params: { reason } });
    }
    if (t.status === "queued") {
      runningSince = 0;
      const wait = t.queue?.estimated_wait_seconds;
      report(0.03, { key: "generate.server.queued", params: { ...(t.queue?.ahead ? { ahead: t.queue.ahead } : {}), ...(wait ? { minutes: Math.ceil(wait / 60) } : {}) } });
    } else {
      runningSince ||= Date.now();
      const x = typeof t.progress === "number" ? t.progress / (t.progress > 1 ? 100 : 1) : Math.min(0.9, (Date.now() - runningSince) / 1000 / typicalSeconds);
      report(0.05 + x * 0.85, { key: "generate.makingPct", params: { pct: Math.round(x * 100) } });
    }
    if (Date.now() - started > 90 * 60_000) throw new PlatformError(wordsOf(serverLang(), "generate.server.slow"), "slow", 0, null, { key: "generate.server.slow" });
    await new Promise((r) => setTimeout(r, Number(process.env.AICUT_POLL_MS ?? 6000)));
  }
}

const MAX_DOWNLOAD = 600 * 1024 * 1024;
const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[?::1\]?$|\[?f[cd][0-9a-f]{2}:|\[?fe80:)/i;

/** A result address we fetch: https on the open internet; this Mac or the LAN only for a test platform on this Mac. */
async function downloadable(u: URL): Promise<boolean> {
  const local = PRIVATE_HOST.test(u.hostname);
  // a test platform (or, with own keys, a test service) on this Mac may hand out local addresses; nothing else may
  const testing = local && (process.env.AICUT_ALLOW_LOCAL_DOWNLOADS === "1" || await platformBase().then((b) => PRIVATE_HOST.test(new URL(b).hostname), () => false));
  return u.protocol === "https:" ? !local || testing : u.protocol === "http:" && testing;
}

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Half files of `dest` (its temporary names, below) a run left when it was stopped in the middle of downloading: the
 * download starting again replaces them (task-runner.md 十 G5). One download of a file runs at a time.
 */
async function dropHalfDownloads(dest: string): Promise<void> {
  const { dir, name, ext } = parse(dest);
  const half = new RegExp(`^${escaped(name)}\\.part-[0-9a-f]{6}${escaped(ext)}$`);
  const names = await readdir(dir).catch((e: unknown) => {
    // nothing to clean when the folder cannot be listed; the download itself says what is wrong with it
    console.warn("生成：没能查看下载目录", e);
    return [] as string[];
  });
  await Promise.all(names.filter((n) => half.test(n)).map((n) => rm(join(dir, n), { force: true })));
}

/** Download a result next to `dest` and check it is real media before it takes the final name. */
export async function download(url: string, dest: string): Promise<void> {
  await dropHalfDownloads(dest);
  let at = new URL(url);
  let res: Response | null = null;
  // follow at most three redirects, each checked before it is fetched
  for (let hop = 0; hop < 4; hop++) {
    if (!(await downloadable(at))) throw new AppError("generate.server.unsafeUrl");
    res = await fetch(at, { redirect: "manual", signal: AbortSignal.timeout(10 * 60_000) });
    if (res.status < 300 || res.status >= 400) break;
    const next = res.headers.get("location");
    if (!next || hop === 3) throw new AppError("generate.server.tooManyRedirects");
    at = new URL(next, at);
  }
  if (!res?.ok || !res.body) throw new AppError("generate.server.downloadFailed", { status: String(res?.status ?? "?") });
  const length = Number(res.headers.get("content-length") ?? 0);
  if (length > MAX_DOWNLOAD) throw new AppError("generate.server.tooBig");
  // the size when the platform says it, else room for the largest download allowed
  await ensureRoom(dirname(dest), length || MAX_DOWNLOAD, "下载生成的结果");
  const tmp = dest.replace(/(\.\w+)$/, `.part-${createHash("sha1").update(`${Date.now()}${Math.random()}`).digest("hex").slice(0, 6)}$1`);
  let bytes = 0;
  const cap = new Transform({ transform(chunk: Buffer, _enc, done) { bytes += chunk.length; done(bytes > MAX_DOWNLOAD ? new AppError("generate.server.tooBig") : null, chunk); } });
  try {
    await pipeline(Readable.fromWeb(res.body as unknown as WebStream<Uint8Array>), cap, createWriteStream(tmp));
    const info = await probe(tmp);
    // audio (music) has no picture: it only needs a length
    const broken = info.kind === "video" ? info.duration <= 0 || !info.width : info.kind === "audio" ? info.duration <= 0 : !info.width;
    if (broken) throw new AppError("generate.server.notComplete");
    await rename(tmp, dest);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

// ---------- what today has cost ----------

const SPEND_FILE = join(GENERATED, "spend.json");
const today = () => new Date().toLocaleDateString("sv-SE");
interface Spend { day: string; credits: number; refs: string[] }

/** Today's record; a record that exists but cannot be read stops spending instead of starting again from 0. */
async function readSpend(): Promise<Spend> {
  let text: string;
  try { text = await readFile(SPEND_FILE, "utf8"); } catch { return { day: today(), credits: 0, refs: [] }; }
  let s: Partial<Spend>;
  try { s = JSON.parse(text) as Partial<Spend>; } catch {
    throw new PlatformError(`今天的生成花费记录读不出来（${SPEND_FILE}），为了不超过每日上限先不生成：检查或删掉这个文件后再试`, "spend_unreadable");
  }
  return s.day === today() ? { day: s.day, credits: s.credits ?? 0, refs: s.refs ?? [] } : { day: today(), credits: 0, refs: [] };
}

let spendLock: Promise<unknown> = Promise.resolve();
function withSpend<T>(fn: () => Promise<T>): Promise<T> {
  const next = spendLock.then(fn);
  // the lock only orders the spend file's reads and writes: whoever awaits `next` gets its error
  spendLock = next.catch(() => {});
  return next;
}

export const spentToday = (): Promise<number> => withSpend(async () => (await readSpend()).credits);
/** whether this version is counted today (approved and not given back) */
export const counted = (ref: string): Promise<boolean> => withSpend(async () => (await readSpend()).refs.includes(ref));

/**
 * Count an approved version against today's spending, once per version id; `undo` takes it back when the platform
 * refused or failed it (nothing was charged).
 */
export function countSpend(ref: string, credits: number, undo = false): Promise<void> {
  // refused in a dev folder before anything is counted against today (giving back is always allowed)
  if (!undo && credits > 0) {
    try { refusePaidInDev("花钱的生成、配音和复刻"); } catch (e) { return Promise.reject(e); }
  }
  return withSpend(async () => {
    const s = await readSpend();
    const seen = s.refs.includes(ref);
    if (undo ? !seen : seen) return;
    const out: Spend = undo
      ? { ...s, credits: Math.max(0, Math.round((s.credits - credits) * 100) / 100), refs: s.refs.filter((r) => r !== ref) }
      : { ...s, credits: Math.round((s.credits + credits) * 100) / 100, refs: [...s.refs, ref] };
    await mkdir(GENERATED, { recursive: true });
    await writeAtomic(SPEND_FILE, JSON.stringify(out));
  });
}
