import { WINDOW_HINT_WHY } from "./pay.ts";
import { t } from "../../core/i18n/index.ts";

/**
 * 前端请求本机服务只走这一个封装（docs/design-system.md「请求」）。统一：
 * - 请求头 `x-aicut-client: 1`（服务端拦别的网页用），有正文时 `content-type: application/json`；
 * - 出错一律抛 `HttpError`，`message` 是给人看的中文，`code` 给程序分辨；
 * - 窗口门禁（`code: "window_only"`）用全应用同一句话；
 * - 409（已经变了、被拒绝）带上服务端回的数据，调用方要用（例如生成卡的新状态）；
 * - 服务端没有这条路由时回的是网页本身，说「请更新」而不是「请求失败」。
 *
 * 窗口密钥由 src/web/window-gate.ts 包在 fetch 上，这里不用管。
 */

export class HttpError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly data?: unknown) {
    super(message);
    this.name = "HttpError";
  }
}

export const isWindowOnly = (e: unknown): boolean => e instanceof HttpError && e.code === "window_only";
export const isConflict = (e: unknown): boolean => e instanceof HttpError && e.status === 409;

export interface HttpOptions {
  /** act as the user (tool calls the editor makes on the user's behalf) */
  asUser?: boolean;
  signal?: AbortSignal;
}

export const NO_ROUTE = t("common.noFeature");

interface ErrorBody { error?: string; code?: string }

/** read a response the way every route answers: JSON, `{ error, code }` on failure */
export async function readResponse<T>(r: Pick<Response, "ok" | "status" | "headers" | "json">): Promise<T> {
  const type = r.headers.get("content-type") ?? "";
  if (!type.includes("json")) {
    if (r.ok) throw new HttpError(NO_ROUTE, r.status, "no_route");
    throw new HttpError(t("common.requestFailed", { status: r.status }), r.status);
  }
  const data = (await r.json().catch(() => ({}))) as T & ErrorBody;
  if (data.code === "window_only") throw new HttpError(WINDOW_HINT_WHY, r.status, "window_only", data);
  if (r.status === 409) throw new HttpError(data.error ?? t("common.changed"), 409, data.code ?? "conflict", data);
  if (!r.ok || data.error) throw new HttpError(data.error ?? t("common.requestFailed", { status: r.status }), r.status, data.code, data);
  return data;
}

export async function http<T>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown, opts: HttpOptions = {}): Promise<T> {
  const headers: Record<string, string> = { "x-aicut-client": "1" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (opts.asUser) Object.assign(headers, { "x-aicut-author": "user", "x-aicut-surface": "app" });
  let r: Response;
  try {
    r = await fetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, signal: opts.signal });
  } catch (e) {
    if ((e as { name?: string }).name === "AbortError") throw e;
    throw new HttpError(t("common.offline"), 0, "offline");
  }
  return readResponse<T>(r);
}

/** a client for one route prefix: `const api = httpClient("/api/wb/clips"); api.get("/sessions")` */
export function httpClient(base: string) {
  const at = (path: string) => (path.startsWith("/api/") ? path : `${base}${path.startsWith("/") ? "" : "/"}${path}`);
  return {
    get: <T>(path: string, opts?: HttpOptions) => http<T>("GET", at(path), undefined, opts),
    post: <T>(path: string, body?: unknown, opts?: HttpOptions) => http<T>("POST", at(path), body ?? {}, opts),
    put: <T>(path: string, body?: unknown, opts?: HttpOptions) => http<T>("PUT", at(path), body ?? {}, opts),
    del: <T>(path: string, opts?: HttpOptions) => http<T>("DELETE", at(path), undefined, opts),
  };
}
