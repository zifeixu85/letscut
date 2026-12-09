import type { ModelInfo } from "../../core/generate/models.ts";
import type { GenFrame, GenItem, GenKind, GenParams, GenPlan, GenReplace, GenStage, GenUse, ItemEdit, MusicParams, PlanStatus, TakeStatus } from "../../core/generate/plan.ts";
import type { Records } from "../../core/generate/recommend.ts";
import { t } from "../../core/i18n/index.ts";
import type { Msg } from "../../core/tasks.ts";

/** The confirmation card's endpoints (src/server/generate/routes.ts). Approving exists only here, never as an AI tool. */

export interface PlanItemView extends GenItem {
  modelName?: string;
  overseas?: boolean;
  /** every version of its group (rerolls included) made or being made */
  versions: Array<{ takeId: string; n: number; status: TakeStatus; assetId?: string; itemId: string }>;
  placed: Array<{ takeId: string; clipId: string; start: number }>;
}
export interface PlanView extends Omit<GenPlan, "items"> { status: PlanStatus; waiting: number; spent: number; items: PlanItemView[]; canvas?: { width: number; height: number } }
/** windowOnly: approving needs the app window (src/web/generate/window.ts) */
export interface Limits { perCard: number; perDay: number; spentToday: number; windowOnly?: boolean }
export interface Allowance { credits: number; spent: number; left: number; until: string }
export interface PlanState { plan: PlanView; limits: Limits; allowance: Allowance | null }
/** Paid AI voiceovers, one per conversation turn (src/server/generate/voiceovers.ts) */
export interface VoiceoverGroup { id: string; at: string; count: number; yuan: number; assetIds: string[]; label: string; /** voiced through the platform: credits (older servers: absent) */ credits?: number; /** voice names, "" for older records */ voices?: string[] }
export interface ModelsView {
  canChoose: boolean;
  video: { enabled: boolean; default: string | null; models: ModelInfo[] };
  image: { enabled: boolean; default: string | null; models: ModelInfo[] };
  music: { enabled: boolean; default: string | null; models: ModelInfo[] };
  overseas: string[];
}
/** A line's price before it is read: credits in the card's unit (我的声音 at 1 元 = 10 积分, its 元 in yuan). */
export interface VoiceQuoteView { paid: boolean; cached: boolean; voiceName: string; credits: number; yuan?: number; seconds?: number; windowOnly?: boolean }

/** What else changes an item's price besides its model and options: its stills, references and words. */
export interface PriceContext { first?: boolean; last?: boolean; references?: number; promptChars?: number; music?: MusicParams }

export interface Priced { id: string; model?: string; params?: GenParams; music?: MusicParams; notes?: string[]; credits?: number; error?: string }

/** What a generated asset is: version `n` of a group with `of` versions (src/server/generate/groups.ts). */
export interface VersionTag { group: string; takeId: string; n: number; of: number; label: string; kind: GenKind }
export interface GroupVersion {
  takeId: string; itemId: string; planId: string; n: number; status: TakeStatus; credits: number;
  assetId?: string; billed?: number; at: string; doneAt?: string; jobId?: string; error?: string; errorMsg?: Msg; code?: string; from?: string;
}
export interface GroupRecipe {
  itemId: string; model: string; params: GenParams; prompt: string; by: string; at: string;
  stage?: GenStage; use?: GenUse; text?: boolean; music?: MusicParams; first?: GenFrame; last?: GenFrame; references?: GenFrame[]; replace?: GenReplace;
}
/** 「AI 接着生成」: the seconds past the end of a clip's file (src/server/generate/extend.ts) */
export interface ExtendAsk { clipId: string; seconds: number; side?: "start" | "end" }
export interface ExtendQuote { model: string; modelName?: string; seconds: number; notes: string[]; credits: number | null }
export interface GroupView { group: string; label: string; kind: GenKind; versions: GroupVersion[]; recipes: Record<string, GroupRecipe>; spent: number; placed: Array<{ takeId: string; clipId: string; start: number }>; current?: string }
export interface Quote { model?: string; params?: GenParams; notes?: string[]; credits?: number | null; error?: string }
export interface GroupState { group: GroupView | null; from?: string; quotes?: { again: Quote; final: Quote | null }; limits?: Limits }
export interface RerollChange { from?: string; mode: "again" | "model" | "prompt" | "final"; model?: string; params?: GenParams; prompt?: string; takes: number; clipId?: string; frame?: boolean }

/** A one-click reroll the server refused: the price moved (credits is the new one) or a limit. */
export class RerollRefused extends Error {
  constructor(message: string, readonly code: string, readonly credits: number | null) { super(message); }
}

/** A refused approval: the card shows the new prices (code price_changed) or what limit it ran into. */
export class GenerationRefused extends Error {
  constructor(message: string, readonly code: string, readonly state: PlanState | null) { super(message); }
}

async function req<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, { method, headers: { "x-aicut-client": "1", ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  // a server without the generation routes answers with the editor page itself
  if (!(r.headers.get("content-type") ?? "").includes("json")) throw new Error(t("common.noFeature"));
  const data = (await r.json().catch(() => ({}))) as T & { error?: string; code?: string; plan?: PlanView };
  if (r.status === 409) throw new GenerationRefused(data.error ?? t("generate.api.notApproved"), data.code ?? "conflict", data.plan ? (data as unknown as PlanState) : null);
  if (!r.ok || data.error) throw new Error(data.error ?? t("common.requestFailed", { status: r.status }));
  return data;
}

let models: Promise<ModelsView> | null = null;
let records: { at: number; value: Promise<Records> } | null = null;

export const genApi = {
  /** the platform's price of each listed model for one item as it stands (free; kept 5 minutes on the server) */
  estimate: (body: { kind: GenKind; rows: Array<{ model: string; params: GenParams }> } & PriceContext) => req<{ prices: Record<string, number | null> }>("POST", "/api/generation/estimate", body),
  /** the models the card offers (asked once per page; a failure is asked again next time) */
  models: (): Promise<ModelsView> => (models ??= req<ModelsView>("GET", "/api/generation/models").catch((e: unknown) => { models = null; throw e; })),
  /** 「你的记录」 per model (asked again after half a minute: versions get used while the card is open) */
  records: (): Promise<Records> => {
    if (!records || Date.now() - records.at > 30_000) {
      const value = req<{ records: Records }>("GET", "/api/generation/records").then((r) => r.records);
      records = { at: Date.now(), value };
      value.catch(() => { records = null; });
    }
    return records.value;
  },
  plans: (projectId: string) => req<{ plans: PlanView[]; voiceovers?: VoiceoverGroup[]; limits: Limits; allowance: Allowance | null }>("GET", `/api/generation/${projectId}/plans`),
  plan: (projectId: string, planId: string) => req<PlanState>("GET", `/api/generation/${projectId}/plans/${planId}`),
  price: (projectId: string, planId: string, items: ItemEdit[]) => req<{ items: Priced[] }>("POST", `/api/generation/${projectId}/plans/${planId}/price`, { items }),
  /** what reading a line would cost now (配音确认卡); nothing is read */
  voiceQuote: (projectId: string, line: { text: string; voice?: string; start?: number; rate?: number; lang?: string; replaceClipId?: string }) => req<VoiceQuoteView>("POST", `/api/generation/${projectId}/voice-quote`, line),
  /** `skip`: the card's other waiting items the user left out, declined in the same step */
  approve: (projectId: string, planId: string, items: ItemEdit[], expectTotal: number, allowance?: number, skip?: string[]) =>
    req<PlanState>("POST", `/api/generation/${projectId}/plans/${planId}/approve`, { items, expectTotal, ...(allowance ? { allowance } : {}), ...(skip?.length ? { skip } : {}) }),
  decline: (projectId: string, planId: string, items?: string[]) => req<PlanState>("POST", `/api/generation/${projectId}/plans/${planId}/decline`, items ? { items } : {}),
  retry: (projectId: string, takeId: string) => req<PlanState>("POST", `/api/generation/${projectId}/takes/${takeId}/retry`, {}),
  use: (projectId: string, takeId: string, clipId?: string) => req<{ changed: number; label: string; plan: PlanView }>("POST", `/api/generation/${projectId}/takes/${takeId}/use`, clipId ? { clipId } : {}),
  /** 「撤销」 beside a version on the timeline: the clip as it was before it, or the version before */
  back: (projectId: string, takeId: string) => req<{ changed: number; plan: PlanView }>("POST", `/api/generation/${projectId}/takes/${takeId}/back`, {}),
  stopAllowance: (projectId: string) => req<{ limits: Limits; allowance: Allowance | null }>("POST", `/api/generation/${projectId}/allowance/stop`, {}),
  /** 「自动确认」 from the dock's menu: the window's click only, like a confirmation */
  allow: (projectId: string, credits: number) => req<{ limits: Limits; allowance: Allowance | null }>("POST", `/api/generation/${projectId}/allowance`, { credits }),
  frameUrl: (projectId: string, file: string) => `/api/generation/${projectId}/frames/${file}`,
  /** every generated asset of the project → its version tag */
  versions: (projectId: string) => req<{ versions: Record<string, VersionTag> }>("GET", `/api/generation/${projectId}/versions`).then((r) => r.versions),
  /** the group a generated asset belongs to, with the prices of its one-click rerolls */
  group: (projectId: string, assetId: string, clipId?: string) => req<GroupState>("GET", `/api/generation/${projectId}/assets/${assetId}/group${clipId ? `?clipId=${encodeURIComponent(clipId)}` : ""}`),
  rerollPrice: (projectId: string, group: string, change: RerollChange) => req<Quote>("POST", `/api/generation/${projectId}/groups/${group}/price`, change),
  /** the click on a priced reroll button: made and approved at that price */
  reroll: async (projectId: string, group: string, change: RerollChange, expectTotal: number): Promise<{ group: GroupView; limits: Limits }> => {
    const r = await fetch(`/api/generation/${projectId}/groups/${group}/reroll`, { method: "POST", headers: { "x-aicut-client": "1", "content-type": "application/json" }, body: JSON.stringify({ ...change, expectTotal }) });
    const data = (await r.json().catch(() => ({}))) as { group?: GroupView; limits?: Limits; error?: string; code?: string; credits?: number | null };
    if (r.status === 409) throw new RerollRefused(data.error ?? t("generate.api.rerollFailed"), data.code ?? "conflict", data.credits ?? null);
    if (!r.ok || data.error || !data.group || !data.limits) throw new Error(data.error ?? t("generate.api.rerollFailedStatus", { status: r.status }));
    return { group: data.group, limits: data.limits };
  },
  /** what continuing a clip past the end of its file would cost (free; nothing is saved) */
  extendPrice: (projectId: string, ask: ExtendAsk) => req<ExtendQuote>("POST", `/api/generation/${projectId}/extend/price`, ask),
  /** its card, waiting in the dock for the user's confirmation */
  extend: (projectId: string, ask: ExtendAsk) => req<{ plan: PlanView }>("POST", `/api/generation/${projectId}/extend`, ask),
  /** fit a music clip to the edit again (the AI 音乐 session's free fit_music tool, as the user) */
  refitMusic: async (projectId: string, clipId: string): Promise<void> => {
    const r = await fetch("/api/tools/fit_music", { method: "POST", headers: { "x-aicut-client": "1", "x-aicut-author": "user", "x-aicut-surface": "app", "content-type": "application/json" }, body: JSON.stringify({ projectId, clipId }) });
    const data = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!data.ok) throw new Error(data.error ?? t("generate.api.refitFailed", { status: r.status }));
  },
};
