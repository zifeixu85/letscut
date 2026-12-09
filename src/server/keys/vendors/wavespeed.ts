import { randomBytes } from "node:crypto";
import { z } from "zod";
import { usdToUnits } from "../../../core/keys/units.ts";
import { VendorError, type AdapterContext, type CatalogEntry, type GenKindHere, type TaskState, type VendorAdapter } from "../types.ts";
import { blob, call, checked, choose, describe, EXT, fromDataUrl, parsed, saidBy, speechSeconds, taskId, TASK_ID, type CallOpts, type Param, type Vendor } from "./common.ts";

/**
 * WaveSpeed with the user's own key: 照片说话 on InfiniteTalk and 可灵 Avatar v2 Standard, ported from the platform
 * (ai-platform app/media_providers.py _wavespeed_create, _wavespeed_upload, _wavespeed_status, _wavespeed_probe). The
 * photo and the speech go into WaveSpeed's own file store first (kept 7 days; none of its calls deletes them), then the
 * model is called by its path. The key goes as a bearer token to api.wavespeed.ai only. WaveSpeed is abroad
 * (Singapore / Hong Kong): the photo and the voice leave the country (cross_border).
 */

const API = "https://api.wavespeed.ai";
const V: Vendor = { name: "WaveSpeed", hosts: ["api.wavespeed.ai"], site: "wavespeed.ai 的 API Keys 页面" };
const auth = (ctx: AdapterContext) => ({ Authorization: `Bearer ${ctx.key.key}` });

interface TalkModel { key: string; name: string; maker: string; intro: string; path: string; perSecond: Record<string, number>; params: Param[]; minSeconds: number; maxSeconds: number }

/**
 * US$ per second of speech, whole seconds rounded up: app/media_catalog.py TALKING_MODELS routes at WaveSpeed —
 * InfiniteTalk $0.03 / $0.06 (3 seconds at the least), 可灵 Avatar v2 Standard $0.056 (720p by 可灵's own list).
 */
const MODELS: TalkModel[] = [
  { key: "infinitetalk", name: "InfiniteTalk", maker: "MeiGen-AI", intro: "开源数字人模型：一张人像照片加一段话（10 分钟内），480p / 720p；境外服务，照片和声音会出境",
    path: "wavespeed-ai/infinitetalk", perSecond: { "480p": 0.03, "720p": 0.06 }, params: [{ name: "resolution", field: "resolution", values: ["480p", "720p"], default: "480p", price: true }], minSeconds: 3, maxSeconds: 600 },
  { key: "kling-avatar-v2-std", name: "可灵数字人 v2 标准版", maker: "快手", intro: "快手可灵：一张人像照片加一段话（5 分钟内），720p；这条线路在境外，照片和声音会出境",
    path: "kwaivgi/kling-v2-ai-avatar-standard", perSecond: { "720p": 0.056 }, params: [{ name: "resolution", field: "resolution", values: ["720p"], default: "720p", price: true }], minSeconds: 0, maxSeconds: 300 },
];

const modelOf = (key: unknown) => MODELS.find((m) => m.key === key);

function catalog(): CatalogEntry[] {
  return MODELS.map((m) => ({
    key: m.key, kind: "talking", display_name: m.name, vendor: m.maker, intro: m.intro, params: describe(m.params),
    per_second: Object.fromEntries(Object.entries(m.perSecond).map(([k, v]) => [k, usdToUnits(v)])), max_audio_seconds: m.maxSeconds, cross_border: true,
  }));
}

function billedSeconds(m: TalkModel, body: Record<string, unknown>): number {
  const s = speechSeconds(body);
  if (s > m.maxSeconds) throw new VendorError(`「${m.name}」一段话最长 ${m.maxSeconds} 秒，这段 ${s.toFixed(1)} 秒：请切成几段`, "not_supported", 400);
  return Math.max(m.minSeconds, Math.ceil(s - 1e-6));
}

function estimate(kind: GenKindHere, body: Record<string, unknown>): number | null {
  const m = kind === "talking" ? modelOf(body.model) : undefined;
  if (!m) return null;
  const res = String(choose(m.name, m.params, body).resolution);
  return (m.perSecond[res] ?? 0) * billedSeconds(m, body);
}

/** A WaveSpeed call: its answer's `data` ({code, message, data}); a code other than 200 in a 2xx answer is a refusal. */
async function ws<T>(ctx: AdapterContext, path: string, o: Omit<CallOpts, "headers">, schema: z.ZodType<T>): Promise<T> {
  const raw = await call(V, ctx, `${API}${path}`, { ...o, headers: auth(ctx) }, z.unknown());
  const top = (raw && typeof raw === "object" ? raw : {}) as { code?: unknown; data?: unknown };
  if (typeof top.code === "number" && top.code !== 200) throw new VendorError(`WaveSpeed 不接受这次请求：${saidBy(raw, ctx.key.key) || top.code}`, "failed", top.code);
  return parsed(V, schema, top.data && typeof top.data === "object" ? top.data : raw);
}

/** A file in WaveSpeed's store: the https address its models take (app/media_providers.py _wavespeed_upload). */
async function upload(ctx: AdapterContext, file: { bytes: Buffer; type: string }): Promise<string> {
  const form = new FormData();
  form.append("file", blob(file.bytes, file.type), `${randomBytes(8).toString("hex")}.${EXT[file.type] ?? "bin"}`);
  const r = await ws(ctx, "/api/v3/media/upload/binary", { form, timeoutMs: 120_000 }, z.object({ download_url: z.string() }));
  if (!r.download_url.startsWith("https://")) throw new VendorError("WaveSpeed 没有返回文件地址：稍后再试", "failed");
  return r.download_url;
}

async function create(kind: GenKindHere, body: Record<string, unknown>, ctx: AdapterContext): Promise<{ taskId: string }> {
  const m = kind === "talking" ? modelOf(body.model) : undefined;
  if (!m) throw new VendorError(`WaveSpeed 这里没有「${String(body.model)}」`, "not_supported", 400);
  const chosen = choose(m.name, m.params, body);
  const photo = fromDataUrl(body.image, "照片", ["image/png", "image/jpeg", "image/webp"], 10 * 1024 * 1024);
  const audio = fromDataUrl(body.audio, "这段声音", ["audio/wav", "audio/mpeg"], 32 * 1024 * 1024);
  billedSeconds(m, body);
  const [image, speech] = await Promise.all([upload(ctx, photo), upload(ctx, audio)]);
  // 可灵 Avatar has one size and no such field
  const sized = m.params[0]!.values.length > 1 ? { resolution: chosen.resolution } : {};
  const r = await ws(ctx, `/api/v3/${m.path}`, { json: { image, audio: speech, ...sized }, timeoutMs: 120_000 }, z.object({ id: z.string().optional() }));
  return { taskId: taskId(V, r.id) };
}

const Prediction = z.object({ status: z.string(), outputs: z.array(z.unknown()).nullish(), error: z.unknown().optional() });

async function status(kind: GenKindHere, id: string, ctx: AdapterContext): Promise<TaskState> {
  if (kind !== "talking" || !TASK_ID.test(id)) throw new VendorError("任务号不对", "failed", 400);
  const p = await ws(ctx, `/api/v3/predictions/${encodeURIComponent(id)}/result`, {}, Prediction);
  if (p.status === "completed") {
    const url = p.outputs?.[0];
    return { status: "succeeded", urls: typeof url === "string" && url.startsWith("https://") ? [url] : [] };
  }
  if (["failed", "cancelled", "timeout", "deleted"].includes(p.status)) {
    const said = typeof p.error === "string" ? p.error.slice(0, 160) : saidBy({ error: p.error }, ctx.key.key);
    return { status: "failed", error: `WaveSpeed 没做出来（没有扣费）：${said || p.status}` };
  }
  return { status: p.status === "created" ? "queued" : "running" };
}

/** The account's balance (free) proves the key; an empty wallet still saves the key (it can be topped up later). */
async function check(ctx: AdapterContext) {
  return checked(async () => {
    await ws(ctx, "/api/v3/balance", {}, z.object({ balance: z.number().nullish() }));
    return MODELS.map((m) => m.key);
  });
}

export const wavespeed: VendorAdapter = {
  id: "wavespeed",
  name: "WaveSpeed",
  caps: ["talking"],
  keyHelp: "登录 wavespeed.ai，在 API Keys 页创建一把并充值。服务在境外：照片和声音会出境，在 WaveSpeed 留 7 天",
  verified: false,
  check,
  catalog,
  estimate,
  create,
  status,
};
