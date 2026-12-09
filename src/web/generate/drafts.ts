import { round2, type GenParams, type GenStage, type ItemEdit, type MusicParams } from "../../core/generate/plan.ts";
import type { PlanItemView, PlanView, Priced } from "./api.ts";

/**
 * What the user changed on a card still waiting, before deciding: model, options, versions, prompt, which items to
 * leave out. Kept per card while the dock is closed or shows another task, so the card (usePlanEdits.ts) and 「全部确认」
 * on the list (confirm-all.ts) send the same items at the same price. Pure, so both are tested without a browser.
 */

export interface Edit { model?: string; params?: GenParams; music?: MusicParams; prompt?: string; takes?: number; skip?: boolean; stage?: GenStage }

/** An item as it stands on the card now. */
export interface ItemNow { model: string; params: GenParams; music?: MusicParams; prompt: string; takes: number; stage?: GenStage; credits: number | null; notes: string[]; error?: string; loading: boolean; skip: boolean }

export interface Draft { edits: Record<string, Edit>; priced: Record<string, Priced | "loading"> }

const drafts = new Map<string, Draft>();
export const draftKey = (projectId: string, planId: string): string => `${projectId}/${planId}`;
export const draftOf = (key: string): Draft => drafts.get(key) ?? { edits: {}, priced: {} };
export const putDraft = (key: string, draft: Draft): void => { drafts.set(key, draft); };
export const dropDraft = (key: string): void => { drafts.delete(key); };

/** The item with the user's changes, priced again where a change moves the price (a picture's and a line's words too). */
export function itemNow(item: PlanItemView, draft: Draft): ItemNow {
  const e = draft.edits[item.id] ?? {};
  const p = draft.priced[item.id];
  const got = p && p !== "loading" ? p : null;
  const repriced = Boolean(e.model || e.params || e.music || (e.prompt !== undefined && (item.kind === "image" || item.kind === "voice")));
  return {
    model: got?.model || e.model || item.model,
    params: got?.params || { ...item.params, ...e.params },
    music: got?.music || (item.music || e.music ? { ...item.music, ...e.music } : undefined),
    prompt: e.prompt ?? item.prompt,
    takes: e.takes ?? item.takes,
    stage: e.stage ?? item.stage ?? (item.kind === "video" ? "draft" : undefined),
    credits: repriced ? got?.credits ?? null : item.credits,
    notes: (got ? got.notes : item.notes) ?? [],
    error: repriced ? got?.error : item.estimateError,
    loading: p === "loading",
    skip: Boolean(e.skip),
  };
}

/** What an item costs as it stands (every version), null when it has no price. */
export const costOf = (x: ItemNow): number | null => (x.credits === null ? null : round2(x.credits * x.takes));

export interface CardNow {
  /** items still waiting */
  pending: PlanItemView[];
  /** the ones the user kept */
  chosen: PlanItemView[];
  /** the ones left out: declined in the same step as the approval */
  skipped: PlanItemView[];
  total: number;
  /** a kept item has no price (still being priced, or the platform gave none) */
  unpriced: boolean;
}

export function cardNow(plan: PlanView, draft: Draft): CardNow {
  const pending = plan.items.filter((i) => i.status === "pending");
  const chosen = pending.filter((i) => !draft.edits[i.id]?.skip);
  const costs = chosen.map((i) => costOf(itemNow(i, draft)));
  return {
    pending, chosen, skipped: pending.filter((i) => draft.edits[i.id]?.skip),
    total: round2(costs.reduce<number>((s, c) => s + (c ?? 0), 0)),
    unpriced: costs.some((c) => c === null),
  };
}

/** Each item at the price shown: the server refuses the approval when the platform's differs. */
export function payloadOf(items: readonly PlanItemView[], draft: Draft, takesOne = false): ItemEdit[] {
  return items.map((i) => {
    const e = draft.edits[i.id] ?? {};
    const x = itemNow(i, draft);
    return { id: i.id, ...(e.model ? { model: x.model } : {}), ...(e.params ? { params: x.params } : {}), ...(e.music ? { music: x.music } : {}), ...(e.prompt ? { prompt: e.prompt } : {}), ...(e.stage ? { stage: e.stage } : {}), takes: takesOne ? 1 : x.takes, ...(x.credits !== null ? { credits: x.credits } : {}) };
  });
}
