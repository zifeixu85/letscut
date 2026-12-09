import { round2, type ItemEdit } from "../../core/generate/plan.ts";
import { t } from "../../core/i18n/index.ts";
import { errText } from "../lib/format.ts";
import { GenerationRefused, type Limits, type PlanState, type PlanView } from "./api.ts";
import { cardNow, draftKey, draftOf, payloadOf, type Draft } from "./drafts.ts";
import { inYuan } from "./voice-money.ts";

/**
 * 「全部确认」 on the dock's list: every card still waiting, each as the user left it (drafts.ts), confirmed in the
 * window one after another, each at the total it shows. The server checks each against the platform's price and the
 * limits, as for a single card; the first refusal (a price that moved, a limit, a click from outside the window) stops
 * the run there and says why, and the cards after it keep waiting. Cards the run cannot take — no price yet, over the
 * per-card limit, every item left out — are never sent.
 */

export interface WaitingCard {
  plan: PlanView;
  items: ItemEdit[];
  /** items the user left out: declined in the same step */
  skip: string[];
  total: number;
  /** read by 我的声音: its money is shown in 元 */
  yuan: boolean;
  /** why this card cannot go with the others (it is opened and decided on its own) */
  blocked?: string;
}

export function waitingCard(plan: PlanView, limits: Limits, draft: Draft): WaitingCard {
  const now = cardNow(plan, draft);
  const card: WaitingCard = { plan, items: payloadOf(now.chosen, draft), skip: now.skipped.map((i) => i.id), total: now.total, yuan: inYuan(now.chosen.length ? now.chosen : now.pending) };
  const blocked = !now.chosen.length ? t("generate.all.blockedNone")
    : now.unpriced ? t("generate.all.blockedUnpriced")
      : limits.perCard <= 0 ? t("generate.limit.off")
        : now.total > limits.perCard ? t("generate.all.blockedCard", { cap: limits.perCard }) : undefined;
  return blocked ? { ...card, blocked } : card;
}

/** Every card with items still waiting, in the order given (the list's). */
export function waitingCards(projectId: string, plans: readonly PlanView[], limits: Limits, draftFor: (planId: string) => Draft = (id) => draftOf(draftKey(projectId, id))): WaitingCard[] {
  return plans.filter((p) => p.items.some((i) => i.status === "pending")).map((p) => waitingCard(p, limits, draftFor(p.id)));
}

export interface Sum {
  cards: number;
  /** cards priced in the app's unit */
  credits: number;
  /** cards read by 我的声音, in the card's unit (1 元 = 10 积分): shown in 元 */
  yuanUnits: number;
  /** all of it, as today's limit counts it */
  units: number;
}

export function sumOf(cards: readonly WaitingCard[]): Sum {
  const yuanUnits = round2(cards.filter((c) => c.yuan).reduce((s, c) => s + c.total, 0));
  const credits = round2(cards.filter((c) => !c.yuan).reduce((s, c) => s + c.total, 0));
  return { cards: cards.length, credits, yuanUnits, units: round2(credits + yuanUnits) };
}

/** Over what is left of today: why the run cannot start (each card is still checked by the server on its own). */
export function dayRefusal(units: number, limits: Limits): string | null {
  if (limits.spentToday + units <= limits.perDay + 1e-9) return null;
  return t("generate.limit.day", { spent: round2(limits.spentToday), left: round2(Math.max(0, limits.perDay - limits.spentToday)), total: round2(units) });
}

export type Approve = (planId: string, items: ItemEdit[], expectTotal: number, skip: string[]) => Promise<PlanState>;

export interface AllResult {
  /** each card confirmed, as the server left it */
  done: PlanState[];
  /** where the run stopped, why, and the card as the refusal left it (its new prices) */
  stopped?: { plan: PlanView; message: string; state: PlanState | null };
}

/** One card after another; stops at the first refusal. A blocked card is skipped, never sent. */
export async function confirmAll(cards: readonly WaitingCard[], approve: Approve, onDone?: (state: PlanState) => void): Promise<AllResult> {
  const done: PlanState[] = [];
  for (const card of cards) {
    if (card.blocked) continue;
    try {
      const state = await approve(card.plan.id, card.items, card.total, card.skip);
      done.push(state);
      onDone?.(state);
    } catch (e) {
      return { done, stopped: { plan: card.plan, message: errText(e), state: e instanceof GenerationRefused ? e.state : null } };
    }
  }
  return { done };
}

/** Which waiting cards the user took out of 「全部确认」 (every card is in until then), kept while the dock is closed. */
const out = new Map<string, Set<string>>();
export const leftOut = (projectId: string): ReadonlySet<string> => out.get(projectId) ?? new Set();
export function setLeftOut(projectId: string, planId: string, left: boolean): void {
  const next = new Set(leftOut(projectId));
  if (left) next.add(planId);
  else next.delete(planId);
  out.set(projectId, next);
}
