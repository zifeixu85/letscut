import { useEffect, useState } from "react";
import { t } from "../../core/i18n/index.ts";
import { I } from "../components/icons.tsx";
import { useEditor } from "../lib/store.ts";
import { MusicPick } from "../music/MusicPick.tsx";
import { TalkRef } from "../preview/TalkRef.tsx";
import { TALK_REF } from "../preview/talkTask.ts";
import { genApi, type PlanView } from "./api.ts";
import { openGenerationTask } from "./GenerationDock.tsx";
import { Coin } from "./parts.tsx";
import { refreshPlans, usePlans } from "./store.ts";
import { ACTIVE, progressOf } from "./tasks.ts";
import "./generate.css";
import { cost } from "../keys/cost.ts";

/**
 * The card's line under the AI's reply (docs/research/2026-10-30-generation-dock.md §2.6): what the AI proposed, what it
 * costs and where it stands. Deciding, editing and following it happen in the dock in the editor's bottom-right corner,
 * which the button opens at this card.
 */

export interface GenerationRefProps { projectId: string; planId: string }

type Tone = "wait" | "run" | "done" | "off";

function line(plan: PlanView, progress: number | null): { tone: Tone; title: string; text: string; button?: string } {
  const takes = plan.items.flatMap((i) => i.results);
  const made = takes.filter((t) => t.status === "done" && !t.from).length;
  const active = takes.filter((t) => ACTIVE.includes(t.status)).length;
  const failed = takes.filter((t) => t.status === "failed");
  // made and paid, then not fetched: charged, and 重试 only fetches it again
  const paid = failed.some((t) => t.code === "after_paid");
  const waiting = plan.items.filter((i) => i.status === "pending");
  const view = t("generate.ref.view");
  if (plan.status === "pending") return { tone: "wait", title: plan.title, text: t("generate.ref.pending", { n: plan.items.length, price: cost(plan.waiting) }), button: t("generate.ref.confirm") };
  if (plan.status === "partial") {
    const tried = plan.items.find((i) => i.status !== "pending");
    return { tone: "wait", title: tried ? t("generate.ref.tried", { label: tried.label }) : plan.title, text: t("generate.ref.partial", { n: waiting.length, price: cost(plan.waiting) }), button: t("generate.ref.confirm") };
  }
  if (plan.status === "running") return { tone: "run", title: plan.title, text: t("generate.ref.running", { done: made, total: made + active, spent: cost(plan.spent), ...(progress !== null ? { pct: Math.round(progress * 100) } : {}) }), button: view };
  if (plan.status === "declined") return { tone: "off", title: plan.title, text: t("generate.row.declined") };
  const placed = plan.items.filter((i) => i.placed.length > 0).length;
  if (!made) return { tone: "off", title: plan.title, text: paid ? t("generate.ref.failedPaid") : `${t("task.failed", {})}${t("task.notCharged")}`, button: view };
  const where = placed ? t("generate.ref.placed", { n: placed }) : t("generate.row.inMedia");
  if (failed.length) return { tone: "done", title: plan.title, text: t("generate.ref.someFailed", { done: made, failed: failed.length, paid, spent: cost(plan.spent), where }), button: view };
  return { tone: "done", title: plan.title, text: t("generate.ref.allDone", { spent: cost(plan.spent), where }), button: view };
}

/** A talking photo the AI got ready has a line of its own: it is a task of the project, not a card. */
export function GenerationRef({ projectId, planId }: GenerationRefProps) {
  return planId.startsWith(TALK_REF) ? <TalkRef projectId={projectId} taskId={planId.slice(TALK_REF.length)} /> : <PlanRef projectId={projectId} planId={planId} />;
}

function PlanRef({ projectId, planId }: GenerationRefProps) {
  const snap = usePlans(projectId);
  const jobs = useEditor((s) => s.jobs);
  const [own, setOwn] = useState<PlanView | null>(null);
  const [lost, setLost] = useState(false);
  const listed = snap.plans.find((p) => p.id === planId);
  // a card the AI just made is not in the list yet (ask again: the dock shows it too); an old one is asked for alone
  useEffect(() => {
    if (!snap.loaded || listed) return;
    void refreshPlans(projectId).then(() => genApi.plan(projectId, planId)).then((s) => setOwn(s.plan), () => setLost(true));
  }, [snap.loaded, listed, projectId, planId]);
  const plan = listed ?? own;
  if (!plan) return <div className="gen-ref off" id={`gen-${planId}`}><span className="gen-ref-icon"><Coin size={14} /></span><div className="gen-ref-main"><b>{t("generate.card.name")}</b><span>{lost ? t("generate.ref.lost") : t("generate.loading")}</span></div></div>;
  const progress = progressOf(plan.items.flatMap((i) => i.results), jobs);
  const l = line(plan, progress);
  return (
    <div className={`gen-ref ${l.tone}`} id={`gen-${planId}`}>
      <span className="gen-ref-icon">{l.tone === "wait" ? <Coin size={14} /> : l.tone === "run" ? <I.sparkle size={14} /> : l.tone === "done" ? <I.check size={14} /> : <I.close size={14} />}</span>
      <div className="gen-ref-main"><b data-user-content="">{l.title}</b><span>{l.text}</span></div>
      {l.button && <button type="button" className={`btn sm ${l.tone === "wait" ? "primary" : "ghost"}`} onClick={() => openGenerationTask(planId)}>{l.button}</button>}
      {l.tone === "run" && <span className="gen-bar"><i style={{ width: `${Math.round((progress ?? 0.02) * 100)}%` }} /></span>}
      {/* a music card's songs: listen to each and pick the one on the track (src/web/music) */}
      <MusicPick projectId={projectId} plan={plan} />
    </div>
  );
}
