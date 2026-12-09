import { useState } from "react";
import { t } from "../../core/i18n/index.ts";
import { I } from "../components/icons.tsx";
import { useEditor } from "../lib/store.ts";
import type { TalkState } from "../preview/talkTask.ts";
import { dayRefusal, leftOut, setLeftOut, sumOf, waitingCards, type WaitingCard } from "./confirm-all.ts";
import { AutoChip, DockMenu } from "./DockMenu.tsx";
import { showOnTimeline, spanOnTimeline } from "./locate.ts";
import { Budget, budgetText, Chev, Thumb } from "./parts.tsx";
import type { PlansSnapshot } from "./store.ts";
import { talkRow, taskRows, withTalkRow, type TaskRow } from "./tasks.ts";
import { sumText, useConfirmAll } from "./useConfirmAll.ts";
import { canPay, WINDOW_HINT } from "./window.ts";

/**
 * The dock opened: the tasks in three groups — waiting for the user, being made, finished. A card waiting has a check
 * in front: 「全部确认」 below confirms every checked card in one go (confirm-all.ts), showing how many, what they cost
 * and today's spending first. A card that cannot go with the others says why on its line and is opened to decide.
 * The line itself opens the card; a row of voiceovers shows them on the timeline instead.
 */

interface Props { projectId: string; snap: PlansSnapshot; talk: TalkState; onOpen: (planId: string) => void; onClose: () => void }

export function DockList({ projectId, snap, talk, onOpen, onClose }: Props) {
  const jobs = useEditor((s) => s.jobs);
  const project = useEditor((s) => s.project);
  const rows = withTalkRow(taskRows(snap.plans, jobs, snap.voiceovers, (ids) => (project ? spanOnTimeline(project, ids) : null)), talk.task ? talkRow(talk.task, talk.job) : null);
  const waiting = rows.filter((r) => r.tone === "wait");
  const active = rows.filter((r) => !r.finished && r.tone !== "wait");
  const finished = rows.filter((r) => r.finished);
  const byId = new Map(snap.plans.map((p) => [p.id, p]));
  const cards = snap.limits ? waitingCards(projectId, waiting.flatMap((r) => byId.get(r.planId) ?? []), snap.limits) : [];
  const cardOf = new Map(cards.map((c) => [c.plan.id, c]));
  const [out, setOut] = useState(() => leftOut(projectId));
  const toggle = (planId: string, left: boolean) => { setLeftOut(projectId, planId, left); setOut(leftOut(projectId)); };
  const open = cards.filter((c) => !c.blocked);
  const checked = open.filter((c) => !out.has(c.plan.id));
  const go = (r: TaskRow) => { if (r.voice) { onClose(); showOnTimeline(r.voice.assetIds); } else onOpen(r.planId); };
  const line = (r: TaskRow) => <Row key={r.planId} projectId={projectId} row={r} card={cardOf.get(r.planId)} on={!out.has(r.planId)} pays={canPay(snap.limits)} onToggle={toggle} onGo={() => go(r)} />;
  return (
    <>
      <header className="gen-dock-head">
        <b>{t("generate.dock.title")}</b>
        <AutoChip allowance={snap.allowance} />
        <span className="gen-sp" />
        <DockMenu projectId={projectId} allowance={snap.allowance} limits={snap.limits} />
        <button type="button" className="icon-btn" aria-label={t("generate.dock.hide")} title={t("generate.dock.hide")} onClick={onClose}><Chev dir="down" /></button>
      </header>
      <div className="gen-dock-body">
        {waiting.length > 0 && (
          <section className="gen-group">
            <div className="gen-group-head">
              <span>{t("generate.dock.waiting", { n: waiting.length })}</span>
              {open.length > 1 && <button type="button" className="gen-link" onClick={() => { const all = checked.length === open.length; for (const c of open) setLeftOut(projectId, c.plan.id, all); setOut(leftOut(projectId)); }}>{checked.length === open.length ? t("generate.dock.checkNone") : t("generate.dock.checkAll")}</button>}
            </div>
            <ul className="gen-tasks">{waiting.map(line)}</ul>
          </section>
        )}
        {active.length > 0 && (
          <section className="gen-group">
            <div className="gen-group-head"><span>{t("generate.dock.running", { n: active.length })}</span></div>
            <ul className="gen-tasks">{active.map(line)}</ul>
          </section>
        )}
        {finished.length > 0 && (
          <section className="gen-group">
            <div className="gen-group-head"><span>{t("generate.dock.finished")}</span></div>
            <ul className="gen-tasks">{finished.map(line)}</ul>
          </section>
        )}
        {snap.error && <p className="gen-err">{snap.error}</p>}
      </div>
      {cards.length > 0 && snap.limits && <ConfirmBar projectId={projectId} checked={checked} all={checked.length === open.length} limits={snap.limits} onOpen={onOpen} />}
    </>
  );
}

function ConfirmBar({ projectId, checked, all, limits, onOpen }: { projectId: string; checked: WaitingCard[]; all: boolean; limits: NonNullable<PlansSnapshot["limits"]>; onOpen: (planId: string) => void }) {
  const confirm = useConfirmAll(projectId);
  const sum = sumOf(checked);
  const day = dayRefusal(sum.units, limits);
  return (
    <footer className="gen-bar-foot">
      <div className="gen-sum">
        <span className="gen-total">{t("generate.all.sum", { n: sum.cards, money: sumText(sum) })}</span>
        <span className="gen-sum-day">{budgetText(limits, sum.units)}</span>
      </div>
      <Budget limits={limits} total={sum.units} />
      {day && <p className="gen-warn">{day}</p>}
      {confirm.stop && <p className="gen-err">{confirm.stop.text}<button type="button" className="gen-link" onClick={() => onOpen(confirm.stop!.planId)}>{t("generate.all.open")}</button></p>}
      <div className="gen-actions">
        {!canPay(limits) ? <span className="gen-window"><I.lock size={12} />{WINDOW_HINT}</span> : (
          <button type="button" className="btn primary" title={t("generate.dock.foot")} disabled={!checked.length || Boolean(day) || confirm.busy} onClick={() => void confirm.run(checked)}>
            {confirm.busy ? <i className="spin" /> : <I.check size={13} />}{all ? t("generate.all.confirm") : t("generate.all.confirmSome", { n: checked.length })}
          </button>
        )}
      </div>
    </footer>
  );
}

interface RowProps { projectId: string; row: TaskRow; card?: WaitingCard; on: boolean; pays: boolean; onToggle: (planId: string, left: boolean) => void; onGo: () => void }

/** One task: what it is in front (a check for a card waiting, how far for one being made), its line, what it costs or where it stands. */
function Row({ projectId, row: r, card, on, pays, onToggle, onGo }: RowProps) {
  const blocked = card?.blocked;
  const lead = card
    ? <button type="button" role="checkbox" aria-checked={on && !blocked} className={`gen-check ${on && !blocked ? "on" : ""}`} disabled={Boolean(blocked) || !pays} title={blocked ?? t("generate.dock.pick", { title: r.title })} aria-label={t("generate.dock.pick", { title: r.title })} onClick={() => onToggle(r.planId, on)}>{on && !blocked && <I.check size={11} />}</button>
    : r.tone === "wait" ? <span className="gen-lead-dot" aria-hidden="true" />
      : r.tone === "run" ? (r.state === t("generate.row.queued")
        // waiting its turn: a dotted circle; being made: an arc as long as how far it is (never a dot)
        ? <svg className="mini-ring" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" strokeDasharray="1.6 3" /></svg>
        : <svg className="mini-ring" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" strokeDasharray={`${Math.max(6, (r.progress ?? 0) * 37.7)} 37.7`} /></svg>)
        : r.tone === "bad" ? <I.close size={13} /> : r.tone === "ok" ? <I.check size={13} /> : <span className="gen-lead-dash" aria-hidden="true" />;
  return (
    <li className={`gen-row ${r.tone}`}>
      <span className="gen-lead">{lead}</span>
      <button type="button" className="gen-task" onClick={onGo} {...(r.voice ? { title: t("generate.dock.voiceOnTimeline") } : {})}>
        <span className="gen-task-art">
          {r.thumb.kind === "voice" ? <span className="gen-th music"><I.volume size={16} /></span> : <Thumb projectId={projectId} kind={r.thumb.kind} {...(r.thumb.assetId ? { assetId: r.thumb.assetId } : {})} {...(r.thumb.frame ? { frame: r.thumb.frame } : {})} />}
          {r.count && <span className="n">{r.count}</span>}
        </span>
        {/* one line each: the whole line on hover when it does not fit (longer in English) */}
        <span className="gen-task-main">
          <b data-user-content="" title={r.title}>{r.title}</b>
          <span className={blocked ? "warn" : ""} title={blocked ?? r.meta}>{blocked ?? r.meta}</span>
          {r.tone === "run" && (r.progress ?? 0) > 0.005 && <span className="gen-bar"><i style={{ width: `${Math.round((r.progress ?? 0) * 100)}%` }} /></span>}
        </span>
        <span className={`gen-task-end ${r.tone}`}>{r.tone !== "wait" ? r.state : blocked ? "—" : r.price ?? r.state}{r.voice && <I.target size={13} />}</span>
      </button>
    </li>
  );
}
