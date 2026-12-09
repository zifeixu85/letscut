import { randomBytes } from "node:crypto";
import { z } from "zod";
import { usdToUnits } from "../../../core/keys/units.ts";
import { VendorError, type AdapterContext, type CatalogEntry, type GenKindHere, type Region, type TaskState, type VendorAdapter } from "../types.ts";
import { blob, call, checked, choose, cnyToUsd, describe, EXT, fromDataUrl, request, speechSeconds, taskId, TASK_ID, type Param, type Refine, type Vendor } from "./common.ts";

/**
 * 阿里云百炼 with the user's own key: 照片说话 on 万相数字人 (wan2.2-s2v), ported from the platform (ai-platform
 * app/media_providers.py _s2v_create, _dashscope_upload, _dashscope_status). The photo is checked first (face-detect:
 * one without a single clear face is turned down before anything is charged), then the photo and the speech are put
 * in 百炼's temporary file store (about 48 hours) and the task started. The key goes as a bearer token to 百炼's API
 * host of the account's region only; the file store is sent no key (its upload policy is the permission).
 *
 * International accounts (dashscope-intl): whether 百炼 International serves wan2.2-s2v is not known. The code path is
 * the same; a refusal says the model is not open to the key. Its price is assumed equal to China's until checked.
 */

const API: Record<Region, string> = { cn: "https://dashscope.aliyuncs.com/api/v1", intl: "https://dashscope-intl.aliyuncs.com/api/v1" };
const regionOf = (ctx: AdapterContext): Region => ctx.key.region ?? "cn";
const vendor = (r: Region): Vendor => ({ name: r === "intl" ? "阿里云百炼国际版" : "阿里云百炼", hosts: [new URL(API[r]).hostname], site: "百炼控制台的 API-KEY 页面" });
const auth = (ctx: AdapterContext) => ({ Authorization: `Bearer ${ctx.key.key}` });

/** app/media_catalog.py TALKING_MODELS wan2.2-s2v route (百炼官方): 元 per second, by resolution */
const S2V_CNY: Record<string, number> = { "480P": 0.5, "720P": 0.9 };
/** the same entry's note: the face check before each run, 0.004 元 a photo */
const FACE_CHECK_CNY = 0.004;

const MODEL = "wan2.2-s2v";
const DETECT = "wan2.2-s2v-detect";
const PARAMS: Param[] = [{ name: "resolution", field: "resolution", values: ["480P", "720P"], default: "480P", price: true }];
/** app/media_catalog.py WAN_S2V_SPEC: speech under 20 seconds, 15 MB; photo 10 MB */
const MAX_SECONDS = 19.9;
const PHOTO_TYPES = ["image/png", "image/jpeg", "image/webp", "image/bmp"];
const OSS_HOST = /^[\w.-]+\.aliyuncs\.com$/;

function catalog(region: Region = "cn"): CatalogEntry[] {
  return [{
    key: MODEL, kind: "talking", display_name: "万相数字人 2.2", vendor: "阿里云", intro: "一张人像照片加一段话（20 秒内），做成口型对上的视频，480P / 720P；一个账号同时只跑一个任务",
    params: describe(PARAMS), per_second: Object.fromEntries(Object.entries(S2V_CNY).map(([k, v]) => [k, usdToUnits(cnyToUsd(v))])),
    max_audio_seconds: MAX_SECONDS, cross_border: region === "intl", typical_seconds: 180,
  }];
}

function secondsOf(body: Record<string, unknown>): number {
  const s = speechSeconds(body);
  if (s > MAX_SECONDS) throw new VendorError(`万相数字人一段话最长 ${MAX_SECONDS} 秒，这段 ${s.toFixed(1)} 秒：请切成几段`, "not_supported", 400);
  return s;
}

/** 百炼 bills the seconds it makes (about the speech's length) plus the face check. */
function estimate(kind: GenKindHere, body: Record<string, unknown>): number | null {
  if (kind !== "talking" || body.model !== MODEL) return null;
  const res = String(choose("万相数字人", PARAMS, body).resolution);
  return cnyToUsd((S2V_CNY[res] ?? 0) * secondsOf(body) + FACE_CHECK_CNY);
}

/** 百炼's errors: {code, message}. */
const refine = (r: Region): Refine => (status, data) => {
  const code = String((data as { code?: unknown } | null)?.code ?? "");
  if (code === "InvalidApiKey") return new VendorError(`百炼的 Key 无效或已作废：去 ${vendor(r).site} 重新复制一把`, "invalid_key", status);
  if (code === "Arrearage") return new VendorError("百炼账户欠费了：充值后再试（这次没有扣费）", "insufficient_balance", 402);
  if (/Throttling/i.test(code)) return new VendorError("百炼限速了（万相数字人一个账号同时只跑一个任务）：等前一段做完再试", "rate_limited", 429);
  if (/AccessDenied|Model\.?(NotFound|Unsupported)|ModelNotFound/i.test(code)) {
    return new VendorError(`这把百炼 Key 没有开通万相数字人（wan2.2-s2v）：在百炼控制台开通后再试${r === "intl" ? "；国际版可能还没有这个模型，可以改用国内版的 Key" : ""}`, "not_supported", 403);
  }
  if (code === "DataInspectionFailed") return new VendorError("内容没有通过百炼的审核：换一张照片或一段声音（这次没有扣费）", "failed", 400);
  return undefined;
};

const Policy = z.object({ data: z.object({
  upload_host: z.string(), upload_dir: z.string().min(1).max(400), oss_access_key_id: z.string(), policy: z.string(), signature: z.string(),
  x_oss_object_acl: z.string().nullish(), x_oss_forbid_overwrite: z.string().nullish(),
}) });

/** A file put in 百炼's store for one model: its oss:// address (app/media_providers.py _dashscope_upload). */
async function upload(ctx: AdapterContext, model: string, file: { bytes: Buffer; type: string }): Promise<string> {
  const r = regionOf(ctx);
  const p = (await call(vendor(r), ctx, `${API[r]}/uploads?action=getPolicy&model=${encodeURIComponent(model)}`, { headers: auth(ctx) }, Policy, refine(r))).data;
  const host = URL.canParse(p.upload_host) ? new URL(p.upload_host) : null;
  if (!host || host.protocol !== "https:" || !OSS_HOST.test(host.hostname)) throw new VendorError("百炼没有给出可用的上传地址：稍后再试", "failed");
  const key = `${p.upload_dir}/${randomBytes(8).toString("hex")}.${EXT[file.type] ?? "bin"}`;
  const form = new FormData();
  // the policy's fields first, the file last (OSS reads them in order)
  for (const [k, v] of [["OSSAccessKeyId", p.oss_access_key_id], ["policy", p.policy], ["Signature", p.signature], ["key", key],
    ["x-oss-object-acl", p.x_oss_object_acl ?? "private"], ["x-oss-forbid-overwrite", p.x_oss_forbid_overwrite ?? "true"], ["success_action_status", "200"]] as const) form.append(k, v);
  form.append("file", blob(file.bytes, file.type), key.split("/").pop()!);
  // no key here: only the signed policy
  const store: Vendor = { name: "百炼的文件存储", hosts: [host.hostname], site: "百炼控制台" };
  const res = await request(store, ctx, host.href, { headers: {}, form, timeoutMs: 120_000 });
  // the body is read only to give the connection back; its content does not matter, and the status below decides
  await res.arrayBuffer().catch(() => undefined);
  if (!res.ok) throw new VendorError(`照片或声音没能传到百炼（${res.status}）：稍后再试`, "failed", res.status);
  return `oss://${key}`;
}

const OSS = { "X-DashScope-OssResourceResolve": "enable" };

async function create(kind: GenKindHere, body: Record<string, unknown>, ctx: AdapterContext): Promise<{ taskId: string }> {
  if (kind !== "talking" || body.model !== MODEL) throw new VendorError(`百炼这里没有「${String(body.model)}」`, "not_supported", 400);
  const r = regionOf(ctx);
  const v = vendor(r);
  const resolution = choose("万相数字人", PARAMS, body).resolution;
  const photo = fromDataUrl(body.image, "照片", PHOTO_TYPES, 10 * 1024 * 1024);
  const audio = fromDataUrl(body.audio, "这段声音", ["audio/wav", "audio/mpeg"], 15 * 1024 * 1024);
  secondsOf(body);
  // the photo checked first: a refusal here ends it before anything is charged
  const detected = await call(v, ctx, `${API[r]}/services/aigc/image2video/face-detect`, {
    headers: { ...auth(ctx), ...OSS }, json: { model: DETECT, input: { image_url: await upload(ctx, DETECT, photo) } }, timeoutMs: 60_000,
  }, z.object({ output: z.object({ check_pass: z.boolean().nullish() }).nullish() }), refine(r));
  if (detected.output?.check_pass !== true) throw new VendorError("照片没通过人像检测：请用单人、正脸清晰、光线好的照片（这次没有扣费）", "failed", 400);
  const [audioUrl, photoUrl] = await Promise.all([upload(ctx, MODEL, audio), upload(ctx, MODEL, photo)]);
  const started = await call(v, ctx, `${API[r]}/services/aigc/image2video/video-synthesis`, {
    headers: { ...auth(ctx), ...OSS, "X-DashScope-Async": "enable" }, timeoutMs: 120_000,
    json: { model: MODEL, input: { image_url: photoUrl, audio_url: audioUrl }, parameters: { resolution } },
  }, z.object({ output: z.object({ task_id: z.string() }).nullish() }), refine(r));
  return { taskId: taskId(v, started.output?.task_id) };
}

const Task = z.object({ output: z.object({
  task_status: z.string(), video_url: z.string().nullish(), results: z.object({ video_url: z.string().nullish() }).nullish(), code: z.string().nullish(), message: z.string().nullish(),
}) });

/** 百炼 gives results as http:// links into its own OSS; the same signed link works over https (app/media_providers.py _oss_https). */
function https(url: string | null | undefined): string | undefined {
  if (!url || !URL.canParse(url)) return undefined;
  const u = new URL(url);
  if (u.protocol === "http:" && u.hostname.endsWith(".aliyuncs.com")) u.protocol = "https:";
  return u.protocol === "https:" ? u.href : undefined;
}

async function status(kind: GenKindHere, id: string, ctx: AdapterContext): Promise<TaskState> {
  if (kind !== "talking" || !TASK_ID.test(id)) throw new VendorError("任务号不对", "failed", 400);
  const r = regionOf(ctx);
  const o = (await call(vendor(r), ctx, `${API[r]}/tasks/${encodeURIComponent(id)}`, { headers: auth(ctx) }, Task, refine(r))).output;
  if (o.task_status === "SUCCEEDED") {
    const url = https(o.video_url ?? o.results?.video_url);
    return { status: "succeeded", urls: url ? [url] : [] };
  }
  if (o.task_status === "FAILED" || o.task_status === "CANCELED") {
    const refused = /DataInspectionFailed/i.test(o.code ?? "");
    return { status: "failed", error: refused ? "内容没有通过百炼的审核（没有扣费）" : `百炼没做出来（没有扣费）：${(o.message ?? o.code ?? "没说原因").slice(0, 160)}` };
  }
  // UNKNOWN (百炼 forgets tasks after 24 hours, and may not find one just made yet) counts as still running
  return { status: o.task_status === "PENDING" ? "queued" : "running" };
}

/** An upload policy for the model (free, nothing stored) proves the key and that the model is open to it. */
async function check(ctx: AdapterContext) {
  return checked(async () => {
    const r = regionOf(ctx);
    await call(vendor(r), ctx, `${API[r]}/uploads?action=getPolicy&model=${MODEL}`, { headers: auth(ctx) }, Policy, refine(r));
    return [MODEL];
  });
}

export const dashscope: VendorAdapter = {
  id: "dashscope",
  name: "阿里云百炼",
  caps: ["talking"],
  regions: ["cn", "intl"],
  keyHelp: "登录阿里云百炼控制台，在「API-KEY」页创建一把，并在模型广场开通万相数字人（wan2.2-s2v）。国内版和国际版是不同的账号；国际版是否有这个模型还没确认",
  verified: false,
  check,
  catalog,
  estimate,
  create,
  status,
};
