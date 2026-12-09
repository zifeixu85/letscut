import { create } from "zustand";
import type { AssetsView } from "../../server/canvas/assets.ts";
import { t } from "../../core/i18n/index.ts";
import { fileBaseName } from "../../core/file-names.ts";
import { FOLDER_KEY, FOLDERS, type Folder } from "../../core/canvas/anchors.ts";

/** 资产库的接口（src/server/canvas/assets.ts）和开关（顶栏「资产」按钮和画布共用） */

const HEADERS = { "content-type": "application/json", "x-aicut-client": "1" };

async function call<T>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: HEADERS, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? t("canvas.failed", { status: res.status }));
  return data;
}

export type { AssetsView };
/** the kinds a saved asset can be (the folder names are data, core/canvas/anchors.ts; the brand folder is filled from settings) */
export type AssetKind = Exclude<Folder, (typeof FOLDERS)[4]>;
export const ASSET_KINDS: readonly AssetKind[] = FOLDERS.filter((f): f is AssetKind => f !== FOLDERS[4]);
/** a folder's name in the interface language */
export const folderName = (f: Folder): string => t(`canvas.folder.${FOLDER_KEY[f]}`);

export const assetsApi = {
  list: (pid: string) => call<AssetsView>("GET", `/api/canvas/${pid}/assets`),
  save: (pid: string, body: { name: string; kind: AssetKind; look: string; cards: string[]; pinned: boolean; scope: "project" | "mine" }) => call<unknown>("POST", `/api/canvas/${pid}/assets`, body),
  update: (pid: string, id: string, body: { name?: string; look?: string; pinned?: boolean }) => call<unknown>("PATCH", `/api/canvas/${pid}/assets/${id}`, body),
  remove: (pid: string, id: string) => call<unknown>("DELETE", `/api/canvas/${pid}/assets/${id}`),
  toMine: (pid: string, id: string) => call<unknown>("POST", `/api/canvas/${pid}/assets/${id}/to-mine`, {}),
  useMine: (pid: string, mid: string) => call<unknown>("POST", `/api/canvas/${pid}/mine/${mid}/use`, {}),
  mineFile: (path: string) => `/api/canvas/mine/file/${encodeURIComponent(fileBaseName(path))}`,
};

/** 拖资产时 dataTransfer 里的类型：画布放一张主图，生成栏加进参考 */
export const ANCHOR_DRAG = "application/x-aicut-anchor";

/** 资产库开着没有（顶栏的「资产」按钮切换它） */
export const useAssetsOpen = create<{ open: boolean; toggle: () => void; set: (v: boolean) => void }>((set) => ({
  open: false,
  toggle: () => set((s) => ({ open: !s.open })),
  set: (open) => set({ open }),
}));
