import type { OnlineSource, SoundStats } from "../../core/sound/online.ts";

/** The panel's and the settings row's calls to the plugin's tools (src/server/sound/tools.ts). */

export interface OnlineStatus { enabled: boolean; sources: Record<OnlineSource, boolean>; notice: string }

export interface OnlineResult {
  key: string; source: string; title: string; author?: string; seconds?: number; license: string; needsCredit: boolean;
  popularity: string; stats?: SoundStats; score: number; preview?: string; page: string; uploaderSays?: string;
}

export interface OnlineSearchResult {
  off?: boolean;
  message?: string;
  sounds: OnlineResult[];
  problems: Array<{ source: string; message: string }>;
  person: Array<{ source: string; url: string; message: string }>;
}

export interface OnlineAdded { assetId: string; credit: string; needsCredit?: boolean }

async function tool<T>(name: string, body: unknown): Promise<T> {
  const r = await fetch(`/api/tools/${name}`, { method: "POST", headers: { "content-type": "application/json", "x-aicut-client": "1", "x-aicut-author": "user", "x-aicut-surface": "app" }, body: JSON.stringify(body) });
  const data = (await r.json().catch(() => ({}))) as { ok?: boolean; result?: T; error?: string };
  if (!data.ok) throw new Error(data.error ?? `请求失败（${r.status}）`);
  return data.result as T;
}

export const onlineApi = {
  status: () => tool<OnlineStatus>("online_sound_status", {}),
  setEnabled: (enabled: boolean) => tool<OnlineStatus>("online_sound_switch", { enabled }),
  setSource: (source: OnlineSource, on: boolean) => tool<OnlineStatus>("online_sound_switch", { sources: { [source]: on } }),
  search: (query: string) => tool<OnlineSearchResult>("search_online_sound", { query, limit: 24 }),
  preview: (key: string) => tool<{ dataUrl: string }>("preview_online_sound", { key }),
  add: (projectId: string, key: string, start: number) => tool<OnlineAdded>("add_online_sound", { projectId, key, start }),
  addDownloaded: (projectId: string, path: string, start: number) => tool<OnlineAdded>("add_downloaded_sound", { projectId, path, source: "pixabay", start }),
};
