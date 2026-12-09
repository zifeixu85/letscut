import type { ReasoningEffort } from "../../core/agent-effort.ts";
import type { ChatChange, ChatStep } from "../../core/chat-steps.ts";
import type { ModelOffer } from "../../server/enhance/packs.ts";
import type { SpendLine, UsageSummary } from "../../server/usage.ts";
import type { ChatAccess, ChatFlow, ExploreSource } from "./auto-flow.ts";
import type { ExportVideo } from "../../core/export-video.ts";
import type { AccentPref } from "../ui/accent.ts";
import type { Project } from "../../core/model.ts";
import type { ProjectStore } from "../../server/store.ts";
import { t, type LangPref } from "../../core/i18n/index.ts";
import type { OpInput } from "../../core/ops.ts";
import type { ProofMark } from "../../core/proofread.ts";
import type { CutTier } from "../../core/cut-points.ts";
import type { Msg } from "../../core/tasks.ts";

export class ApiError extends Error {}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, {
    method,
    headers: { "x-aicut-client": "1", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok || data.error) throw new ApiError(data.error ?? t("common.requestFailed", { status: r.status }));
  return data as T;
}

/** Run an editor tool directly as the user (same tools the AI uses). */
async function tool<T>(name: string, input: Record<string, unknown>): Promise<T> {
  const r = await fetch(`/api/tools/${name}`, {
    method: "POST",
    headers: { "x-aicut-client": "1", "x-aicut-author": "user", "x-aicut-surface": "app", "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const data = (await r.json().catch(() => ({}))) as { ok?: boolean; result?: T; error?: string };
  if (!data.ok) throw new ApiError(data.error ?? t("common.requestFailed", { status: r.status }));
  return data.result as T;
}

/** one project on the home page (src/server/store.ts list()); `readOnly` says why it can only be looked at */
export type ProjectSummary = Awaited<ReturnType<ProjectStore["list"]>>[number] & { sizeBytes: number };
/** an opened project; `readOnly` as on the home page */
export type ProjectView = Project & Pick<ProjectSummary, "readOnly">;
export interface Job { id: string; projectId: string; kind: string; label: string; labelMsg?: Msg; status: "running" | "done" | "error"; progress: number; message?: string; messageMsg?: Msg; result?: unknown; quiet?: boolean; /** a tool call of the AI is waiting on it */ awaited?: boolean }
export interface TxInfo { id: string; author: string; label: string; at: string; turnId?: string; diff: { added: string[]; removed: string[]; changed: string[]; summary: string }; undone?: boolean }
export type ToolCall = ChatStep;
/** The change card of an AI turn (src/server/change-review.ts): each place it changed, with before / after clips. */
export type ChangeVersion = "original" | "edited";
export interface ReviewClip { status: "rendering" | "ready" | "error"; url?: string; poster?: string; error?: string }
export interface ReviewItem { id: string; kind: string; summary: string; original: boolean; alone: boolean; at: number; using: ChangeVersion; clips?: Partial<Record<ChangeVersion, ReviewClip>> }
export interface ChatReview { turnId: string; items: ReviewItem[]; keep: number; expired?: boolean }
export interface ChatMessage { id: string; role: "user" | "assistant" | "error"; text: string; at: string; agent?: "codex" | "claude"; turnId?: string; tools?: ToolCall[]; changes?: ChatChange[]; review?: ChatReview; choices?: ChatChoices; plan?: ChatPlan; sample?: ChatSample; download?: ModelOffer; generation?: { planId: string }; attachments?: ChatAttachment[]; handoff?: ChatHandoff; flow?: ChatFlow; source?: ExploreSource; access?: ChatAccess; doneAt?: string; pending?: boolean; /** the model the turn runs, as the AI said when it started */ model?: string }
/** the conversation moved to (out) or came from (in) another project */
export type { SpendLine, UsageSummary };
export interface ChatHandoff { direction: "out" | "in"; projectId: string; name: string; reason?: string }
export interface ChatPlan { title: string; summary?: string; items: Array<{ label: string; value: string }>; next: "sample" | "full" }
export interface ChatSample { status: "rendering" | "ready" | "error"; jobId?: string; start: number; seconds: number; note?: string; url?: string; poster?: string; width?: number; height?: number; sampleProjectId?: string; error?: string }
export interface ProjectMeta { scene?: string; canvas?: "footage" | "manual"; emphasis: "auto" | "off"; aiEmphasis?: boolean }
export interface SceneInfo { scene: { id: string; name: string } | null; canvas: { width: number; height: number; mode: "footage" | "manual" }; emphasis: "auto" | "off"; recommended: Array<{ id: string; reason: string; name?: string }> }
export interface QueuedMessage { id: string; text: string; at: string; interrupt?: boolean; attachments?: ChatAttachment[]; flow?: ChatFlow; source?: ExploreSource; access?: ChatAccess }
/** A file sent to the AI with a message (large media stays where it is: linked) */
export interface ChatAttachment { id: string; name: string; kind: "image" | "video" | "audio" | "doc" | "file"; size: number; path: string; linked?: boolean }
export interface ChatChoices { question: string; options: Array<{ label: string; hint?: string }>; multi?: boolean }
export interface CaptionAdvice { picks: Array<{ id: string; reason: string }>; position: number; positionReason: string; burnedInSubtitles: boolean; keywords: boolean }
export interface Runtime { id: "codex" | "claude"; name: string; path?: string; version?: string; installed: boolean; loggedIn: boolean; detail?: string }
/** Voiceover voices: the user's own cloned voice (via the local voice toolkit) and the macOS voices */
export interface VoiceOption { id: string; name: string; kind: "clone" | "system"; lang: string; providers?: Array<{ id: string; label: string; model?: string; perMinute?: number }>; consent?: string; speed?: number }
export interface VoiceSetup { voices: VoiceOption[]; defaultId: string; provider?: string; toolkit: { found: boolean; key: boolean; dir?: string; detail?: string } }
export type { ModelList, ModelOption } from "../../core/agent-models.ts";
import type { ModelList } from "../../core/agent-models.ts";
export interface Settings { agent: "codex" | "claude"; codexPath?: string; claudePath?: string; codexModel?: string; claudeModel?: string; musicFolders: string[]; theme: "dark" | "light" | "system"; /** interface language (docs/i18n.md) */ language?: LangPref; webAccess: boolean; followExternalAgent?: boolean; /** how hard the in-app AI thinks; unset = high */ reasoningEffort?: ReasoningEffort; voiceDefault?: string; voiceProvider?: string; /** default voice of each foreign language, market code (en-US…) → voice id */ voiceDefaults?: Record<string, string>; /** where finished videos are saved; "" = the Downloads folder */ exportDir?: string; /** what the AI's own shell may do, for the whole app */ aiAccess: "open" | "limited"; /** each workbench's own options by id */ workbenches: Record<string, Record<string, unknown>>; /** default export settings (剪映-style) */ exportVideo: ExportVideo; /** 主题色（设置 › 外观；src/web/ui/accent.ts） */ accent?: AccentPref }
export interface LibraryItem { id: string; name: string; path: string; category: "sfx" | "music"; tags: string[]; license?: string }
/** A hard seam where speech runs into the cut on one side or both (Services.speechSeams); `at` is timeline µs. */
export interface SpeechSeam { at: number; trackId: string; left: { clipId: string; tier: CutTier }; right: { clipId: string; tier: CutTier } }
/** `held`: why it needs a person — "joined" its ends run into speech, "sound" the pause has sound in it (src/core/cut-points.ts) */
export interface CleanSuggestion { id: string; assetId: string; kind: "filler" | "pause" | "retake"; start: number; end: number; text: string; reason: string; action: "delete" | "check"; held?: "joined" | "sound" }
/** What this Mac can do locally (Settings › 本机能力) and the optional model packs */
export interface Capabilities {
  os: string | null;
  helper: boolean;
  local: Array<{ id: string; name: string; detail: string; status: "ready" | "download" | "unsupported"; need?: string; pack?: string }>;
  packs: Array<{ id: string; name: string; purpose: string; license: string; size: number; installed: boolean; bundled: boolean; download: { status: "downloading" | "verifying" | "error"; received: number; total: number; message?: string } | null }>;
}
/** 平台 connection (the key itself never reaches the page) */
export interface PlatformModelInfo { key: string; name: string; intro?: string; modes?: string[]; creditsPerSecond?: Record<string, number>; creditsPerImage?: number }
export interface PlatformStatus {
  url: string; configured: boolean; fromEnv: boolean; error?: string;
  limits: { maxPerCall: number; maxPerDay: number; spentToday: number };
  account?: { name: string; available: number; balance: number; low: boolean; perYuan: number; node?: string };
  video?: { enabled: boolean; default: string | null; models: PlatformModelInfo[] } | null;
  image?: { enabled: boolean; default: string | null; models: PlatformModelInfo[] } | null;
}
export interface DraftInfo { name: string; folder: string; modified: number; duration: number; format: "plain" | "encrypted" | "missing"; fromAicut: boolean; readable: boolean; /** why it cannot be imported (the server says it per build) */ unreadable?: string; sizeBytes: number; projectId?: string }

export const api = {
  projects: () => req<ProjectSummary[]>("GET", "/api/projects"),
  createProject: (name: string, aspect: string, media?: string[]) => req<Project>("POST", "/api/projects", { name, aspect, media }),
  project: (id: string) => req<ProjectView>("GET", `/api/projects/${id}`),
  usage: (id: string) => req<UsageSummary>("GET", `/api/projects/${id}/usage`),
  deleteProject: (id: string) => req<{ ok: boolean; freedBytes: number }>("DELETE", `/api/projects/${id}`),
  revealProject: (id: string, target: "project" | "exports") => req("POST", `/api/projects/${id}/reveal`, { target }),
  exportsList: (id: string) => req<Array<{ name: string; path: string; sizeBytes: number; modified: number }>>("GET", `/api/projects/${id}/exports`),
  deleteExport: (id: string, name: string) => req("POST", `/api/projects/${id}/exports/delete`, { name }),
  ops: (id: string, ops: OpInput[], label: string, baseVersion?: number) => req<{ version: number; tx: TxInfo }>("POST", `/api/projects/${id}/ops`, { ops, label, baseVersion }),
  undo: (id: string, turnId?: string) => req<{ version: number }>("POST", `/api/projects/${id}/undo`, turnId ? { turnId } : {}),
  redo: (id: string) => req<{ version: number }>("POST", `/api/projects/${id}/redo`),
  history: (id: string) => req<{ undo: TxInfo[]; redo: TxInfo[] }>("GET", `/api/projects/${id}/history`),
  importMedia: (id: string, paths: string[], place: boolean, role?: string) => req<{ assets: string[]; jobId?: string }>("POST", `/api/projects/${id}/import`, { paths, place, role }),
  transcribe: (id: string, assetIds: string[]) => req<Job>("POST", `/api/projects/${id}/transcribe`, { assetIds }),
  cleanPlan: (id: string, pauseOver: number, keepPause: number) => req<CleanSuggestion[]>("GET", `/api/projects/${id}/clean-plan?pauseOver=${pauseOver}&keepPause=${keepPause}`),
  seams: (id: string) => req<SpeechSeam[]>("GET", `/api/projects/${id}/seams`),
  cuts: (id: string, cuts: Array<{ assetId: string; start: number; end: number }>, label: string) => req("POST", `/api/projects/${id}/cuts`, { cuts, label }),
  restore: (id: string, assetId: string, start: number, end: number) => req("POST", `/api/projects/${id}/restore`, { assetId, start, end }),
  addAudio: (id: string, path: string, role: "music" | "sfx" | "voice", start?: number) => req("POST", `/api/projects/${id}/audio`, { path, role, start }),
  ui: (id: string, state: { playhead: number; selection: string[]; transcriptSelection?: { assetId: string; start: number; end: number; text: string } }) => req("PUT", `/api/projects/${id}/ui`, state),
  jobs: (id: string) => req<Job[]>("GET", `/api/projects/${id}/jobs`),
  library: () => req<LibraryItem[]>("GET", "/api/library"),
  settings: () => req<Settings>("GET", "/api/settings"),
  saveSettings: (s: Partial<Settings>) => req<Settings>("PUT", "/api/settings", s),
  /** retry: the user asked to check again, which also forgets a login the last turn found dead */
  runtimes: (retry = false) => req<Runtime[]>("GET", retry ? "/api/runtimes?retry=1" : "/api/runtimes"),
  pick: (kind: "files" | "folder", prompt?: string) => req<{ paths: string[] }>("POST", "/api/pick", { kind, prompt }),
  chat: (id: string) => req<{ messages: ChatMessage[]; running: boolean; queue?: QueuedMessage[] }>("GET", `/api/projects/${id}/chat`),
  voices: () => req<Array<{ id: string; name: string; lang: string; kind: "clone" | "system" }>>("GET", "/api/voices"),
  voiceover: (projectId: string, text: string, start: number, voice?: string, rate?: number) => tool<{ seconds: number; voice: string; costYuan?: number; costCredits?: number }>("create_voiceover", { projectId, text, start, voice, rate }),
  voiceSetup: () => req<VoiceSetup>("GET", "/api/voiceover"),
  /** one place an AI turn changed: switched back to the original or to the edited version (change card) */
  switchChange: (projectId: string, turnId: string, change: string, version: ChangeVersion, force = false) => tool<{ done: boolean; changedLater?: boolean; message?: string }>("use_change_version", { projectId, turnId, change, version, force }),
  showChangeClip: (projectId: string, turnId: string, change: string) => tool<{ queued: ChangeVersion[] }>("show_change_clip", { projectId, turnId, change }),
  /** AI proofreading of recognized recordings, in the background (recognition runs it once by itself) */
  proofread: (projectId: string, assetIds?: string[]) => tool<{ jobId: string }>("proofread_transcript", { projectId, ...(assetIds ? { assetIds } : {}) }),
  /** words the AI proofreading changed, per asset (recording time, what was heard, what it says now) */
  proofMarks: (projectId: string) => tool<{ assets: Record<string, ProofMark[]> }>("proofread_marks", { projectId }),
  /** read new text for a voiceover clip, in its place (`voice`: default when left out) */
  /** respelled voiceover scripts back to their written names (in the background) */
  restoreWritten: (projectId: string, assetIds: string[]) => tool<{ jobId?: string; nothing?: string }>("restore_written_names", { projectId, assetIds }),
  revoice: (projectId: string, clipId: string, text: string, label?: string, voice?: string) => tool<{ seconds: number; voice: string; costYuan?: number; costCredits?: number; overlapSeconds?: number; track?: string }>("create_voiceover", { projectId, text, replaceClipId: clipId, label, voice }),
  voicePreview: (text: string, voice?: string, provider?: string) => req<{ url: string; seconds: number; voice: string; provider?: string; costYuan?: number }>("POST", "/api/voiceover/preview", { text, voice, provider }),
  /** while the AI is busy the message is queued; mode "now" interrupts the running turn and goes first */
  /** `turn`: 逐步确认 / 一镜到底 (and its plan source) and the AI's permission level for this message */
  send: (id: string, text: string, agent?: string, model?: string, mode?: "auto" | "queue" | "now", attachments: string[] = [], turn: { flow?: ChatFlow; source?: ExploreSource; access?: ChatAccess } = {}) => req<ChatMessage | { queued: QueuedMessage }>("POST", `/api/projects/${id}/chat`, { text, agent, model, mode, attachments, ...turn }),
  /** upload a file for the AI (the body streams; pasted images and browser picks) */
  chatUpload: async (id: string, file: File): Promise<ChatAttachment> => {
    const r = await fetch(`/api/projects/${id}/chat/files`, { method: "POST", headers: { "x-aicut-client": "1", "x-file-name": encodeURIComponent(file.name), "content-type": file.type || "application/octet-stream" }, body: file });
    const data = (await r.json().catch(() => ({}))) as ChatAttachment & { error?: string };
    if (!r.ok || data.error) throw new ApiError(data.error ?? t("editor.shell.uploadFailed", { status: r.status }));
    return data;
  },
  /** attach a file already on this Mac by its path */
  chatLink: (id: string, path: string) => req<ChatAttachment>("POST", `/api/projects/${id}/chat/files/link`, { path }),
  chatFileUrl: (id: string, fid: string) => `/api/projects/${id}/chat/files/${fid}`,
  queueNow: (id: string, qid: string) => req("POST", `/api/projects/${id}/chat/queue/${qid}/now`),
  queueEdit: (id: string, qid: string, text: string) => req("PATCH", `/api/projects/${id}/chat/queue/${qid}`, { text }),
  queueRemove: (id: string, qid: string) => req("DELETE", `/api/projects/${id}/chat/queue/${qid}`),
  models: () => req<ModelList>("GET", "/api/models"),
  chatArchived: (id: string) => req<Array<{ id: string; title: string; at: string; count: number; current?: boolean }>>("GET", `/api/projects/${id}/chat/archived`),
  chatRestore: (id: string, chatId: string) => req<{ messages: ChatMessage[] }>("POST", `/api/projects/${id}/chat/restore`, { chatId }),
  stop: (id: string) => req("POST", `/api/projects/${id}/chat/stop`),
  clearChat: (id: string) => req("DELETE", `/api/projects/${id}/chat`),
  /** `video`: 分辨率 / 帧率 / 编码 / 清晰度 / 格式 (src/core/export-video.ts); omitted = the defaults in the settings */
  render: (id: string, quality: "preview" | "final", video?: ExportVideo) => req<Job>("POST", `/api/projects/${id}/render`, { quality, video }),
  /** starts the export as a job (its result: folder, name, registered, updated, notes) */
  jianyingExport: (id: string, name?: string, mode: "auto" | "new" = "auto") => req<Job>("POST", `/api/projects/${id}/jianying`, { name, mode }),
  jianyingDelete: (folder: string) => req("POST", "/api/jianying/delete", { folder }),
  jianyingStatus: () => req<{ installed: boolean; version?: string; draftsRoot: string; draftsFound: boolean; codec: boolean; running: boolean; pending: number }>("GET", "/api/jianying/status"),
  jianyingDrafts: () => req<{ root: string; available: boolean; drafts: DraftInfo[] }>("GET", "/api/jianying/drafts"),
  jianyingImport: (folder: string) => req<{ projectId: string; warnings: string[] }>("POST", "/api/jianying/import", { folder }),
  translateCaptions: (id: string, lang: string) => req<Job>("POST", `/api/projects/${id}/captions/translate`, { lang }),
  pickKeywords: (id: string) => req<Job>("POST", `/api/projects/${id}/captions/keywords`),
  recommendCaptions: (id: string) => req<Job>("POST", `/api/projects/${id}/captions/recommend`),
  scene: (projectId: string) => tool<SceneInfo>("get_scene", { projectId }),
  setScene: (projectId: string, scene: string, apply = false) => tool<{ scene: string | null; name?: string }>("set_scene", { projectId, scene, apply }),
  setCanvas: (projectId: string, aspect: "9:16" | "16:9" | "1:1" | "4:5" | "4:3" | "footage") => tool<{ width: number; height: number }>("set_canvas", { projectId, aspect }),
  setEmphasis: (projectId: string, mode: "auto" | "off", ai = false) => tool<{ lines: number }>("set_caption_emphasis", { projectId, mode, ai }),
  locateFiles: (files: Array<{ name: string; size: number; modified?: number }>) => tool<{ paths: Array<string | null> }>("locate_files", { files }),
  reveal: (path: string) => req("POST", "/api/reveal", { path }),
  /** the folder finished videos are saved to (the setting, else Downloads); `missing` = a chosen folder that is gone */
  exportFolder: () => req<{ path: string; isDefault: boolean; missing?: string }>("GET", "/api/export-folder"),
  capabilities: () => req<Capabilities>("GET", "/api/capabilities"),
  platform: () => req<PlatformStatus>("GET", "/api/platform"),
  savePlatform: (patch: { url?: string; key?: string | null; maxPerCall?: number; maxPerDay?: number }) => req("PUT", "/api/platform", patch),
  packDownload: (id: string) => req("POST", `/api/packs/${id}/download`),
  packCancel: (id: string) => req("POST", `/api/packs/${id}/cancel`),
  packRemove: (id: string) => req("DELETE", `/api/packs/${id}`),
  /** voice / background / smooth on a clip's footage; runs as a job (progress arrives with the jobs) */
  enhance: (projectId: string, clipId: string, effect: string, params?: Record<string, unknown>, off = false) => tool<unknown>("enhance", { projectId, clipId, effect, params, off }),
  openJianying: () => req("POST", "/api/open-jianying"),
};

export const mediaUrl = (pid: string, aid: string, kind?: "strip.jpg" | "poster.jpg" | "peaks.json") => `/media/${pid}/${aid}${kind ? `/${kind}` : ""}`;
