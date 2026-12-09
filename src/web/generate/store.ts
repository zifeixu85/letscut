import { useCallback, useEffect, useSyncExternalStore } from "react";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { genApi, type Allowance, type Limits, type PlanView, type VoiceoverGroup } from "./api.ts";

/**
 * A project's generation cards, asked for once and shared by the dock and every line in the chat: often while
 * something waits or is being made, rarely otherwise, and at once whenever a generation job starts or ends.
 */

export interface PlansSnapshot { plans: PlanView[]; voiceovers: VoiceoverGroup[]; limits: Limits | null; allowance: Allowance | null; loaded: boolean; error?: string }
/** `rev` counts actions (a card put as an action left it, a refresh asked for after one): an answer to a request sent
 * before the latest of them may show the card as it was, so it is not used */
interface Entry { snap: PlansSnapshot; subs: Set<() => void>; timer?: ReturnType<typeof setTimeout>; loading?: { done: Promise<void>; rev: number }; rev: number }

const EMPTY: PlansSnapshot = { plans: [], voiceovers: [], limits: null, allowance: null, loaded: false };
const entries = new Map<string, Entry>();

function entry(projectId: string): Entry {
  let e = entries.get(projectId);
  if (!e) { e = { snap: EMPTY, subs: new Set(), rev: 0 }; entries.set(projectId, e); }
  return e;
}

const notify = (e: Entry) => e.subs.forEach((f) => f());

function schedule(projectId: string): void {
  const e = entry(projectId);
  if (e.timer) clearTimeout(e.timer);
  e.timer = undefined;
  if (!e.subs.size) return;
  const busy = e.snap.plans.some((p) => p.status !== "done" && p.status !== "declined");
  e.timer = setTimeout(() => void refreshPlans(projectId), busy ? 3000 : 12000);
}

/** Ask for the cards again; `afterAction` when something was just done to one, so a request already on its way (sent
 * before it) is not reused. Until the first answer the cards are not loaded, so a failure never reads as "no cards". */
export function refreshPlans(projectId: string, afterAction = false): Promise<void> {
  const e = entry(projectId);
  if (afterAction) e.rev += 1;
  if (e.loading?.rev === e.rev) return e.loading.done;
  const rev = e.rev;
  const done: Promise<void> = genApi.plans(projectId)
    .then((r) => { if (rev === e.rev) e.snap = { plans: r.plans, voiceovers: r.voiceovers ?? [], limits: r.limits, allowance: r.allowance, loaded: true }; }, (err: unknown) => { if (rev === e.rev) e.snap = { ...e.snap, error: errText(err) }; })
    .finally(() => { if (e.loading?.done === done) e.loading = undefined; notify(e); schedule(projectId); });
  e.loading = { done, rev };
  return done;
}

/** The cards as last known (what usePlans redraws from). */
export const plansSnapshot = (projectId: string): PlansSnapshot => entry(projectId).snap;

/** A card as an action left it (approved, declined…), shown before the next refresh. */
export function putPlan(projectId: string, plan: PlanView, limits?: Limits, allowance?: Allowance | null): void {
  const e = entry(projectId);
  e.rev += 1;
  const known = e.snap.plans.some((p) => p.id === plan.id);
  e.snap = {
    ...e.snap, plans: known ? e.snap.plans.map((p) => (p.id === plan.id ? plan : p)) : [plan, ...e.snap.plans],
    ...(limits ? { limits } : {}), ...(allowance !== undefined ? { allowance } : {}),
  };
  notify(e);
}

/** The limits and the allowance as an action left them (自动确认 set or stopped from the dock's menu). */
export function putState(projectId: string, limits: Limits, allowance: Allowance | null): void {
  const e = entry(projectId);
  e.rev += 1;
  e.snap = { ...e.snap, limits, allowance };
  notify(e);
}

export function usePlans(projectId: string | undefined): PlansSnapshot {
  const subscribe = useCallback((cb: () => void) => {
    if (!projectId) return () => {};
    const e = entry(projectId);
    e.subs.add(cb);
    if (!e.snap.loaded && !e.loading) void refreshPlans(projectId);
    else if (!e.timer) schedule(projectId);
    return () => { e.subs.delete(cb); if (!e.subs.size && e.timer) { clearTimeout(e.timer); e.timer = undefined; } };
  }, [projectId]);
  const snap = useSyncExternalStore(subscribe, () => (projectId ? plansSnapshot(projectId) : EMPTY));
  const jobs = useEditor((s) => Object.values(s.jobs).filter((j) => j.kind === "generate" && j.projectId === projectId).map((j) => `${j.id}:${j.status}`).join(","));
  useEffect(() => { if (projectId && jobs) void refreshPlans(projectId); }, [projectId, jobs]);
  return snap;
}
