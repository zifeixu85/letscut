import type { Job } from "../lib/api.ts";
import type { FormatInfo } from "../../core/visuals/formats.ts";
import type { NumberMoment } from "../../core/visuals/numbers.ts";
import type { TalkScope, TalkTask } from "../../core/visuals/talking.ts";
import { t } from "../../core/i18n/index.ts";

/** Client for the visual tools (/api/visuals/…): graphics, footage, speaker windows, size versions. */

/** A refused request; `code` says why when the server gives one ("window_only": only the app window may do this). */
export class VisualsError extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, { method, headers: { "x-aicut-client": "1", ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const data = (await r.json().catch(() => ({}))) as { error?: string; code?: string };
  if (!r.ok || data.error) throw new VisualsError(data.error ?? t("common.requestFailed", { status: r.status }), data.code);
  return data as T;
}

export interface CatalogTemplate { id: string; name: string; hint: string; group: "chart" | "card"; seconds: number }
export interface CatalogStyle { id: string; name: string; hint: string; accent?: string; panel?: string; text?: string }
export interface Catalog { templates: CatalogTemplate[]; styles: CatalogStyle[]; formats: FormatInfo[]; placements: Array<{ id: string; name: string }> }

export interface StockItem { provider: "pexels" | "pixabay"; id: string; kind: "video" | "image"; title: string; thumb: string; preview?: string; download: string; width: number; height: number; duration?: number; author: string; page: string; license: string }
export interface BrollCandidate { source: "project" | "library" | "folder" | "stock"; ref: string; name: string; kind: "video" | "image"; path?: string; assetId?: string; duration?: number; width?: number; height?: number; score: number; why?: string; stock?: StockItem }
export type FootageSource = { assetId: string } | { path: string } | { stock: StockItem };
export interface WindowOpts { corner?: "tl" | "tr" | "bl" | "br"; shape?: "circle" | "rounded"; size?: number; border?: number; borderColor?: string; shadow?: number; zoom?: number }
export interface AvatarOpts { corner?: "auto" | "tl" | "tr" | "bl" | "br"; size?: number; ring?: boolean; ringColor?: string; start?: number; end?: number }
export interface FormatResult { format: string; path: string; width: number; height: number; qa: { ok: boolean; checks: Array<{ name: string; ok: boolean; detail: string }> }; delivered?: string }
/** A finished size-version export: the files, and where they were placed in the user's export folder */
export interface FormatsDone { results: FormatResult[]; folder?: string; deliverError?: string }
const shortPath = (p: string) => p.replace(/^\/Users\/[^/]+/, "~");
/** One line saying where the exported sizes are (or why they stayed in the app). */
export function deliveryLine(d: FormatsDone): { text: string; reveal?: string; error?: string } {
  if (d.deliverError) return { text: t("editor.output.deliverFailed"), error: d.deliverError };
  if (d.folder) return { text: t("editor.output.placedAt", { path: shortPath(d.folder) }), reveal: d.folder };
  const one = d.results[0]?.delivered;
  return one ? { text: t("editor.output.placedAt", { path: shortPath(one) }), reveal: one } : { text: "" };
}
export interface VisualSettingsView { brollFolders: string[]; pexels: boolean; pixabay: boolean }
/** a lip-sync model offered by 平台 (src/server/visuals/talking-platform.ts) */
export interface TalkModel { key: string; name: string; vendor?: string; crossBorder: boolean; maxSeconds: number; resolutions: string[]; defaultResolution: string; perSecond: Record<string, number>; typicalSeconds?: number }
/** the project's talking task and the run going on, if any (src/server/visuals/talking-task.ts) */
export interface TalkView { task: TalkTask | null; job: Job | null }
/** null clears a choice; what is left out stays as it is */
export interface TalkChoices { photo?: { assetId: string } | null; model?: string | null; resolution?: string | null; scope?: TalkScope; mode?: "corner" | "full" }
export interface TalkEstimate {
  platform: "ok" | "no_key" | "off" | "error"; message?: string; models: TalkModel[]; model?: string; resolution?: string;
  pieces: number; seconds: number; credits?: number; typicalSeconds?: number; crossBorder?: boolean; photo: boolean; blocked?: string;
}
export interface TalkRun { model?: string; resolution?: string; photo?: { assetId: string } | { path: string }; scope: TalkScope; mode: "corner" | "full"; consent: true }

const talkQuery = ({ scope, ...q }: { model?: string; resolution?: string; scope: TalkScope }) => new URLSearchParams(Object.entries({ ...q, ...(typeof scope === "string" ? { scope } : { start: String(scope.start), end: String(scope.end) }) }).filter((e): e is [string, string] => Boolean(e[1])));

let catalog: Promise<Catalog> | null = null;

export const visualsApi = {
  catalog: () => (catalog ??= req<Catalog>("GET", "/api/visuals/catalog").catch((e) => { catalog = null; throw e; })),
  moments: (pid: string) => req<{ transcribed: boolean; numbers: NumberMoment[]; structure: Array<{ start: number; end: number; index: string; title: string; text: string }> }>("GET", `/api/visuals/projects/${pid}/moments`),
  addVisual: (pid: string, body: { template: string; params: Record<string, unknown>; style?: string; start: number; seconds?: number; label?: string }) => req<{ clipId: string; version: number; placement: string; why?: string; speakerWindow?: boolean }>("POST", `/api/visuals/projects/${pid}/visual`, body),
  footage: (pid: string, source: FootageSource, footage: { start: number; duration: number; mode: "fill" | "window"; speaker: false | WindowOpts; volume?: number }) => req<{ group: string; version: number }>("POST", `/api/visuals/projects/${pid}/footage`, { source, footage }),
  speakerWindow: (pid: string, body: WindowOpts & { start: number; end: number }) => req<{ group: string; version: number }>("POST", `/api/visuals/projects/${pid}/speaker-window`, body),
  avatar: (pid: string, source: { assetId: string } | { path: string }, avatar: AvatarOpts) => req<{ group: string; corner: string; version: number; speaking: number }>("POST", `/api/visuals/projects/${pid}/avatar`, { source, avatar }),
  mask: (pid: string, body: { clipId: string; shape: "none" | "circle" | "rounded" | "rect"; radius?: number; border?: number; borderColor?: string; shadow?: number; cx?: number; cy?: number; zoom?: number; aspect?: number }) => req<{ version: number }>("POST", `/api/visuals/projects/${pid}/mask`, body),
  searchBroll: (pid: string, body: { query: string; queryEn?: string; sources?: Array<"project" | "library" | "folder" | "stock">; folder?: string; kind?: "video" | "image" | "any"; limit?: number }) => req<{ items: BrollCandidate[]; notes: string[] }>("POST", `/api/visuals/projects/${pid}/broll/search`, body),
  reframe: (pid: string) => req<Job>("POST", `/api/visuals/projects/${pid}/reframe`, {}),
  renderFormats: (pid: string, formats?: string[], quality: "preview" | "final" = "final") => req<Job>("POST", `/api/visuals/projects/${pid}/render-formats`, { formats, quality }),
  jianyingFormats: (pid: string, formats?: string[]) => req<Array<{ format: string; name: string; folder: string; registered: boolean; notes: string[] }>>("POST", `/api/visuals/projects/${pid}/jianying-formats`, { formats }),
  settings: () => req<VisualSettingsView>("GET", "/api/visuals/settings"),
  talkEstimate: (pid: string, q: { model?: string; resolution?: string; scope: TalkScope }) => req<TalkEstimate>("GET", `/api/visuals/projects/${pid}/talking/estimate?${talkQuery(q)}`),
  talking: (pid: string, body: TalkRun) => req<Job>("POST", `/api/visuals/projects/${pid}/talking`, body),
  photo: (pid: string, path: string) => req<{ assetId: string }>("POST", `/api/visuals/projects/${pid}/photo`, { path }),
  talkTask: (pid: string) => req<TalkView>("GET", `/api/visuals/projects/${pid}/talking/task`),
  talkOpen: (pid: string, choices: TalkChoices) => req<TalkView>("POST", `/api/visuals/projects/${pid}/talking/task`, choices),
  talkCancel: (pid: string, id: string) => req<{ ok: boolean }>("DELETE", `/api/visuals/projects/${pid}/talking/task/${id}`),
  saveSettings: (patch: { brollFolders?: string[]; pexelsKey?: string; pixabayKey?: string }) => req<VisualSettingsView>("PUT", "/api/visuals/settings", patch),
};

export const exportFileUrl = (pid: string, name: string) => `/api/visuals/projects/${pid}/export-file?name=${encodeURIComponent(name)}`;
export const libraryPosterUrl = (path: string, pid?: string) => `/api/visuals/library/poster?path=${encodeURIComponent(path)}${pid ? `&project=${pid}` : ""}`;
export const libraryFileUrl = (path: string, pid?: string) => `/api/visuals/library/file?path=${encodeURIComponent(path)}${pid ? `&project=${pid}` : ""}`;

/** Poll a job until it finishes (the editor also gets job events over the socket; workbench pages poll). */
export async function waitJob(pid: string, jobId: string, onProgress?: (j: Job) => void, signal?: AbortSignal): Promise<Job> {
  for (;;) {
    if (signal?.aborted) throw new Error(t("editor.preview.jobCancelled"));
    const jobs = await req<Job[]>("GET", `/api/projects/${pid}/jobs`);
    const j = jobs.find((x) => x.id === jobId);
    if (!j) throw new Error(t("editor.preview.jobGone"));
    onProgress?.(j);
    if (j.status === "done") return j;
    if (j.status === "error") throw new Error(j.message ?? t("editor.preview.jobFailed", { label: j.label }));
    await new Promise((r) => setTimeout(r, 900));
  }
}
