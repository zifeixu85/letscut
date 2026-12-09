import type { ModelInfo } from "../../core/generate/models.ts";
import type { CanvasGenAskInput } from "../../server/canvas/ask.ts";
import { t } from "../../core/i18n/index.ts";

/** 画布生成的接口（src/server/canvas/routes.ts）。花积分的发送只在应用窗口里能点（窗口密钥由 window-gate 加上） */

export interface ModelShelf { enabled: boolean; default: string | null; models: ModelInfo[] }
export interface CanvasModels { canChoose: boolean; image: ModelShelf; video: ModelShelf }
export interface Quote { total: number | null; tokenOnly?: boolean; model?: string; modelName?: string; maxRefs?: number; refs?: number; notes?: string[]; error?: string; code?: string; windowOnly?: boolean }

const HEADERS = { "content-type": "application/json", "x-aicut-client": "1" };

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: HEADERS, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; code?: string; total?: number };
  if (!res.ok) throw Object.assign(new Error(data.error ?? t("canvas.failed", { status: res.status })), { code: data.code, total: data.total });
  return data;
}

export const canvasGen = {
  models: () => call<CanvasModels>("GET", "/api/canvas/models"),
  quote: (pid: string, ask: CanvasGenAskInput) => call<Quote>("POST", `/api/canvas/${pid}/quote`, ask).catch((e: Error & { code?: string }) => ({ total: null, error: e.message, code: e.code }) as Quote),
  generate: (pid: string, ask: CanvasGenAskInput) => call<{ group: string; items: string[] }>("POST", `/api/canvas/${pid}/generate`, ask),
  /** 打开画布时按区域摆一次（老项目补齐，不占撤销步；摆过的不再摆） */
  auto: (pid: string) => call<{ laid: boolean }>("POST", `/api/canvas/${pid}/auto`, {}),
  recover: (pid: string) => call<{ groups: number }>("POST", `/api/canvas/${pid}/recover`, {}),
  stop: (pid: string, group: string) => call<{ stopped: boolean }>("POST", `/api/canvas/${pid}/stop/${group}`, {}),
};

export interface BoardShot { n: number; picture: string; frame: string | null; clip: string | null }

/** 用回去（src/server/canvas/use.ts）：放到时间线、换成第 N 镜、取这一帧当图；都和画布同一步撤销 */
export const canvasUse = {
  timeline: (pid: string, cards: string[]) => call<{ placed: number; label: string }>("POST", `/api/canvas/${pid}/use/timeline`, { cards }),
  shot: (pid: string, card: string, n: number) => call<{ label: string }>("POST", `/api/canvas/${pid}/use/shot`, { card, n }),
  frame: (pid: string, card: string, at: number) => call<{ id: string; label: string }>("POST", `/api/canvas/${pid}/use/frame`, { card, at }),
  shots: (pid: string) => call<{ shots: BoardShot[] }>("GET", `/api/canvas/${pid}/shots`),
  /** 剪贴板里的图片、视频、声音存进项目目录，返回路径（再像拖进来的文件一样导入） */
  paste: async (pid: string, blob: Blob): Promise<string> => {
    const r = await fetch(`/api/canvas/${pid}/paste`, { method: "POST", headers: { "x-aicut-client": "1", "content-type": blob.type || "application/octet-stream" }, body: blob });
    const data = (await r.json().catch(() => ({}))) as { path?: string; error?: string };
    if (!r.ok || !data.path) throw new Error(data.error ?? t("canvas.pasteFailed", { status: r.status }));
    return data.path;
  },
};
