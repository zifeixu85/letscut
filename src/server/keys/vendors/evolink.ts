import { z } from "zod";
import { usdToUnits } from "../../../core/keys/units.ts";
import { VendorError, type AdapterContext, type CatalogEntry, type GenKindHere, type TaskState, type VendorAdapter } from "../types.ts";
import { call, checked, choose, describe, fields, httpsOnly, num, range, saidBy, str, taskId, TASK_ID, tierOf, type Param, type Refine, type Vendor } from "./common.ts";

/**
 * EvoLink with the user's own key: pictures, videos and Suno music, ported from the platform's EvoLink adapter
 * (ai-platform app/upstream.py image_create, video_create, audio_create and the shared GET /tasks/{id};
 * app/media_providers.py evolink_video_body, evolink_music_body; specs in app/media_catalog.py). The key goes as a
 * bearer token to api.evolink.ai, and to files-api.evolink.ai for pictures sent as data (EvoLink takes frames and
 * reference pictures by address only, so they are put in its file store first, kept 72 hours there).
 */

const API = "https://api.evolink.ai/v1";
const FILES = "https://files-api.evolink.ai/api/v1/files/upload/base64";
const V: Vendor = { name: "EvoLink", hosts: ["api.evolink.ai", "files-api.evolink.ai"], site: "evolink.ai 控制台" };
const auth = (ctx: AdapterContext) => ({ Authorization: `Bearer ${ctx.key.key}` });

// ---------- prices: EvoLink's list prices in 元, as the platform's EvoLink routes carry them ----------

/**
 * EvoLink bills in its credits, 1 credit = ¥0.10 = US$1/68 (app/media_catalog.py header, app/upstream.py
 * EVOLINK_CNY_PER_CREDIT), so 元 × 10 ÷ 68 is what the user's EvoLink account pays in US$.
 */
const usdOf = (cny: number) => (cny * 10) / 68;
const units = (cny: number) => usdToUnits(usdOf(cny));

/** app/media_catalog.py GPT_25_TIERS: one picture at 1:1, the dearest ratio (EvoLink bills tokens: 16:9 is ~42 % less) */
const GPT_25_TIERS: Record<string, number> = {
  "1K·low": 0.036, "1K·medium": 0.0806, "1K·high": 0.3224, "1K·xhigh": 0.5732, "1K·max": 1.2896,
  "2K·low": 0.0729, "2K·medium": 0.1638, "2K·high": 0.6551, "2K·xhigh": 1.1646, "2K·max": 2.6203,
  "4K·low": 0.121, "4K·medium": 0.2723, "4K·high": 1.0887, "4K·xhigh": 1.9355, "4K·max": 4.3548,
};
/** app/media_catalog.py MEDIA_MODELS seedream-5-pro route (doubao-seedream-5.0-pro): per picture */
const SEEDREAM_TIERS: Record<string, number> = { "1K": 0.2295, "1.5K": 0.2295, "2K": 0.459 };
/** app/media_catalog.py MEDIA_MODELS, each video model's EvoLink route: per second of video */
const VIDEO_TIERS: Record<string, Record<string, number>> = {
  "seedance-2.5": { "480p": 0.93419, "720p": 2.009, "1080p": 5.0225 },
  "seedance-2.0": { "480p": 0.62775, "720p": 1.35, "1080p": 3.375 },
  // the regular price: Mini's launch discount ended 2026-10-06 (media_catalog.py)
  "seedance-2.0-mini": { "480p": 0.31388, "720p": 0.675 },
  "seedance-2.0-fast": { "480p": 0.38136, "720p": 0.82013 },
  "minimax-h3-max": { "480p": 0.323, "768p": 0.5168 },
  "minimax-h3-max-turbo": { "480p": 0.1615, "768p": 0.2584 },
  "wan3.0": { "480p": 0.255, "720p": 0.51, "1080p": 1.02 },
  "wan3.0-prime": { "480p": 0.39304, "720p": 0.80966, "1080p": 1.61932 },
  "kling-v3": { "720p·false": 0.54, "720p·true": 0.81, "1080p·false": 0.72036, "1080p·true": 1.08 },
  "kling-o3": { "720p·false": 0.54, "720p·true": 0.72036, "1080p·false": 0.72036, "1080p·true": 0.90018 },
  "veo-3.1-lite": { "720p·false": 0.1836, "720p·true": 0.306, "1080p·false": 0.306, "1080p·true": 0.4896 },
  "veo-3.1-fast": { "720p·false": 0.50688, "720p·true": 0.6336, "1080p·false": 0.6336, "1080p·true": 0.76032 },
};
/** app/media_catalog.py MUSIC_MODELS: one call (two songs) */
const MUSIC_PRICE: Record<string, number> = { "suno-v6": 0.8, "suno-v6-wild": 0.8 };

// ---------- models (keys and specs as app/media_catalog.py has them, so the app's defaults and notes still match) ----------

interface ImageModel { key: string; name: string; maker: string; intro: string; upstream: string; params: Param[]; tiers: Record<string, number>; perReference: number; maxReferences: number }
/** a mode's request: the model ID's suffix, how frames go (a list, or start / end), fields dropped or fixed */
interface Mode { suffix?: string; frames?: "image_urls" | "start_end"; drop?: readonly string[]; fixed?: Readonly<Record<string, unknown>> }
interface VideoModel { key: string; name: string; maker: string; intro: string; upstream: string; params: Param[]; text: Mode; image: Mode; abroad?: boolean }

const IMAGES: ImageModel[] = [
  { key: "evolink-image", name: "GPT Image 2.5 Flare", maker: "OpenAI", intro: "通用生图，1K / 2K / 4K，五档画质；按实际 token 计价（表里是 1:1 的价，别的比例更便宜）", upstream: "gpt-image-2.5-flare",
    params: [{ name: "resolution", field: "resolution", values: ["1K", "2K", "4K"], default: "1K", price: true }, { name: "quality", field: "quality", values: ["low", "medium", "high", "xhigh", "max"], default: "medium", price: true }],
    tiers: GPT_25_TIERS, perReference: 0.0752, maxReferences: 16 },
  { key: "seedream-5-pro", name: "Seedream 5.0 Pro", maker: "字节跳动", intro: "字节豆包生图，1K / 1.5K / 2K，按张计价，中文和排版好", upstream: "doubao-seedream-5.0-pro",
    params: [{ name: "resolution", field: "quality", values: ["1K", "1.5K", "2K"], default: "1K", price: true }], tiers: SEEDREAM_TIERS, perReference: 0.0153, maxReferences: 10 },
];

const RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"];
const res = (values: string[], dflt: string): Param => ({ name: "resolution", field: "quality", values, default: dflt, price: true });
const secs = (from: number, to: number): Param => ({ name: "duration", field: "duration", values: range(from, to), default: 5, price: "per" });
const ratio = (values: string[], dflt: string): Param => ({ name: "aspect_ratio", field: "aspect_ratio", values, default: dflt });
const sound = (priced = false): Param => ({ name: "audio", field: "generate_audio", values: [true, false], default: true, ...(priced ? { price: true as const } : {}) });
// 可灵: sound costs more, so it is part of the price tier; EvoLink calls it on / off
const KLING_SOUND: Param = { name: "audio", field: "sound", values: [false, true], default: false, price: true, send: { true: "on", false: "off" } };

const T2V = { suffix: "text-to-video" };
const I2V = "image-to-video";
const SEEDANCE = { text: T2V, image: { suffix: I2V, frames: "image_urls", fixed: { aspect_ratio: "adaptive" } } } as const;
// H3 and 可灵 V3 take the picture's shape from the frames: no ratio then
const START_END_NO_RATIO = { text: T2V, image: { suffix: I2V, frames: "start_end", drop: ["aspect_ratio"] } } as const;
const WAN = { text: T2V, image: { suffix: I2V, frames: "start_end", fixed: { aspect_ratio: "adaptive" } } } as const;
const KLING_O3 = { text: T2V, image: { suffix: I2V, frames: "start_end" } } as const;
// Veo: one model ID, told the mode by generation_type
const VEO = { text: { fixed: { generation_type: "TEXT" } }, image: { frames: "image_urls", fixed: { generation_type: "FIRST&LAST" } } } as const;

const seedance = (from: number, to: number, resolutions: string[]): Param[] => [res(resolutions, "720p"), secs(from, to), ratio([...RATIOS, "adaptive"], "adaptive"), sound()];
const H3: Param[] = [res(["480p", "768p"], "768p"), secs(5, 15), ratio(RATIOS, "16:9")];
const WAN_PARAMS: Param[] = [res(["480p", "720p", "1080p"], "720p"), secs(2, 30), ratio(["adaptive", "16:9", "9:16", "1:1", "4:3", "3:4"], "adaptive"), sound()];
const KLING: Param[] = [res(["720p", "1080p"], "720p"), KLING_SOUND, secs(3, 15), ratio(["16:9", "9:16", "1:1"], "16:9")];
const VEO_PARAMS: Param[] = [res(["720p", "1080p"], "720p"), sound(true), { name: "duration", field: "duration", values: [4, 6, 8], default: 4, price: "per" }, ratio(["16:9", "9:16"], "16:9")];

const VIDEOS: VideoModel[] = [
  { key: "seedance-2.5", name: "Seedance 2.5", maker: "字节跳动", intro: "文生视频、首尾帧生视频，4–30 秒，可带声音（不加价）", upstream: "seedance-2.5", params: seedance(4, 30, ["480p", "720p", "1080p"]), ...SEEDANCE },
  { key: "seedance-2.0", name: "Seedance 2.0", maker: "字节跳动", intro: "上一代，4–15 秒，可带声音；比 2.5 便宜约三分之一", upstream: "seedance-2.0", params: seedance(4, 15, ["480p", "720p", "1080p"]), ...SEEDANCE },
  { key: "seedance-2.0-mini", name: "Seedance 2.0 Mini", maker: "字节跳动", intro: "最便宜的一档：草稿、变体、试提示词，480p / 720p", upstream: "seedance-2.0-mini", params: seedance(4, 15, ["480p", "720p"]), ...SEEDANCE },
  { key: "seedance-2.0-fast", name: "Seedance 2.0 Fast", maker: "字节跳动", intro: "2.0 的快速档，480p / 720p，可带声音", upstream: "seedance-2.0-fast", params: seedance(4, 15, ["480p", "720p"]), ...SEEDANCE },
  { key: "minimax-h3-max", name: "MiniMax H3 Max", maker: "MiniMax", intro: "文生视频、首尾帧生视频，5–15 秒，480p / 768p", upstream: "minimax-h3-max", params: H3, ...START_END_NO_RATIO },
  { key: "minimax-h3-max-turbo", name: "MiniMax H3 Max Turbo", maker: "MiniMax", intro: "H3 Max 的快速版，价格约一半", upstream: "minimax-h3-max-turbo", params: H3, ...START_END_NO_RATIO },
  { key: "wan3.0", name: "万相 3.0", maker: "阿里云", intro: "文生视频、首尾帧生视频，2–30 秒，可带声音（不加价）", upstream: "wan3.0", params: WAN_PARAMS, ...WAN },
  { key: "wan3.0-prime", name: "万相 3.0 Prime", maker: "阿里云", intro: "万相 3.0 的高速版，出片快很多，贵约一半", upstream: "wan3.0-prime", params: WAN_PARAMS, ...WAN },
  { key: "kling-v3", name: "可灵 V3", maker: "快手", intro: "3–15 秒，720p / 1080p，可带声音（加价）", upstream: "kling-v3", params: KLING, ...START_END_NO_RATIO },
  { key: "kling-o3", name: "可灵 O3", maker: "快手", intro: "可灵 V3 Omni：3–15 秒，可带声音（加价，比 V3 便宜）", upstream: "kling-o3", params: KLING, ...KLING_O3 },
  { key: "veo-3.1-lite", name: "Veo 3.1 Lite", maker: "Google", intro: "谷歌最便宜的一档：4 / 6 / 8 秒，可带声音（加价）；境外模型", upstream: "veo-3.1-lite-generate-preview", params: VEO_PARAMS, ...VEO, abroad: true },
  { key: "veo-3.1-fast", name: "Veo 3.1 Fast", maker: "Google", intro: "比 Lite 画质好，4 / 6 / 8 秒，可带声音（加价）；境外模型", upstream: "veo-3.1-fast-generate-preview", params: VEO_PARAMS, ...VEO, abroad: true },
];

const MUSIC = [
  { key: "suno-v6", name: "Suno V6", intro: "配乐和歌曲，一次出两首候选，10–360 秒（时长是参考）", upstream: "suno-v6-beta" },
  { key: "suno-v6-wild", name: "Suno V6 Wild", intro: "V6 的 Wild 版：时长更接近要求，一次两首", upstream: "suno-v6-wild-beta" },
];
/** app/media_spec.py music_params with SUNO_V6_SPEC */
const MUSIC_PARAMS: NonNullable<CatalogEntry["params"]> = [
  { name: "duration", min: 10, max: 360 }, { name: "variants", values: [2], default: 2 }, { name: "format", values: ["mp3"], default: "mp3" }, { name: "instrumental", values: [true, false], default: true },
];
// The platform's licence guarantee is between EvoLink and the platform; a user's own account stands on EvoLink's and Suno's terms
const MUSIC_LICENSE = "用自己的 EvoLink 账号生成时，能否商用以 EvoLink 和 Suno 的条款为准";

const byKey = <T extends { key: string }>(list: T[], key: unknown): T | undefined => list.find((m) => m.key === key);
const priceOf = (table: Record<string, number> | undefined, tier: string, model: string): number => {
  const p = table?.[tier];
  if (p === undefined) throw new VendorError(`「${model}」没有 ${tier} 这一档`, "not_supported", 400);
  return p;
};

function catalog(): CatalogEntry[] {
  const all = (t: Record<string, number>) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, units(v)]));
  return [
    ...IMAGES.map((m): CatalogEntry => ({
      key: m.key, kind: "image", display_name: m.name, vendor: m.maker, intro: m.intro, params: describe(m.params),
      per_image: units(priceOf(m.tiers, tierOf(m.params, choose(m.name, m.params, {})), m.name)), per_tier: all(m.tiers),
    })),
    ...VIDEOS.map((m): CatalogEntry => ({
      key: m.key, kind: "video", display_name: m.name, vendor: m.maker, intro: m.intro, modes: ["text", "image"], params: describe(m.params),
      per_second: all(VIDEO_TIERS[m.key] ?? {}), ...(m.abroad ? { cross_border: true } : {}),
    })),
    ...MUSIC.map((m): CatalogEntry => ({
      key: m.key, kind: "music", display_name: m.name, vendor: "Suno", intro: m.intro, modes: ["text", "lyrics"], params: MUSIC_PARAMS,
      per_call: units(MUSIC_PRICE[m.key] ?? 0), outputs_per_call: 2, exact_duration: false, typical_seconds: 120, commercial: null, license_note: MUSIC_LICENSE,
    })),
  ];
}

function estimate(kind: GenKindHere, body: Record<string, unknown>): number | null {
  if (kind === "image") {
    const m = byKey(IMAGES, body.model);
    if (!m) return null;
    const refs = num(body, "references") ?? (Array.isArray(body.reference_images) ? body.reference_images.length : 0);
    return usdOf(priceOf(m.tiers, tierOf(m.params, choose(m.name, m.params, body)), m.name) + refs * m.perReference);
  }
  if (kind === "video") {
    const m = byKey(VIDEOS, body.model);
    if (!m) return null;
    const chosen = choose(m.name, m.params, body);
    return usdOf(priceOf(VIDEO_TIERS[m.key], tierOf(m.params, chosen), m.name) * Number(chosen.duration));
  }
  if (kind === "music") {
    const price = typeof body.model === "string" ? MUSIC_PRICE[body.model] : undefined;
    return price === undefined ? null : usdOf(price);
  }
  return null;
}

// ---------- requests ----------

/** EvoLink's errors: {error: {code, message, type}}; a model the key may not use is said so plainly. */
const refine: Refine = (status, data, said) => {
  const code = String(((data as { error?: { code?: unknown } } | null)?.error?.code) ?? "");
  if (/model.*(not.?found|not.?allowed|no.?access|permission)/i.test(`${code} ${said}`)) return new VendorError(`这把 EvoLink Key 没有开通这个模型：去 ${V.site} 看看 Key 能用哪些模型`, "not_supported", status);
  return undefined;
};

const Created = z.object({ id: z.union([z.string(), z.number()]) });
const Uploaded = z.object({ data: z.object({ file_url: z.string() }) });
const DATA_IMAGE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,/;

/** A picture EvoLink can take: an https address as it is, a data: URL put in its file store first. */
async function upload(ctx: AdapterContext, image: unknown): Promise<string> {
  if (typeof image === "string" && image.startsWith("https://")) return image;
  if (typeof image !== "string" || !DATA_IMAGE.test(image.slice(0, 40))) throw new VendorError("首尾帧和参考图要是 png / jpg / webp 图片", "not_supported", 400);
  if (image.length > (25 * 1024 * 1024 * 4) / 3 + 100) throw new VendorError("图片太大（上限 25 MB）", "not_supported", 413);
  const r = await call(V, ctx, FILES, { headers: auth(ctx), json: { base64_data: image }, timeoutMs: 120_000 }, Uploaded, refine);
  if (!r.data.file_url.startsWith("https://")) throw new VendorError("图片没能传到 EvoLink：稍后再试", "failed");
  return r.data.file_url;
}

const promptOf = (body: Record<string, unknown>): string => {
  const p = str(body, "prompt")?.trim();
  if (!p) throw new VendorError("要先写提示词", "not_supported", 400);
  return p;
};

async function createImage(body: Record<string, unknown>, ctx: AdapterContext): Promise<string> {
  const m = byKey(IMAGES, body.model)!;
  const chosen = choose(m.name, m.params, body);
  const refs = Array.isArray(body.reference_images) ? body.reference_images : [];
  if (refs.length > m.maxReferences) throw new VendorError(`「${m.name}」最多 ${m.maxReferences} 张参考图`, "not_supported", 400);
  const size = str(body, "size");
  if (size && !/^(auto|\d{1,2}:\d{1,2}|\d{3,5}x\d{3,5})$/.test(size)) throw new VendorError(`画幅写成 16:9 或 1024x1536 这样（现在是 ${size.slice(0, 20)}）`, "not_supported", 400);
  const urls = await Promise.all(refs.map((r) => upload(ctx, r)));
  const t = await call(V, ctx, `${API}/images/generations`, {
    headers: auth(ctx), timeoutMs: 120_000,
    json: { model: m.upstream, prompt: promptOf(body), n: 1, ...fields(m.params, chosen), ...(size ? { size } : {}), ...(urls.length ? { image_urls: urls } : {}) },
  }, Created, refine);
  return taskId(V, t.id);
}

/** app/media_providers.py evolink_video_body + app/upstream.py video_create: the mode's model ID, fields, frames. */
async function createVideo(body: Record<string, unknown>, ctx: AdapterContext): Promise<string> {
  const m = byKey(VIDEOS, body.model)!;
  const chosen = choose(m.name, m.params, body);
  if (body.last_frame && !body.first_frame) throw new VendorError("只给尾帧不行：要先有首帧", "not_supported", 400);
  const frames = [body.first_frame, body.last_frame].filter((f) => typeof f === "string" && f.length > 0);
  const mode: Mode = frames.length ? m.image : m.text;
  const own = Object.fromEntries(Object.entries(fields(m.params, chosen)).filter(([k]) => !mode.drop?.includes(k)));
  const urls = await Promise.all(frames.map((f) => upload(ctx, f)));
  const sent = !urls.length ? {} : mode.frames === "start_end" ? Object.fromEntries(urls.map((u, i) => [i ? "image_end" : "image_start", u])) : { image_urls: urls };
  const t = await call(V, ctx, `${API}/videos/generations`, {
    headers: auth(ctx), timeoutMs: 120_000,
    json: { model: mode.suffix ? `${m.upstream}-${mode.suffix}` : m.upstream, prompt: promptOf(body), ...own, ...mode.fixed, ...sent },
  }, Created, refine);
  return taskId(V, t.id);
}

/** app/media_providers.py evolink_music_body: Suno custom mode; tempo and key go into the style as words. */
async function createMusic(body: Record<string, unknown>, ctx: AdapterContext): Promise<string> {
  const m = byKey(MUSIC, body.model)!;
  const lyrics = str(body, "lyrics");
  if (body.instrumental === false && !lyrics) throw new VendorError("要人声歌曲请给歌词；只要背景音乐就打开「纯音乐」", "not_supported", 400);
  const duration = num(body, "duration");
  if (duration !== undefined && (duration < 10 || duration > 360)) throw new VendorError("音乐时长要在 10–360 秒之间", "not_supported", 400);
  const bpm = num(body, "bpm");
  const style = [promptOf(body), bpm ? `${Math.round(bpm)} bpm` : "", str(body, "key") ?? ""].filter(Boolean).join(", ");
  if (style.length > 1000) throw new VendorError("提示词加上节拍和调性超过 1000 字：请写短一点", "not_supported", 400);
  const avoid = str(body, "avoid");
  const t = await call(V, ctx, `${API}/audios/generations`, {
    headers: auth(ctx), timeoutMs: 120_000,
    json: {
      model: m.upstream, custom_mode: true, instrumental: !lyrics, style, title: (str(body, "title") ?? "Untitled").slice(0, 80),
      ...(lyrics ? { prompt: lyrics.slice(0, 5000) } : {}), ...(avoid ? { negative_tags: avoid.slice(0, 200) } : {}), ...(duration ? { duration: Math.round(duration) } : {}),
    },
  }, Created, refine);
  return taskId(V, t.id);
}

async function create(kind: GenKindHere, body: Record<string, unknown>, ctx: AdapterContext): Promise<{ taskId: string }> {
  const list: Array<{ key: string }> = kind === "image" ? IMAGES : kind === "video" ? VIDEOS : kind === "music" ? MUSIC : [];
  if (!byKey(list, body.model)) throw new VendorError(`EvoLink 这里没有「${String(body.model)}」`, "not_supported", 400);
  const id = kind === "image" ? await createImage(body, ctx) : kind === "video" ? await createVideo(body, ctx) : await createMusic(body, ctx);
  return { taskId: id };
}

const Task = z.object({
  status: z.string(), progress: z.number().nullish(), results: z.array(z.unknown()).nullish(), result_data: z.unknown().optional(), error: z.unknown().optional(),
});
const Song = z.object({ audio_url: z.string().optional(), url: z.string().optional(), duration: z.number().optional() });

/** A finished music task's songs (app/upstream.py _songs): result_data[] or result_data.songs[], else `results`. */
function songsOf(t: z.infer<typeof Task>): { urls: string[]; songs: Array<{ seconds?: number }> } {
  const d = t.result_data;
  const items = Array.isArray(d) ? d : d && typeof d === "object" && Array.isArray((d as { songs?: unknown }).songs) ? (d as { songs: unknown[] }).songs : [];
  const songs = items.flatMap((x) => { const s = Song.safeParse(x); const url = s.success ? s.data.audio_url ?? s.data.url : undefined; return url?.startsWith("https://") ? [{ url, seconds: s.success ? s.data.duration : undefined }] : []; });
  if (songs.length) return { urls: songs.map((s) => s.url), songs: songs.map((s) => (s.seconds !== undefined ? { seconds: Math.round(s.seconds * 100) / 100 } : {})) };
  return { urls: httpsOnly(t.results ?? []), songs: [] };
}

async function status(kind: GenKindHere, id: string, ctx: AdapterContext): Promise<TaskState> {
  if (!TASK_ID.test(id)) throw new VendorError("任务号不对", "failed", 400);
  const t = await call(V, ctx, `${API}/tasks/${encodeURIComponent(id)}`, { headers: auth(ctx) }, Task, refine);
  if (t.status === "completed") {
    if (kind === "music") return { status: "succeeded", ...songsOf(t) };
    const listed = t.results?.length ? t.results : Array.isArray(t.result_data) ? t.result_data.map((x) => (x as { url?: unknown } | null)?.url) : [];
    return { status: "succeeded", urls: httpsOnly(listed) };
  }
  if (t.status === "failed") {
    const said = saidBy({ error: t.error }, ctx.key.key);
    // the code says moderation more reliably than the message (app/media_providers.py REFUSED_CODE)
    const code = t.error && typeof t.error === "object" ? String((t.error as { code?: unknown; type?: unknown }).code ?? (t.error as { type?: unknown }).type ?? "") : "";
    const refused = /sensitive|policy|moderation|safety|nsfw/i.test(`${code} ${said}`);
    return { status: "failed", error: refused ? "内容没有通过 EvoLink 的审核：改一下提示词或图片再试（没有扣费）" : `EvoLink 没生成出来（没有扣费）：${said || "没说原因"}` };
  }
  const progress = typeof t.progress === "number" ? Math.min(1, t.progress > 1 ? t.progress / 100 : t.progress) : undefined;
  return { status: t.status === "pending" || t.status === "queued" ? "queued" : "running", ...(progress !== undefined ? { progress } : {}) };
}

/**
 * The model list (free) proves the key. A model counts as open when EvoLink lists it (a video model's base ID also
 * matches the IDs it is sold under, Suno with or without "-beta"); a kind the list names none of is not judged
 * (app/monitoring.py listed_routes).
 */
async function check(ctx: AdapterContext) {
  return checked(async () => {
    const r = await call(V, ctx, `${API}/models`, { headers: auth(ctx) }, z.object({ data: z.array(z.unknown()).default([]) }), refine);
    const names = new Set(r.data.flatMap((x) => { const id = (x as { id?: unknown } | null)?.id; return typeof id === "string" ? [id.toLowerCase()] : []; }));
    const all = [...IMAGES.map((m) => ({ ...m, kind: "image" })), ...VIDEOS.map((m) => ({ ...m, kind: "video" })), ...MUSIC.map((m) => ({ ...m, kind: "music" }))];
    const listed = (m: (typeof all)[number]) => {
      const id = m.upstream.toLowerCase();
      return names.has(id) || (m.kind === "video" && [...names].some((n) => n.startsWith(`${id}-`))) || (m.kind === "music" && names.has(id.replace(/-beta$/, "")));
    };
    const covered = new Set(all.filter(listed).map((m) => m.kind));
    return all.filter((m) => !covered.has(m.kind) || listed(m)).map((m) => m.key);
  });
}

export const evolink: VendorAdapter = {
  id: "evolink",
  name: "EvoLink",
  caps: ["image", "video", "music"],
  keyHelp: "登录 evolink.ai，在控制台的 API Key 页面新建一把并复制；生图、视频、音乐都用这一把，费用从你的 EvoLink 余额扣",
  verified: false,
  check,
  catalog,
  estimate,
  create,
  status,
};
