import { PRODUCT } from "../src/core/product.ts";
import { describe, expect, it } from "vitest";
import { GenerationRefused, type Limits, type PlanItemView, type PlanState, type PlanView } from "../src/web/generate/api.ts";
import { confirmAll, dayRefusal, sumOf, waitingCard, waitingCards, type Approve } from "../src/web/generate/confirm-all.ts";
import type { Draft } from "../src/web/generate/drafts.ts";

// 「全部确认」 on the dock's list: every card waiting, each as the user left it, confirmed one after another at its own
// total; the first refusal stops the run there, and cards that cannot go with the others are never sent.

const limits: Limits = { perCard: 200, perDay: 600, spentToday: 50, windowOnly: false };
const untouched: Draft = { edits: {}, priced: {} };
let seq = 0;
const item = (more: Partial<PlanItemView> = {}): PlanItemView => ({
  id: `gi_${++seq}`, label: "空镜", kind: "image", prompt: "城市清晨", model: "seedream-5-pro", params: {}, takes: 1, credits: 3,
  status: "pending", results: [], versions: [], placed: [], ...more,
});
const line = (yuan: number): PlanItemView => item({ kind: "voice", model: "voice", credits: yuan * 10, voice: { text: "一句话", voiceName: "我的声音", start: 4, yuan } });
const plan = (items: PlanItemView[], more: Partial<PlanView> = {}): PlanView => ({
  id: `gp_${++seq}`, projectId: "prj_t", title: `第 ${seq} 张`, createdAt: "2026-11-25T01:00:00.000Z", by: "claude", surface: "app",
  items, approvals: [], status: "pending", waiting: 0, spent: 0, ...more,
});
const state = (p: PlanView): PlanState => ({ plan: { ...p, status: "running" }, limits, allowance: null });

/** an approve that records what it was sent and answers each card as the server would */
function server(answer: (planId: string) => Error | null = () => null) {
  const calls: Array<{ planId: string; items: unknown[]; expectTotal: number; skip: string[] }> = [];
  const approve: Approve = async (planId, items, expectTotal, skip) => {
    calls.push({ planId, items, expectTotal, skip });
    const refusal = answer(planId);
    if (refusal) throw refusal;
    return state(plan([], { id: planId }));
  };
  return { calls, approve };
}

describe("a waiting card, as the user left it", () => {
  it("sends the kept items at the price shown, more versions costing more, and declines the left-out ones with it", () => {
    const keep = item({ credits: 3 });
    const out = item({ credits: 5 });
    const card = waitingCard(plan([keep, out]), limits, { edits: { [keep.id]: { takes: 2 }, [out.id]: { skip: true } }, priced: {} });
    expect(card.blocked).toBeUndefined();
    expect(card.items).toEqual([{ id: keep.id, takes: 2, credits: 3 }]);
    expect(card.skip).toEqual([out.id]);
    expect(card.total).toBe(6);
  });

  it("cannot go with the others without a price, over the per-card limit, or with everything left out", () => {
    const none = item();
    expect(waitingCard(plan([item({ credits: null })]), limits, untouched).blocked).toBeTruthy();
    expect(waitingCard(plan([item({ credits: 250 })]), limits, untouched).blocked).toBeTruthy();
    expect(waitingCard(plan([none]), limits, { edits: { [none.id]: { skip: true } }, priced: {} }).blocked).toBeTruthy();
    // a new price still on its way is no price yet
    const asked = item();
    expect(waitingCard(plan([asked]), limits, { edits: { [asked.id]: { model: "evolink-image" } }, priced: { [asked.id]: "loading" } }).blocked).toBeTruthy();
  });

  it("lists only cards with items still waiting, in the order given", () => {
    const a = plan([item()]);
    const made = plan([item({ status: "approved" })], { status: "running" });
    const b = plan([item({ status: "approved" }), item()], { status: "partial" });
    expect(waitingCards("prj_t", [a, made, b], limits, () => untouched).map((c) => c.plan.id)).toEqual([a.id, b.id]);
  });
});

describe("confirming them all", () => {
  it("goes one card after another, each at its own total", async () => {
    const cards = [plan([item({ credits: 3 })]), plan([item({ credits: 4 }), item({ credits: 5 })]), plan([line(0.02)])].map((p) => waitingCard(p, limits, untouched));
    const { calls, approve } = server();
    const r = await confirmAll(cards, approve);
    expect(calls.map((c) => [c.planId, c.expectTotal])).toEqual([[cards[0]!.plan.id, 3], [cards[1]!.plan.id, 9], [cards[2]!.plan.id, 0.2]]);
    expect(r.done).toHaveLength(3);
    expect(r.stopped).toBeUndefined();
  });

  it("never sends a card that cannot go with the others", async () => {
    const ok = waitingCard(plan([item()]), limits, untouched);
    const unpriced = waitingCard(plan([item({ credits: null })]), limits, untouched);
    const tooDear = waitingCard(plan([item({ credits: 250 })]), limits, untouched);
    const { calls, approve } = server();
    const r = await confirmAll([unpriced, ok, tooDear], approve);
    expect(calls.map((c) => c.planId)).toEqual([ok.plan.id]);
    expect(r.done).toHaveLength(1);
  });

  it("stops where a price moved: what came before is confirmed, the card keeps its new price, the rest keep waiting", async () => {
    const cards = [plan([item()]), plan([item({ kind: "video", credits: 17.5 })]), plan([item()])].map((p) => waitingCard(p, limits, untouched));
    const moved = state(plan([item({ kind: "video", credits: 45 })], { id: cards[1]!.plan.id }));
    const { calls, approve } = server((id) => (id === cards[1]!.plan.id ? new GenerationRefused("价格变了：现在要 45 积分（卡上是 17.5）", "price_changed", moved) : null));
    const r = await confirmAll(cards, approve);
    expect(calls.map((c) => c.planId)).toEqual([cards[0]!.plan.id, cards[1]!.plan.id]);
    expect(r.done.map((s) => s.plan.id)).toEqual([cards[0]!.plan.id]);
    expect(r.stopped).toMatchObject({ plan: { id: cards[1]!.plan.id }, message: expect.stringContaining("45"), state: moved });
  });

  it("stops at once when the click is not the window's: nothing is confirmed", async () => {
    const cards = [plan([item()]), plan([item()])].map((p) => waitingCard(p, limits, untouched));
    const { calls, approve } = server(() => new Error(`只能在 ${PRODUCT.name} 窗口里确认`));
    const r = await confirmAll(cards, approve);
    expect(calls).toHaveLength(1);
    expect(r.done).toEqual([]);
    expect(r.stopped).toMatchObject({ plan: { id: cards[0]!.plan.id }, state: null });
  });

  it("adds the app's credits and 我的声音's 元 apart, and says when today's limit would be passed", () => {
    const cards = [plan([item({ credits: 12 })]), plan([line(0.05), line(0.03)])].map((p) => waitingCard(p, limits, untouched));
    expect(cards.map((c) => c.yuan)).toEqual([false, true]);
    expect(sumOf(cards)).toEqual({ cards: 2, credits: 12, yuanUnits: 0.8, units: 12.8 });
    expect(dayRefusal(12.8, limits)).toBeNull();
    expect(dayRefusal(560, limits)).toBeTruthy();
  });
});
