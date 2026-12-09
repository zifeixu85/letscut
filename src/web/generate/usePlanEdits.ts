import { useState } from "react";
import { checkSpend, type GenKind, type GenParams, type GenStage } from "../../core/generate/plan.ts";
import { recommend, type Need } from "../../core/generate/recommend.ts";
import { t } from "../../core/i18n/index.ts";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { genApi, GenerationRefused, type Limits, type PlanItemView, type PlanState, type PlanView } from "./api.ts";
import { toChat } from "./chat.ts";
import { cardNow, costOf, draftKey, draftOf, dropDraft, itemNow, payloadOf, putDraft, type Draft, type Edit, type ItemNow } from "./drafts.ts";
import { useModels, useRecords } from "./hooks.ts";
import { putPlan } from "./store.ts";
import { allVoice, moneyOf } from "./voice-money.ts";

export type { Edit, ItemNow };

/**
 * A card waiting for the user, as the user edits it before deciding (the edits themselves: drafts.ts). Every change
 * that can move the price asks the platform again; approving sends each item at the price shown (the server refuses
 * when the platform's differs). Only the user's click calls approve — no AI tool can.
 */

/** What the recommender needs to know about an item as it stands. */
export const needOf = (item: PlanItemView & { kind: GenKind }, params: GenParams, stage: GenStage): Need => ({
  kind: item.kind, stage, params, stills: Boolean(item.first || item.last || item.references?.length), frames: Boolean(item.first || item.last),
  ...(item.text ? { text: true } : {}), ...(item.use ? { use: item.use } : {}),
});

/** After a decision: the AI is told when its turn has already ended (only the built-in chat; Codex polls). */
export const tellChat = (text: string): void => { if (!useEditor.getState().chatRunning) toChat("send", text); };

export function usePlanEdits(projectId: string, plan: PlanView, limits: Limits) {
  const key = draftKey(projectId, plan.id);
  const [draft, show] = useState<Draft>(() => draftOf(key));
  // the kept draft is the truth (a price can come back after the dock closed); the state only redraws
  const change = (f: (d: Draft) => Draft) => { const next = f(draftOf(key)); putDraft(key, next); show(next); };
  const [busy, setBusy] = useState<"approve" | "try" | "decline" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const models = useModels();
  const records = useRecords(true);
  const canvas = plan.canvas ?? { width: 1920, height: 1080 };
  const { pending, chosen, skipped, total, unpriced } = cardNow(plan, draft);
  const now = (item: PlanItemView): ItemNow => itemNow(item, draft);
  const cost = (item: PlanItemView) => costOf(now(item));
  const limit = checkSpend(total, limits);
  const firstCost = chosen[0] ? now(chosen[0]).credits : null;
  const tryOne = firstCost !== null && (chosen.length > 1 || now(chosen[0]!).takes > 1) ? checkSpend(firstCost, limits) : null;
  const videos = chosen.filter((i): i is PlanItemView & { kind: "video" } => i.kind === "video");
  const tiers = new Set(videos.map((i) => now(i).stage));
  const cardTier = tiers.size === 1 ? [...tiers][0]! : null;
  const canSwitch = videos.length > 0 && (models?.video.models.length ?? 0) > 1;

  const edit = async (item: PlanItemView, patch: Edit) => {
    const was = draftOf(key).edits[item.id];
    const next = { ...was, ...patch, ...(patch.params ? { params: { ...was?.params, ...patch.params } } : {}), ...(patch.music ? { music: { ...was?.music, ...patch.music } } : {}) };
    change((d) => ({ ...d, edits: { ...d.edits, [item.id]: next } }));
    if (!patch.model && !patch.params && !patch.music && !(patch.prompt && (item.kind === "image" || item.kind === "voice"))) return;
    change((d) => ({ ...d, priced: { ...d.priced, [item.id]: "loading" } }));
    try {
      const r = await genApi.price(projectId, plan.id, [{ id: item.id, ...(next.model ? { model: next.model } : {}), ...(next.params ? { params: next.params } : {}), ...(next.music ? { music: next.music } : {}), ...(next.prompt ? { prompt: next.prompt } : {}), ...(next.stage ? { stage: next.stage } : {}) }]);
      change((d) => ({ ...d, priced: { ...d.priced, [item.id]: r.items[0] ?? { id: item.id, error: t("generate.price.none") } } }));
    } catch (e) {
      change((d) => ({ ...d, priced: { ...d.priced, [item.id]: { id: item.id, error: errText(e) } } }));
    }
  };

  /** 草稿档 / 定稿档 for the whole card: each video item gets that tier's recommendation, priced again */
  const switchTier = (stage: GenStage) => {
    if (!models) return;
    for (const item of videos) {
      const pick = recommend(needOf(item, now(item).params, stage), models.video.models, { canvas, purpose: models.video.default, ...(records ? { records } : {}) }).pick;
      if (pick) void edit(item, { model: pick.model, params: pick.params, stage });
    }
  };

  /**
   * The card as an action left it. What was sent is now the server's (approved, or saved with its new price when refused)
   * and what no longer waits is gone; every other change stays — a left-out item stays left out.
   */
  const done = (r: PlanState, sent: readonly string[]) => {
    putPlan(projectId, r.plan, r.limits, r.allowance);
    const waiting = new Set(r.plan.items.filter((i) => i.status === "pending").map((i) => i.id));
    const keep = <T,>(all: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(all).filter(([id]) => waiting.has(id) && !sent.includes(id)));
    change((d) => ({ edits: keep(d.edits), priced: keep(d.priced) }));
    if (!waiting.size) dropDraft(key);
  };

  const decide = async (kind: "approve" | "try") => {
    const picked = kind === "try" ? chosen.slice(0, 1) : chosen;
    const items = payloadOf(picked, draft, kind === "try");
    const expect = kind === "try" ? firstCost ?? 0 : total;
    // left out of this approval: declined with it, in the same step
    const skip = kind === "approve" ? skipped : [];
    const sent = picked.map((i) => i.id);
    setBusy(kind);
    setErr(null);
    try {
      done(await genApi.approve(projectId, plan.id, items, expect, undefined, skip.map((i) => i.id)), sent);
      const money = moneyOf(picked, expect);
      const left = skip.map((i) => i.label);
      tellChat(allVoice(picked)
        ? kind === "try" ? t("generate.tell.tryLine", { label: picked[0]!.label, money }) : t("generate.tell.approvedLines", { n: items.length, money, skipped: left })
        : kind === "try" ? t("generate.tell.tryOne", { label: picked[0]!.label, money }) : t("generate.tell.approved", { n: items.length, money, skipped: left }));
    } catch (e) {
      if (e instanceof GenerationRefused && e.state) done(e.state, sent);
      setErr(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const decline = async () => {
    setBusy("decline");
    setErr(null);
    try {
      done(await genApi.decline(projectId, plan.id), pending.map((i) => i.id));
      tellChat(allVoice(pending) ? t("generate.tell.declinedLines") : t("generate.tell.declined"));
    } catch (e) { setErr(errText(e)); } finally { setBusy(null); }
  };

  return { models, records, canvas, pending, chosen, now, cost, total, unpriced, limit, firstCost, tryOne, cardTier, canSwitch, edit, switchTier, decide, decline, busy, err };
}

export type PlanEdits = ReturnType<typeof usePlanEdits>;
