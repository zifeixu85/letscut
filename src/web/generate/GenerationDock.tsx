import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { secondsText } from "../../core/generate/extend.ts";
import type { GenKind } from "../../core/generate/plan.ts";
import { t } from "../../core/i18n/index.ts";
import { I } from "../components/icons.tsx";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { TalkDockTask } from "../preview/TalkingPhoto.tsx";
import { TALK_DOCK_TASK, useTalkTask } from "../preview/talkTask.ts";
import type { PlanItemView } from "./api.ts";
import { sumOf, waitingCards, type WaitingCard } from "./confirm-all.ts";
import { DockList } from "./DockList.tsx";
import { DockTask, takeBack } from "./DockTask.tsx";
import { showInMedia, showOnTimeline } from "./locate.ts";
import { Coin, DockGlyph, mmss, Thumb } from "./parts.tsx";
import { refreshPlans, usePlans } from "./store.ts";
import { dockBadge, talkBadge, talkNotice, type DockBadge } from "./tasks.ts";
import "./generate.css";
import { cost } from "../keys/cost.ts";
import { allVoice, yuanText } from "./voice-money.ts";
import { taskWords } from "../ui/tasks.ts";
import { sumText, useConfirmAll } from "./useConfirmAll.ts";
import { canPay } from "./window.ts";

/**
 * 「AI 生成」 in the editor's bottom-right corner (docs/research/2026-10-30-generation-dock.md): a round button that
 * says how many cards wait for the user and how far generation is; opened, the list of tasks (DockList.tsx), where the
 * cards waiting can be confirmed in one go; a task opens its items and the confirm bar, an item its prompt, model and
 * options. New cards and finished versions are announced beside the button, a new card with its own confirm. Only the
 * user's click in here approves anything.
 */

export interface GenerationDockProps { projectId: string }

/** Open the dock at a task (the chat line's 「去确认」 / 「查看」). */
export const openGenerationTask = (planId: string): void => { dispatchEvent(new CustomEvent("aicut:generation-open", { detail: planId })); };

type Peek =
  | { id: string; type: "new"; planId: string; title: string; meta: string; voice?: boolean }
  | { id: string; type: "done"; planId: string; item: PlanItemView; takeId: string; n: number; kind: GenKind; assetId?: string; placedAt?: number }
  /** 让照片说话: the AI got it ready, or a run ended (src/web/preview/TalkingPhoto.tsx) */
  | { id: string; type: "talk"; tone: "new" | "done" | "bad"; title: string; meta: string; assetIds: string[] };

const OPEN_KEY = "aicut.generationDock.open";
const readOpen = () => { try { return localStorage.getItem(OPEN_KEY) === "1"; } catch { return false; } };
const saveOpen = (v: boolean) => { try { localStorage.setItem(OPEN_KEY, v ? "1" : "0"); } catch { /* not remembered in a private window */ } };

/** The round button's size and its nearest distance to the window's edge (px). */
const SIZE = 56;
const EDGE = 12;
/**
 * Where the user put the round button: the window corner it is nearest to and its distance from that corner, so it
 * keeps its place when the window changes size. The dock and the notices open from there, towards the window's middle.
 */
interface Spot { right: boolean; bottom: boolean; dx: number; dy: number }
const SPOT_KEY = "aicut.generationDock.spot";
const HOME: Spot = { right: true, bottom: true, dx: 20, dy: 20 };
const readSpot = (): Spot => {
  try {
    const v = JSON.parse(localStorage.getItem(SPOT_KEY) ?? "null") as Partial<Spot> | null;
    return v && typeof v.right === "boolean" && typeof v.bottom === "boolean" && typeof v.dx === "number" && typeof v.dy === "number" ? { right: v.right, bottom: v.bottom, dx: v.dx, dy: v.dy } : HOME;
  } catch { return HOME; }
};
const saveSpot = (s: Spot) => { try { localStorage.setItem(SPOT_KEY, JSON.stringify(s)); } catch { /* not remembered in a private window */ } };
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));
/** the button's top-left corner for a spot, inside the window as it is now */
const cornerOf = (s: Spot) => ({
  x: clamp(s.right ? innerWidth - SIZE - s.dx : s.dx, EDGE, innerWidth - SIZE - EDGE),
  y: clamp(s.bottom ? innerHeight - SIZE - s.dy : s.dy, EDGE, innerHeight - SIZE - EDGE),
});
/** the spot of a button dragged to (x, y) */
const spotAt = (x: number, y: number): Spot => {
  const right = x + SIZE / 2 > innerWidth / 2;
  const bottom = y + SIZE / 2 > innerHeight / 2;
  return { right, bottom, dx: Math.round(right ? innerWidth - SIZE - x : x), dy: Math.round(bottom ? innerHeight - SIZE - y : y) };
};

export function GenerationDock({ projectId }: GenerationDockProps) {
  const snap = usePlans(projectId);
  const talk = useTalkTask(projectId);
  const jobs = useEditor((s) => s.jobs);
  const [open, setOpenState] = useState(readOpen);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [seenAt, setSeenAt] = useState<string | null>(null);
  const [peeks, setPeeks] = useState<Peek[]>([]);
  const [spot, setSpot] = useState(readSpot);
  const [, relayout] = useReducer((n: number) => n + 1, 0);
  const known = useRef<{ plans: Set<string>; done: Set<string> } | null>(null);
  const talkSeen = useRef<string | null>(null);
  const fab = useRef<HTMLButtonElement>(null);
  const dock = useRef<HTMLElement>(null);
  // where the keyboard goes after opening (into the dock) or closing (back to the button)
  const focusTo = useRef<"dock" | "fab" | null>(null);
  const setOpen = useCallback((v: boolean) => {
    setOpenState(v);
    saveOpen(v);
    focusTo.current = v ? "dock" : "fab";
    // what is there now has been seen: the ✓ on the button is for what finishes after this
    setSeenAt(new Date().toISOString());
    if (v) setPeeks([]);
  }, []);
  useLayoutEffect(() => {
    const to = focusTo.current;
    focusTo.current = null;
    if (to === "dock") dock.current?.focus();
    else if (to === "fab") fab.current?.focus();
  });

  // the button stays inside the window when it changes size
  useEffect(() => {
    addEventListener("resize", relayout);
    return () => removeEventListener("resize", relayout);
  }, []);

  useEffect(() => {
    const on = (e: Event) => { setTaskId((e as CustomEvent<string>).detail); setOpen(true); void refreshPlans(projectId); };
    addEventListener("aicut:generation-open", on);
    return () => removeEventListener("aicut:generation-open", on);
  }, [projectId, setOpen]);

  // what changed since the last look: a card that waits for the user, a version that was made
  useEffect(() => {
    if (!snap.loaded) return;
    const made = snap.plans.flatMap((p) => p.items.flatMap((i) => i.results.filter((t) => t.status === "done" && !t.from).map((t) => ({ p, i, t }))));
    if (!known.current) {
      known.current = { plans: new Set(snap.plans.map((p) => p.id)), done: new Set(made.map((x) => x.t.id)) };
      setSeenAt((s) => s ?? new Date().toISOString());
      return;
    }
    const k = known.current;
    // a new card approved or declined elsewhere (another window, the allowance) no longer needs announcing
    const waiting = new Set(snap.plans.filter((p) => p.status === "pending" || p.status === "partial").map((p) => p.id));
    setPeeks((ps) => (ps.some((p) => p.type === "new" && !waiting.has(p.planId)) ? ps.filter((p) => p.type !== "new" || waiting.has(p.planId)) : ps));
    const fresh: Peek[] = [];
    for (const p of snap.plans) {
      if (k.plans.has(p.id)) continue;
      k.plans.add(p.id);
      if (p.status === "pending" || p.status === "partial") fresh.push({ id: `n${p.id}`, type: "new", planId: p.id, title: p.title, meta: allVoice(p.items) ? t("generate.count.lines", { n: p.items.length }) : t("generate.count.items", { n: p.items.length }), ...(allVoice(p.items) ? { voice: true } : {}) });
    }
    for (const { p, i, t } of made) {
      // a read line lands on the voice track like any voiceover (its own undo): no 「好了」 note with a version's 撤销
      if (k.done.has(t.id) || i.kind === "voice") continue;
      k.done.add(t.id);
      const spot = i.placed.find((x) => x.takeId === t.id);
      fresh.push({ id: `d${t.id}`, type: "done", planId: p.id, item: i, takeId: t.id, n: t.n, kind: i.kind, ...(t.assetId ? { assetId: t.assetId } : {}), ...(spot ? { placedAt: spot.start } : {}) });
    }
    if (fresh.length && !open) setPeeks((ps) => [...ps.filter((x) => !fresh.some((f) => f.id === x.id)), ...fresh].slice(-3));
  }, [snap, open]);

  // 让照片说话 changed: said beside the button, nothing opens by itself. What the AI left waiting is said on load too
  useEffect(() => {
    if (!talk.loaded) return;
    const task = talk.task;
    const key = task ? `${task.id}:${talk.job ? "running" : task.status}` : null;
    const was = talkSeen.current;
    if (key === was) return;
    talkSeen.current = key;
    const notice = task && talkNotice(task, Boolean(was?.endsWith(":running")));
    setPeeks((ps) => {
      const rest = ps.filter((p) => p.type !== "talk");
      return notice && !open ? [...rest, { id: `t${key}`, type: "talk" as const, ...notice, assetIds: task.result?.assetIds ?? [] }].slice(-3) : rest;
    });
  }, [talk.loaded, talk.task, talk.job, open]);

  // a finished version is announced for 6 seconds
  useEffect(() => {
    const passing = (p: Peek) => p.type === "done" || (p.type === "talk" && p.tone !== "new");
    if (!peeks.some(passing)) return;
    const timer = setTimeout(() => setPeeks((ps) => ps.filter((p) => !passing(p))), 6000);
    return () => clearTimeout(timer);
  }, [peeks]);

  const shown = Boolean(talk.task) || (snap.loaded && snap.plans.length > 0);
  // nothing left to show: opened again later, it must not spring open by itself when the AI next leaves something
  useEffect(() => {
    if (snap.loaded && talk.loaded && !shown && open) { setOpenState(false); saveOpen(false); }
  }, [snap.loaded, talk.loaded, shown, open]);

  if (!shown) return null;
  const plan = taskId ? snap.plans.find((p) => p.id === taskId) : undefined;
  const go = (planId: string) => { setTaskId(planId); setOpen(true); };
  const cards = snap.limits ? waitingCards(projectId, snap.plans, snap.limits) : [];
  const pays = canPay(snap.limits);
  // several new cards at once: one notice for them all, with one confirm
  const news = peeks.filter((p): p is Extract<Peek, { type: "new" }> => p.type === "new");
  const shownPeeks = news.length > 1 ? peeks.filter((p) => p.type !== "new") : peeks;
  const at = cornerOf(spot);
  const place: Record<string, number | string> = {
    ...(spot.right ? { right: innerWidth - SIZE - at.x } : { left: at.x }),
    ...(spot.bottom ? { bottom: innerHeight - SIZE - at.y } : { top: at.y }),
    // how tall the dock may grow from here
    "--gen-room": `${(spot.bottom ? at.y + SIZE : innerHeight - at.y) - 2 * EDGE}px`,
  };
  return (
    <div className={`gen-dock-root ${spot.right ? "on-right" : "on-left"} ${spot.bottom ? "on-bottom" : "on-top"}`} style={place as React.CSSProperties}>
      {!open && peeks.length > 0 && (
        <div className="gen-peeks" aria-live="polite">
          {shownPeeks.map((p) => <PeekCard key={p.id} projectId={projectId} peek={p} card={p.type === "new" ? cards.find((c) => c.plan.id === p.planId) : undefined} pays={pays} onOpen={() => go(p.type === "talk" ? TALK_DOCK_TASK : p.planId)} onClose={() => setPeeks((ps) => ps.filter((x) => x.id !== p.id))} />)}
          {news.length > 1 && <NewCardsPeek projectId={projectId} peeks={news} cards={cards.filter((c) => news.some((p) => p.planId === c.plan.id))} pays={pays} onOpen={() => { setTaskId(null); setOpen(true); }} onClose={() => setPeeks((ps) => ps.filter((x) => x.type !== "new"))} />}
        </div>
      )}
      {!open && !peeks.length && talk.task?.status === "waiting" && !talk.job && <button type="button" className="gen-fab-note" onClick={() => go(TALK_DOCK_TASK)}>{t("generate.talk.waitingNote")}</button>}
      {open ? (
        // Esc closes it (and stays here: in the editor it would clear the timeline selection)
        <section ref={dock} tabIndex={-1} className="gen-dock" role="dialog" aria-label={t("generate.dock.title")} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } }}>
          {taskId === TALK_DOCK_TASK && talk.task
            ? <TalkDockTask projectId={projectId} onBack={() => setTaskId(null)} onClose={() => setOpen(false)} />
            : plan && snap.limits
              ? <DockTask key={plan.id} projectId={projectId} plan={plan} limits={snap.limits} allowance={snap.allowance} onBack={() => setTaskId(null)} onClose={() => setOpen(false)} />
              : <DockList projectId={projectId} snap={snap} talk={talk} onOpen={setTaskId} onClose={() => setOpen(false)} />}
        </section>
      ) : (
        <Fab ref={fab} badge={talkBadge(dockBadge(snap.plans, jobs, seenAt), talk.task, talk.job, seenAt)} spent={snap.limits?.spentToday ?? null} tipSide={spot.right ? "left" : "right"}
          onOpen={() => { setTaskId(snap.plans.length ? null : TALK_DOCK_TASK); setOpen(true); }}
          onDrag={(x, y, dropped) => { const s = spotAt(x, y); setSpot(s); if (dropped) saveSpot(s); }} />
      )}
    </div>
  );
}

const RING = 2 * Math.PI * 21;

interface FabProps {
  ref: React.Ref<HTMLButtonElement>;
  badge: DockBadge;
  spent: number | null;
  /** where its words go: towards the window's middle */
  tipSide: "left" | "right";
  onOpen: () => void;
  /** dragged to (x, y), its top-left corner; `dropped` when let go */
  onDrag: (x: number, y: number, dropped: boolean) => void;
}

/**
 * Closed: a round button in the ink colour, so it stands apart from whatever is under it (timeline, picture, panel) —
 * the number is cards waiting for the user, the thin ring inside how far generation is; its words beside it on hover
 * (the page's own tooltip is kept off it, so they are not said twice). It opens the list; the chat's line and the
 * notices open their own card. Dragged further than a few pixels, it moves instead of opening.
 */
function Fab({ ref, badge, spent, tipSide, onOpen, onDrag }: FabProps) {
  const tip = [badge.waiting ? t("generate.fab.waiting", { n: badge.waiting }) : "", badge.running ? t("generate.fab.making", { n: badge.running }) : "", spent !== null ? t("generate.fab.spentToday", { spent: cost(spent) }) : ""].filter(Boolean).join(" · ");
  const drag = useRef<{ from: { x: number; y: number }; grab: { x: number; y: number }; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  // the click that ends a drag does not open the dock
  const dragged = useRef(false);
  const move = (e: React.PointerEvent, dropped: boolean) => {
    const d = drag.current;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.from.x, e.clientY - d.from.y) < 5) return;
    if (!d.moved) { d.moved = true; setDragging(true); }
    onDrag(e.clientX - d.grab.x, e.clientY - d.grab.y, dropped);
  };
  return (
    <button ref={ref} type="button" className={`gen-fab ${dragging ? "dragging" : ""}`} data-no-tip="" aria-label={t("generate.fab.label", tip ? { tip } : {})}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const r = e.currentTarget.getBoundingClientRect();
        drag.current = { from: { x: e.clientX, y: e.clientY }, grab: { x: e.clientX - r.left, y: e.clientY - r.top }, moved: false };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => move(e, false)}
      onPointerUp={(e) => { move(e, true); dragged.current = Boolean(drag.current?.moved); drag.current = null; setDragging(false); }}
      onPointerCancel={() => { drag.current = null; setDragging(false); }}
      onClick={() => { if (dragged.current) { dragged.current = false; return; } onOpen(); }}>
      {badge.progress !== null && (
        <svg className="gen-fab-ring" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="21" strokeDasharray={`${Math.max(RING * 0.08, badge.progress * RING)} ${RING}`} /></svg>
      )}
      <DockGlyph size={22} />
      {badge.waiting > 0 ? <span className="gen-fab-badge">{badge.waiting}</span> : badge.fresh ? <span className="gen-fab-badge ok"><I.check size={11} /></span> : null}
      <span className={`gen-fab-tip ${tipSide}`} aria-hidden="true">{tip || t("generate.dock.title")}</span>
    </button>
  );
}

/** A finished version, said in its notice: an extension says what it continued and where it went. */
const doneTitle = (peek: Extract<Peek, { type: "done" }>): string => {
  const after = peek.placedAt !== undefined ? peek.item.after : undefined;
  if (!after) return t("generate.peek.versionDone", { label: peek.item.label, n: peek.n });
  const s = secondsText(after.length / 1e6);
  return after.shift ? t("generate.peek.extendedShift", { of: after.of, s }) : t("generate.peek.extended", { of: after.of, s });
};
const doneWhere = (peek: Extract<Peek, { type: "done" }>): string => {
  const after = peek.item.after;
  const moved = after?.moved ? taskWords(after.moved, after.movedMsg) : undefined;
  if (peek.placedAt === undefined) return moved ? t("generate.peek.movedInMedia", { moved }) : t("generate.row.inMedia");
  if (!after) return t("generate.peek.placedAt", { at: mmss(peek.placedAt) });
  return moved ? t("generate.peek.movedOverlay", { moved, at: mmss(peek.placedAt) }) : t("generate.peek.placedAfter", { at: mmss(peek.placedAt) });
};

/** Beside the closed button: a new card to look at, or a version that was just made — placed: undo it or see it on the
 * timeline; not placed: find it among the media. */
function PeekCard({ projectId, peek, card, pays, onOpen, onClose }: { projectId: string; peek: Peek; card?: WaitingCard; pays: boolean; onOpen: () => void; onClose: () => void }) {
  const toast = useEditor((s) => s.toast);
  const [busy, setBusy] = useState(false);
  const confirm = useConfirmAll(projectId);
  if (peek.type === "talk") {
    return (
      <div className={`gen-peek ${peek.tone === "done" ? "done" : ""}`} role="status">
        <span className="gen-peek-icon">{peek.tone === "new" ? <Coin size={16} /> : peek.tone === "done" ? <I.check size={16} /> : <I.close size={16} />}</span>
        <div className="gen-peek-main"><b>{peek.title}</b><span>{peek.meta}</span></div>
        <div className="gen-peek-acts">
          {peek.tone === "done" && peek.assetIds.length > 0 && <button type="button" className="btn sm" data-tip={t("generate.locate.onTimeline")} onClick={() => { onClose(); showOnTimeline(peek.assetIds); }}><I.target size={12} />{t("generate.locate.go")}</button>}
          <button type="button" className={`btn sm ${peek.tone === "new" ? "primary" : "ghost"}`} onClick={onOpen}>{t("generate.ref.view")}</button>
          {peek.tone === "new" && <button type="button" className="btn sm ghost" onClick={onClose}>{t("generate.peek.later")}</button>}
        </div>
      </div>
    );
  }
  if (peek.type === "new") {
    const money = card ? (card.yuan ? yuanText(card.total) : cost(card.total)) : null;
    // confirmed right here when the card can be (priced, under the per-card limit) and this is the window
    const direct = card && !card.blocked && pays ? card : null;
    return (
      <div className="gen-peek" role="status">
        <span className="gen-peek-icon">{peek.voice ? <I.volume size={16} /> : <DockGlyph size={16} />}</span>
        <div className="gen-peek-main"><span>{peek.voice ? t("generate.peek.newVoiceCard") : t("generate.peek.newCard")} · {peek.meta}</span><b data-user-content="" title={peek.title}>{peek.title}</b></div>
        {money && <span className="gen-peek-price">{money}</span>}
        <div className="gen-peek-acts">
          <button type="button" className="btn sm ghost" onClick={onClose}>{t("generate.peek.later")}</button>
          <button type="button" className={`btn sm ${direct ? "" : "primary"}`} onClick={onOpen}>{t("generate.ref.view")}</button>
          {direct && <button type="button" className="btn sm primary" disabled={confirm.busy} onClick={() => void confirm.run([direct]).then((r) => (r.stopped ? onOpen() : onClose()))}>{confirm.busy && <i className="spin" />}{t("generate.act.approve")} {money}</button>}
        </div>
      </div>
    );
  }
  return (
    <div className="gen-peek done" role="status">
      <Thumb projectId={projectId} kind={peek.kind} {...(peek.assetId ? { assetId: peek.assetId } : {})} />
      <div className="gen-peek-main"><b>{doneTitle(peek)}</b><span>{doneWhere(peek)}</span></div>
      <div className="gen-peek-acts">
        {peek.placedAt !== undefined ? (
          <>
            <button type="button" className="btn sm" disabled={busy} onClick={() => { setBusy(true); void takeBack(projectId, peek.takeId).then(onClose, (e: unknown) => { setBusy(false); toast({ tone: "error", text: errText(e) }); }); }}>{busy ? <i className="spin" /> : <I.undo size={12} />}{t("generate.act.undo")}</button>
            {peek.assetId && <button type="button" className="btn sm ghost" data-tip={t("generate.locate.onTimeline")} onClick={() => { onClose(); showOnTimeline([peek.assetId!]); }}><I.target size={12} />{t("generate.locate.go")}</button>}
          </>
        ) : (
          <>
            {peek.assetId && <button type="button" className="btn sm" data-tip={t("generate.locate.inMedia")} onClick={() => { onClose(); showInMedia([peek.assetId!]); }}><I.target size={12} />{t("generate.locate.go")}</button>}
            <button type="button" className="btn sm ghost" onClick={onOpen}>{t("generate.peek.look")}</button>
          </>
        )}
      </div>
    </div>
  );
}

/** Several new cards at once: one notice, what they cost together, and one confirm for those that can go together. */
function NewCardsPeek({ projectId, peeks, cards, pays, onOpen, onClose }: { projectId: string; peeks: Array<Extract<Peek, { type: "new" }>>; cards: WaitingCard[]; pays: boolean; onOpen: () => void; onClose: () => void }) {
  const confirm = useConfirmAll(projectId);
  const open = cards.filter((c) => !c.blocked);
  return (
    <div className="gen-peek" role="status">
      <span className="gen-peek-icon"><DockGlyph size={16} /></span>
      <div className="gen-peek-main"><span>{t("generate.peek.newCards", { n: peeks.length })}</span><b data-user-content="" title={peeks.map((p) => p.title).join(" · ")}>{peeks.map((p) => p.title).join(" · ")}</b></div>
      {open.length > 0 && <span className="gen-peek-price">{sumText(sumOf(open))}</span>}
      <div className="gen-peek-acts">
        <button type="button" className="btn sm ghost" onClick={onClose}>{t("generate.peek.later")}</button>
        <button type="button" className={`btn sm ${open.length && pays ? "" : "primary"}`} onClick={onOpen}>{t("generate.ref.view")}</button>
        {open.length > 0 && pays && <button type="button" className="btn sm primary" disabled={confirm.busy} onClick={() => void confirm.run(open).then((r) => (r.stopped ? onOpen() : onClose()))}>{confirm.busy && <i className="spin" />}{open.length === cards.length ? t("generate.all.confirm") : t("generate.all.confirmSome", { n: open.length })}</button>}
      </div>
    </div>
  );
}
