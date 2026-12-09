import { PRODUCT } from "../../../core/product.ts";
import { z } from "zod";
import { usdToUnits } from "../../../core/keys/units.ts";
import { VendorError, type AdapterContext, type CatalogEntry, type GenKindHere, type TaskState, type VendorAdapter } from "../types.ts";
import { blob, call, checked, choose, describe, EXT, fromDataUrl, parsed, saidBy, speechSeconds, taskId, TASK_ID, type CallOpts, type Param, type Vendor } from "./common.ts";

/**
 * HeyGen with the user's own key: 照片说话 on Avatar IV from a photo, ported from the platform (ai-platform
 * app/media_providers.py _heygen_create, _heygen_status, _heygen_probe). The speech is uploaded as an asset first (it
 * stays in the user's HeyGen assets: HeyGen documents no way to delete it), the photo goes in the request as base64.
 * The key goes as `X-Api-Key` (never a bearer token) to api.heygen.com only. HeyGen is abroad: the photo and the
 * voice leave the country (cross_border).
 */

const API = "https://api.heygen.com";
const V: Vendor = { name: "HeyGen", hosts: ["api.heygen.com"], site: "HeyGen 的 Settings › API 页面" };
const auth = (ctx: AdapterContext) => ({ "X-Api-Key": ctx.key.key });

/**
 * US$ per second of speech: app/media_catalog.py TALKING_MODELS heygen-avatar-iv route (avatar_iv) — about $0.05 a
 * second from the API wallet (its help pages also say $2.31 a minute: the platform takes the higher one, as here).
 */
const PER_SECOND_USD: Record<string, number> = { "720p": 0.05, "1080p": 0.05 };

const MODEL = "heygen-avatar-iv";
const PARAMS: Param[] = [{ name: "resolution", field: "resolution", values: ["720p", "1080p"], default: "720p", price: true }];
/** app/media_catalog.py HEYGEN_AVATAR_SPEC: 5 minutes of speech, 32 MB */
const MAX_SECONDS = 300;

function catalog(): CatalogEntry[] {
  return [{
    key: MODEL, kind: "talking", display_name: "HeyGen Avatar IV", vendor: "HeyGen", intro: "照片数字人：一张人像照片加一段话（5 分钟内），720p / 1080p；境外服务，照片和声音会出境",
    params: describe(PARAMS), per_second: Object.fromEntries(Object.entries(PER_SECOND_USD).map(([k, v]) => [k, usdToUnits(v)])),
    max_audio_seconds: MAX_SECONDS, cross_border: true, typical_seconds: 60,
  }];
}

function secondsOf(body: Record<string, unknown>): number {
  const s = speechSeconds(body);
  if (s > MAX_SECONDS) throw new VendorError(`HeyGen 一段话最长 ${MAX_SECONDS} 秒，这段 ${s.toFixed(1)} 秒：请切成几段`, "not_supported", 400);
  return s;
}

function estimate(kind: GenKindHere, body: Record<string, unknown>): number | null {
  if (kind !== "talking" || body.model !== MODEL) return null;
  const res = String(choose("HeyGen Avatar IV", PARAMS, body).resolution);
  return (PER_SECOND_USD[res] ?? 0) * secondsOf(body);
}

/** A HeyGen call: its answer's `data` (an older shape puts the fields at the top). */
async function hg<T>(ctx: AdapterContext, path: string, o: Omit<CallOpts, "headers">, schema: z.ZodType<T>): Promise<T> {
  const raw = await call(V, ctx, `${API}${path}`, { ...o, headers: auth(ctx) }, z.unknown());
  const inner = raw && typeof raw === "object" ? (raw as { data?: unknown }).data : undefined;
  return parsed(V, schema, inner && typeof inner === "object" ? inner : raw);
}

async function create(kind: GenKindHere, body: Record<string, unknown>, ctx: AdapterContext): Promise<{ taskId: string }> {
  if (kind !== "talking" || body.model !== MODEL) throw new VendorError(`HeyGen 这里没有「${String(body.model)}」`, "not_supported", 400);
  const resolution = String(choose("HeyGen Avatar IV", PARAMS, body).resolution).toLowerCase();
  const photo = fromDataUrl(body.image, "照片", ["image/png", "image/jpeg", "image/webp"], 10 * 1024 * 1024);
  const audio = fromDataUrl(body.audio, "这段声音", ["audio/wav", "audio/mpeg"], 32 * 1024 * 1024);
  secondsOf(body);
  const form = new FormData();
  form.append("file", blob(audio.bytes, audio.type), `speech.${EXT[audio.type] ?? "wav"}`);
  const asset = await hg(ctx, "/v3/assets", { form, timeoutMs: 120_000 }, z.object({ id: z.string().optional(), asset_id: z.string().optional() }));
  const assetId = asset.id ?? asset.asset_id;
  if (!assetId || !TASK_ID.test(assetId)) throw new VendorError("HeyGen 没有收下这段声音：稍后再试", "failed");
  const made = await hg(ctx, "/v3/videos", {
    timeoutMs: 120_000,
    json: {
      type: "image", image: { type: "base64", media_type: photo.type, data: photo.bytes.toString("base64") }, audio_asset_id: assetId,
      title: PRODUCT.name, resolution, aspect_ratio: "auto", expressiveness: "low",
    },
  }, z.object({ video_id: z.string().optional() }));
  return { taskId: taskId(V, made.video_id) };
}

const Video = z.object({ status: z.string(), video_url: z.string().nullish(), failure_message: z.string().nullish(), error: z.unknown().optional() });

async function status(kind: GenKindHere, id: string, ctx: AdapterContext): Promise<TaskState> {
  if (kind !== "talking" || !TASK_ID.test(id)) throw new VendorError("任务号不对", "failed", 400);
  const v = await hg(ctx, `/v3/videos/${encodeURIComponent(id)}`, {}, Video);
  if (v.status === "completed") return { status: "succeeded", urls: v.video_url?.startsWith("https://") ? [v.video_url] : [] };
  if (v.status === "failed") {
    const said = v.failure_message ? v.failure_message.slice(0, 160) : saidBy({ error: v.error }, ctx.key.key);
    return { status: "failed", error: `HeyGen 没做出来（没有扣费）：${said || "没说原因"}` };
  }
  return { status: v.status === "pending" || v.status === "waiting" ? "queued" : "running" };
}

/** The account's remaining quota (free) proves the key. */
async function check(ctx: AdapterContext) {
  return checked(async () => {
    await hg(ctx, "/v2/user/remaining_quota", {}, z.object({ remaining_quota: z.number().nullish() }));
    return [MODEL];
  });
}

export const heygen: VendorAdapter = {
  id: "heygen",
  name: "HeyGen",
  caps: ["talking"],
  keyHelp: "登录 heygen.com，在 Settings › API 复制 API Key；API 钱包要先充值。服务在境外：照片和声音会出境，声音会留在你的 HeyGen 素材里",
  verified: false,
  check,
  catalog,
  estimate,
  create,
  status,
};
