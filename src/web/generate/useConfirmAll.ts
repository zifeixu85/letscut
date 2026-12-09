import { useState } from "react";
import { t } from "../../core/i18n/index.ts";
import { cost } from "../keys/cost.ts";
import { genApi } from "./api.ts";
import { confirmAll, sumOf, type AllResult, type Sum, type WaitingCard } from "./confirm-all.ts";
import { draftKey, dropDraft } from "./drafts.ts";
import { putPlan, refreshPlans } from "./store.ts";
import { tellChat } from "./usePlanEdits.ts";
import { yuanText } from "./voice-money.ts";

/** 「12 积分 + ¥0.08」: cards in the app's unit and cards read by 我的声音 (in 元), never added together. */
export const sumText = (sum: Sum): string => [sum.credits || !sum.yuanUnits ? cost(sum.credits) : "", sum.yuanUnits ? yuanText(sum.yuanUnits) : ""].filter(Boolean).join(" + ");

/**
 * Confirming several waiting cards with one click (the list's 「全部确认」, a notice of new cards): each card goes as the
 * server left it, the AI is told once what was confirmed, and where the run stopped is kept to show.
 */
export function useConfirmAll(projectId: string) {
  const [busy, setBusy] = useState(false);
  const [stop, setStop] = useState<{ planId: string; text: string } | null>(null);
  const run = async (cards: readonly WaitingCard[]): Promise<AllResult> => {
    setBusy(true);
    setStop(null);
    const r = await confirmAll(cards, (planId, items, expect, skip) => genApi.approve(projectId, planId, items, expect, undefined, skip), (s) => {
      putPlan(projectId, s.plan, s.limits, s.allowance);
      dropDraft(draftKey(projectId, s.plan.id));
    });
    if (r.stopped) {
      const st = r.stopped.state;
      if (st) { putPlan(projectId, st.plan, st.limits, st.allowance); dropDraft(draftKey(projectId, st.plan.id)); }
      setStop({ planId: r.stopped.plan.id, text: t("generate.all.stopped", { title: r.stopped.plan.title, why: r.stopped.message }) });
    }
    const done = new Set(r.done.map((s) => s.plan.id));
    const sent = cards.filter((c) => done.has(c.plan.id));
    if (sent.length) tellChat(t("generate.tell.approvedAll", { titles: sent.map((c) => c.plan.title), money: sumText(sumOf(sent)) }));
    void refreshPlans(projectId, true);
    setBusy(false);
    return r;
  };
  return { busy, stop, run, clearStop: () => setStop(null) };
}
