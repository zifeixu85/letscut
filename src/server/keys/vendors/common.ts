import { z } from "zod";
import { VendorError, type AdapterContext, type CatalogEntry } from "../types.ts";

/**
 * What the six vendor adapters share (docs/keys.md). Every call carrying a key goes through `request`: https only, to
 * one of the vendor's own hosts, no redirect followed (a redirect could carry the key elsewhere), a time limit, and a
 * failure turned into a short Chinese VendorError that never quotes the key. Answers are read with zod (`parsed`).
 * Request handling is ported from the platform (ai-platform app/upstream.py, app/media_providers.py, app/speech.py).
 */

/** ¥ per US$ (src/core/keys/units.ts: 1 积分 = ¥0.1, US$1 = 72 积分) — for vendors whose list prices are in 元. */
export const CNY_PER_USD = 7.2;
export const cnyToUsd = (cny: number): number => cny / CNY_PER_USD;

const UA = "aicut-workbench/2.0 (own keys)";
const MAX_JSON = 8 * 1024 * 1024;

export interface Vendor {
  /** the vendor's name in messages: 「EvoLink」 */
  name: string;
  /** the only hosts this vendor's key may be sent to */
  hosts: readonly string[];
  /** where the user manages the key or tops up, for messages */
  site: string;
}

export interface CallOpts {
  method?: "GET" | "POST" | "DELETE";
  /** the key goes in here, in the header the vendor documents */
  headers: Record<string, string>;
  json?: unknown;
  form?: FormData;
  timeoutMs?: number;
  maxBytes?: number;
}

/** A vendor-specific reading of a refusal (its own error codes), before the generic one. */
export type Refine = (status: number, data: unknown, said: string) => VendorError | undefined;

export async function request(v: Vendor, ctx: AdapterContext, url: string, o: CallOpts): Promise<Response> {
  const u = new URL(url);
  if (u.protocol !== "https:" || !v.hosts.includes(u.hostname)) throw new VendorError(`${v.name} 的地址不对，已拦下（没有发出 Key）`, "failed");
  const body = o.form ?? (o.json !== undefined ? JSON.stringify(o.json) : undefined);
  let res: Response;
  try {
    res = await ctx.fetch(u, {
      method: o.method ?? (body !== undefined ? "POST" : "GET"),
      redirect: "manual",
      signal: AbortSignal.timeout(o.timeoutMs ?? 30_000),
      headers: { "User-Agent": UA, Accept: "application/json", ...(o.json !== undefined ? { "Content-Type": "application/json" } : {}), ...o.headers },
      body,
    });
  } catch (e) {
    // never e.message: it can carry the address and, for some runtimes, the request
    const timeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    throw new VendorError(timeout ? `${v.name} 太久没有回应：稍后再试（这次可能已经提交，先去 ${v.site} 看看）` : `连不上 ${v.name}：检查网络后再试`, timeout ? "timeout" : "unreachable");
  }
  if (res.status >= 300 && res.status < 400) throw new VendorError(`${v.name} 把请求转去了别的地址，已拦下：稍后再试`, "failed", res.status);
  return res;
}

/** The whole answer, refused when it is larger than `max`. */
export async function bytesOf(v: Vendor, res: Response, max: number): Promise<Buffer> {
  if (Number(res.headers.get("content-length") ?? 0) > max) throw new VendorError(`${v.name} 返回的内容太大，已拦下`, "failed");
  let buf: Buffer;
  try { buf = Buffer.from(await res.arrayBuffer()); } catch {
    throw new VendorError(`${v.name} 的回答中途断了：稍后再试`, "unreachable");
  }
  if (buf.length > max) throw new VendorError(`${v.name} 返回的内容太大，已拦下`, "failed");
  return buf;
}

const jsonOf = (buf: Buffer): unknown => { try { return JSON.parse(buf.toString("utf8") || "{}"); } catch { return null; } };

/** A JSON call: the parsed answer, or the vendor's refusal as a VendorError. */
export async function call<T>(v: Vendor, ctx: AdapterContext, url: string, o: CallOpts, schema: z.ZodType<T>, refine?: Refine): Promise<T> {
  const res = await request(v, ctx, url, o);
  const data = jsonOf(await bytesOf(v, res, o.maxBytes ?? MAX_JSON));
  if (!res.ok) throw refusal(v, ctx, res, data, refine);
  if (data === null) throw new VendorError(`${v.name} 的回答看不懂：稍后再试`, "failed");
  return parsed(v, schema, data);
}

export function parsed<T>(v: Vendor, schema: z.ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (!r.success) throw new VendorError(`${v.name} 的回答看不懂（格式可能变了）：稍后再试，还不行请告诉我们`, "failed");
  return r.data;
}

/** The vendor's own words for a failure, cut short and without the key (some echo what they were sent). */
export function saidBy(data: unknown, key: string): string {
  const d = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const pick = (x: unknown): string => {
    if (typeof x === "string") return x;
    if (Array.isArray(x)) return pick(x[0]);
    if (x && typeof x === "object") { const o = x as Record<string, unknown>; return pick(o.message ?? o.msg ?? o.detail ?? o.error ?? ""); }
    return "";
  };
  const text = pick(d.error ?? d.detail ?? d.message ?? d.msg ?? (d.base_resp as Record<string, unknown> | undefined)?.status_msg ?? "");
  return scrub(text, key).slice(0, 160);
}

export const scrub = (text: string, key: string): string => (key.length >= 8 ? text.split(key).join("***") : text);

export function refusal(v: Vendor, ctx: AdapterContext, res: Response, data: unknown, refine?: Refine): VendorError {
  const said = saidBy(data, ctx.key.key);
  const own = refine?.(res.status, data, said);
  if (own) return own;
  if (res.status === 401) return new VendorError(`${v.name} 的 Key 无效或已作废：去 ${v.site} 重新复制一把，在「我的 Key」里换上`, "invalid_key", 401);
  if (res.status === 429) {
    const wait = Number(res.headers.get("retry-after"));
    return new VendorError(`${v.name} 限速了：${Number.isFinite(wait) && wait > 0 ? `等 ${Math.min(600, Math.ceil(wait))} 秒` : "等一会儿"}再试（这次没有扣费）`, "rate_limited", 429);
  }
  // before 403: some vendors refuse an empty account with 403
  if (res.status === 402 || /insufficient|balance|余额|欠费/i.test(said)) return new VendorError(`${v.name} 账户余额不足：去 ${v.site} 充值后再试（这次没有扣费）`, "insufficient_balance", 402);
  if (res.status === 403) return new VendorError(`${v.name} 拒绝了这把 Key（无效，或没有这项权限）：去 ${v.site} 检查`, "invalid_key", 403);
  if (res.status >= 500) return new VendorError(`${v.name} 出错了（${res.status}）：稍后再试`, "failed", res.status);
  return new VendorError(`${v.name} 不接受这次请求：${said || "参数不对"}`, "failed", res.status);
}

/** A refusal read from a non-JSON call (audio, DELETE): the vendor's error body when it sent one. */
export async function refused(v: Vendor, ctx: AdapterContext, res: Response, refine?: Refine): Promise<VendorError> {
  const data = await bytesOf(v, res, 64 * 1024).then(jsonOf, () => null);
  return refusal(v, ctx, res, data, refine);
}

/** A check: the models a working key opens, or why it does not work (never thrown: 「我的 Key」 shows the message). */
export async function checked(run: () => Promise<string[]>): Promise<{ ok: true; models: string[] } | { ok: false; message: string }> {
  try { return { ok: true, models: await run() }; } catch (e) {
    return { ok: false, message: e instanceof VendorError ? e.message : "检查 Key 时出错了：稍后再试" };
  }
}

// ---------- the request bodies the app sends ----------

export const str = (b: Record<string, unknown>, name: string): string | undefined => (typeof b[name] === "string" && (b[name] as string).length ? (b[name] as string) : undefined);
export const num = (b: Record<string, unknown>, name: string): number | undefined => (typeof b[name] === "number" && Number.isFinite(b[name]) ? (b[name] as number) : undefined);

export const TASK_ID = /^[\w.:-]{4,120}$/;
export function taskId(v: Vendor, value: unknown): string {
  const id = typeof value === "string" || typeof value === "number" ? String(value) : "";
  // it answered 2xx: the task may exist all the same, so say where to look before trying again
  if (!TASK_ID.test(id)) throw new VendorError(`${v.name} 没有返回任务号：先去 ${v.site} 看看是否已经在生成，再决定要不要重试`, "failed");
  return id;
}

const TYPES: Record<string, string> = { "image/jpg": "image/jpeg", "audio/x-wav": "audio/wav", "audio/wave": "audio/wav", "audio/mp3": "audio/mpeg", "audio/m4a": "audio/mp4", "audio/x-m4a": "audio/mp4" };
const DATA_URL = /^data:([\w.+-]+\/[\w.+-]+);base64,/;
export const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "audio/wav": "wav", "audio/mpeg": "mp3", "audio/mp4": "m4a" };

/** The bytes and type of a data: URL the app sent (a photo, a recording), checked against what the vendor takes. */
export function fromDataUrl(value: unknown, what: string, types: readonly string[], maxBytes: number): { bytes: Buffer; type: string } {
  const m = typeof value === "string" ? DATA_URL.exec(value.slice(0, 60)) : null;
  const type = m ? TYPES[m[1]!.toLowerCase()] ?? m[1]!.toLowerCase() : "";
  if (!m || !types.includes(type)) throw new VendorError(`${what}要是 ${types.map((t) => EXT[t] ?? t).join(" / ")} 文件`, "not_supported", 400);
  const bytes = Buffer.from((value as string).slice(m[0].length), "base64");
  if (!bytes.length) throw new VendorError(`${what}是空的`, "not_supported", 400);
  if (bytes.length > maxBytes) throw new VendorError(`${what}太大（上限 ${Math.floor(maxBytes / 1024 / 1024)} MB）`, "not_supported", 413);
  return { bytes, type };
}

/** Length of a wav's sound from its header (what the talking estimate is given when it has no `seconds`). */
export function wavSeconds(b: Buffer): number | null {
  if (b.length < 12 || b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WAVE") return null;
  let byteRate = 0;
  for (let at = 12; at + 8 <= b.length;) {
    const id = b.toString("ascii", at, at + 4);
    const size = b.readUInt32LE(at + 4);
    if (id === "fmt " && at + 20 <= b.length) byteRate = b.readUInt32LE(at + 16);
    if (id === "data") return byteRate ? Math.min(size, b.length - at - 8) / byteRate : null;
    at += 8 + size + (size % 2);
  }
  return null;
}

/** Seconds of speech a talking request is priced by: `seconds` (estimate), else read from the wav it carries. */
export function speechSeconds(body: Record<string, unknown>): number {
  const given = num(body, "seconds");
  if (given !== undefined && given > 0) return given;
  const audio = str(body, "audio");
  const s = audio?.startsWith("data:audio/") ? wavSeconds(Buffer.from(audio.slice(audio.indexOf(",") + 1), "base64")) : null;
  if (!s) throw new VendorError("读不出这段声音有多长：请用 wav 文件", "not_supported", 400);
  return s;
}

/** Addresses of results we may fetch: https only. */
export const httpsOnly = (list: unknown[]): string[] => list.filter((u): u is string => typeof u === "string" && u.startsWith("https://")).slice(0, 10);

export const blob = (bytes: Buffer, type: string): Blob => new Blob([new Uint8Array(bytes)], { type });

// ---------- model parameters (ai-platform app/media_spec.py) ----------

/** A parameter: our name, the vendor's field, the values, the default; price true = part of the tier, "per" = × it. */
export interface Param { name: string; field?: string; values: readonly unknown[]; default: unknown; price?: true | "per"; send?: Record<string, unknown> }

export const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

const same = (a: unknown, b: unknown): boolean =>
  typeof b === "boolean" || typeof a === "boolean" ? a === b
    : typeof b === "number" ? Number(a) === b
      : String(a).trim().toUpperCase() === String(b).toUpperCase();

/** The request's choices for each parameter, checked, with the defaults for those not given. */
export function choose(model: string, params: readonly Param[], body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of params) {
    const asked = body[p.name] === undefined || body[p.name] === null || body[p.name] === "" ? p.default : body[p.name];
    const hit = p.values.find((x) => same(asked, x));
    if (hit === undefined) throw new VendorError(`「${model}」的 ${p.name} 只能是 ${p.values.length > 8 ? `${p.values[0]}–${p.values.at(-1)}` : p.values.join(" / ")}`, "not_supported", 400);
    out[p.name] = hit;
  }
  return out;
}

/** The price tier of these choices (「720p·false」), '' when the model has one price. */
export const tierOf = (params: readonly Param[], chosen: Record<string, unknown>): string =>
  params.filter((p) => p.price === true).map((p) => String(chosen[p.name])).join("·");

/** The vendor's fields for these choices (a `send` turns a value into the vendor's word: 可灵 sound on / off). */
export const fields = (params: readonly Param[], chosen: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(params.map((p) => [p.field ?? p.name, p.send?.[String(chosen[p.name]).toLowerCase()] ?? chosen[p.name]]));

/** What /v1/models shows of the parameters. */
export const describe = (params: readonly Param[]): NonNullable<CatalogEntry["params"]> =>
  params.map((p) => ({ name: p.name, values: [...p.values], default: p.default, ...(p.price ? { priced: true } : {}) }));
