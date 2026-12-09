import { useEffect, useRef, useState } from "react";
import { visibleChatStep } from "../../core/chat-steps.ts";
import { t } from "../../core/i18n/index.ts";
import { chat as enChat } from "../../core/i18n/en/editor/chat.ts";
import { chat as zhChat } from "../../core/i18n/zh/editor/chat.ts";
import { sceneById } from "../../core/scenes.ts";
import { I } from "../components/icons.tsx";
import { ProgressLine } from "../components/ProgressLine.tsx";
import { VideoPopover } from "../components/MediaPreview.tsx";
import type { ChatMessage, ToolCall } from "../lib/api.ts";
import { scenePrompt } from "../lib/ask.ts";
import { tc } from "../lib/format.ts";
import { AUTO_STARTERS, type ChatFlow } from "../lib/auto-flow.ts";
import { runningChatStep, stepLabel } from "../lib/chat-status.ts";
import { useEditor } from "../lib/store.ts";
import { ScenePreview } from "../scenes/ScenePreview.tsx";
import { StepTimeChip, useStepMarks } from "./ChatTimeChip.tsx";

/**
 * Cards of the step-by-step AI flow: ① questions (offer_choices) → ② plan to confirm (confirm_plan) →
 * ③ a few-second sample to approve (make_sample) → ④ the full job.
 */

export const APPROVE_PLAN = t("editor.chat.plan.approve");
export const APPROVE_SAMPLE = t("editor.chat.sample.approve");
/** The user's reply opens with one of these words; a chat kept from the other interface language still counts. */
const startsWithApproval = (text: string, key: "chat.plan.approve" | "chat.sample.ok"): boolean => [zhChat[key], enChat[key]].some((w) => text.startsWith(w));
export const OPEN_SCENES_EVENT = "aicut:open-scenes";

interface CardProps {
  m: ChatMessage;
  /** the latest card of the conversation that has not been answered yet */
  live: boolean;
  /** the user's reply right after this message */
  answer?: string;
  onSend: (text: string) => void;
  onDraft: (text: string) => void;
}

export function PlanCard({ m, live, answer, onSend, onDraft }: CardProps) {
  const plan = m.plan!;
  const confirmed = answer !== undefined && startsWithApproval(answer, "chat.plan.approve");
  return (
    <div className={`plan-card ${live ? "live" : ""}`}>
      <div className="flow-kicker"><span className="flow-num">2</span>{t("editor.chat.plan.title")}<em>{plan.next === "sample" ? t("editor.chat.plan.nextSample") : t("editor.chat.plan.nextGo")}</em></div>
      <h4>{plan.title}</h4>
      {plan.summary && <p className="plan-summary">{plan.summary}</p>}
      <dl className="plan-items">
        {plan.items.map((x) => <div key={x.label}><dt>{x.label}</dt><dd>{x.value}</dd></div>)}
      </dl>
      {live ? (
        <div className="flow-actions">
          <button className="btn sm primary" onClick={() => onSend(plan.next === "sample" ? t("editor.chat.plan.approveSample") : t("editor.chat.plan.approveGo"))} title={t("editor.chat.plan.confirmTip")}>
            <I.check size={13} />{plan.next === "sample" ? t("editor.chat.plan.confirmSample") : t("editor.chat.plan.confirmGo")}
          </button>
          <button className="btn sm ghost" onClick={() => onDraft(t("editor.chat.plan.editDraft"))} title={t("editor.chat.plan.editTip")}>{t("editor.chat.plan.edit")}</button>
        </div>
      ) : answer ? (
        <div className={`flow-answer ${confirmed ? "ok" : ""}`} data-user-content title={answer}>{confirmed ? <I.check size={12} /> : <I.text size={12} />}<span className="flow-answer-text">{answer}</span></div>
      ) : null}
    </div>
  );
}

export function SampleCard({ m, live, answer, onSend, onDraft }: CardProps) {
  const sample = m.sample!;
  const job = useEditor((s) => (sample.jobId ? s.jobs[sample.jobId] : undefined));
  const [big, setBig] = useState(false);
  const range = `${tc(sample.start * 1e6).slice(0, 5)}–${tc((sample.start + sample.seconds) * 1e6).slice(0, 5)}`;
  const approved = answer !== undefined && startsWithApproval(answer, "chat.sample.ok");
  const ratio = sample.width && sample.height ? sample.width / sample.height : 16 / 9;
  return (
    <div className={`sample-card ${live ? "live" : ""}`}>
      <div className="flow-kicker"><span className="flow-num">3</span>{t("editor.chat.sample.title")}<em>{t("editor.chat.sample.kicker", { range, n: sample.seconds })}</em></div>
      {sample.note && <p className="sample-note">{sample.note}</p>}
      {sample.status === "rendering" ? (
        <div className="sample-stage loading" style={{ aspectRatio: String(ratio) }}>
          <i className="spin" />
          <span>{job?.message ?? t("editor.chat.sample.making")} {job ? `${Math.round(job.progress * 100)}%` : ""}</span>
          <ProgressLine value={job?.progress ?? null} ai className="sample-line" />
        </div>
      ) : sample.status === "error" ? (
        <div className="sample-stage failed">
          <I.close size={18} />
          <span>{t("editor.chat.sample.failed", { error: sample.error ?? t("editor.chat.unknownError") })}</span>
          {live && <button className="btn sm" onClick={() => onSend(t("editor.chat.sample.retryAsk"))}>{t("editor.chat.retry")}</button>}
        </div>
      ) : (
        <div className="sample-stage" style={{ aspectRatio: String(ratio) }}>
          <video src={sample.url} poster={sample.poster} controls playsInline preload="metadata" />
          <button className="sample-zoom icon-btn" aria-label={t("editor.chat.sample.zoom")} title={t("editor.chat.sample.zoom")} onClick={() => setBig(true)}><I.fullscreen size={14} /></button>
        </div>
      )}
      {sample.status === "ready" && live ? (
        <div className="flow-actions">
          <button className="btn sm primary" onClick={() => onSend(APPROVE_SAMPLE)} title={t("editor.chat.sample.approveTip")}><I.check size={13} />{t("editor.chat.sample.approveBtn")}</button>
          <button className="btn sm ghost" onClick={() => onDraft(t("editor.chat.sample.redoDraft"))} title={t("editor.chat.sample.redoTip")}>{t("editor.chat.sample.redo")}</button>
        </div>
      ) : answer && sample.status === "ready" ? (
        <div className={`flow-answer ${approved ? "ok" : ""}`} data-user-content title={answer}>{approved ? <I.check size={12} /> : <I.text size={12} />}<span className="flow-answer-text">{answer}</span></div>
      ) : null}
      {big && sample.url && <VideoPopover src={sample.url} poster={sample.poster} title={t("editor.chat.sample.title")} meta={t("editor.chat.sample.meta", { range, n: sample.seconds })} onClose={() => setBig(false)} />}
    </div>
  );
}


/** Where the guided flow stands in this conversation (0 = no guided flow yet). */
export function flowStage(chat: ChatMessage[]): number {
  let stage = 0;
  chat.forEach((m, i) => {
    const next = chat[i + 1];
    // a 一镜到底 turn's plan and samples are its own record, not steps the user is taking
    if (m.flow === "auto") return;
    if (m.choices) stage = Math.max(stage, 1);
    if (m.plan) stage = Math.max(stage, next?.role === "user" && startsWithApproval(next.text, "chat.plan.approve") ? 3 : 2);
    if (m.sample) stage = Math.max(stage, next?.role === "user" && startsWithApproval(next.text, "chat.sample.ok") ? 4 : 3);
  });
  return stage;
}

const GENERAL = [t("editor.chat.starter.general1"), t("editor.chat.starter.general2"), t("editor.chat.starter.general3"), t("editor.chat.starter.general4")];

/** Empty chat: the project's scene (or a nudge to pick one) and good first requests. */
export function ChatIntro({ ready, running, flow, onSend }: { ready: boolean; running: boolean; flow: ChatFlow; onSend: (text: string) => void }) {
  const sceneId = useEditor((s) => s.meta.scene);
  const scene = sceneById(sceneId);
  const auto = flow === "auto";
  const starters = auto ? AUTO_STARTERS : scene ? [scenePrompt(scene.name), ...GENERAL.slice(0, 3)] : [scenePrompt(), ...GENERAL];
  return (
    <div className="chat-empty">
      <p className="chat-hello">{auto ? t("editor.chat.intro.helloAuto") : t("editor.chat.intro.helloGuided")}</p>
      <p className="muted small">{auto ? t("editor.chat.intro.noteAuto") : t("editor.chat.intro.noteGuided")}</p>
      {scene ? (
        <div className="chat-scene">
          <span className="chat-scene-art"><ScenePreview scene={scene} playing={false} size="mini" /></span>
          <span className="chat-scene-text"><em>{t("editor.chat.intro.currentStyle")}</em><b data-user-content>{scene.name}</b><span data-user-content>{scene.pitch}</span></span>
          <button className="icon-btn ghost" aria-label={t("editor.chat.intro.changeStyle")} title={t("editor.chat.intro.changeStyleTip")} onClick={() => dispatchEvent(new Event(OPEN_SCENES_EVENT))}><I.wand size={14} /></button>
        </div>
      ) : !auto && (
        <button className="chat-scene pick" onClick={() => dispatchEvent(new Event(OPEN_SCENES_EVENT))} title={t("editor.chat.intro.pickStyleTip")}>
          <span className="chat-scene-icon"><I.wand size={16} /></span>
          <span className="chat-scene-text"><b>{t("editor.chat.intro.pickStyle")}</b><span>{t("editor.chat.intro.pickStyleHint")}</span></span>
        </button>
      )}
      <div className="starters">
        {starters.map((s, i) => <button key={s} className={`starter ${i === 0 ? "lead" : ""}`} onClick={() => onSend(s)} disabled={!ready || running}>{i === 0 && <I.sparkle size={12} />}{s}{i === 0 && <span className="starter-tag">{t("common.recommended")}</span>}</button>)}
      </div>
    </div>
  );
}

/** web lookups show what was searched or read right on the chip */
const WEB_TOOLS = new Set(["联网搜索", "读取网页"]);

function ToolChip({ tool, firstInStatus }: { tool: ToolCall; firstInStatus?: boolean }) {
  const marks = useStepMarks(tool).slice(firstInStatus ? 1 : 0);
  const label = stepLabel(tool);
  return (
    <span className="chat-step-item">
      <span className={`tool ${tool.status}`} title={tool.summary ? t("editor.chat.labelAndNote", { label, note: tool.summary }) : label}>
        {tool.status === "running" ? <i className="spin" /> : tool.status === "error" ? "!" : <I.check size={11} />}{label}
        {tool.summary && WEB_TOOLS.has(tool.name) && <em className="tool-q">{tool.summary}</em>}
      </span>
      {marks.map((mark) => <StepTimeChip key={mark.startUs} mark={mark} />)}
    </span>
  );
}

/**
 * The tools a reply used, folded into one chip: 「用了 N 个工具」, or while working the running tool and its number.
 * Failed tools always stay visible. Click to see every step.
 */
export function ToolRow({ tools, pending }: { tools: ToolCall[]; pending?: boolean }) {
  const [open, setOpen] = useState(false);
  const visible = tools.filter(visibleChatStep);
  if (!visible.length) return null;
  const running = runningChatStep(visible);
  const inStatus = pending ? running : undefined;
  if (visible.length <= 2) {
    const chips = visible.filter((tool) => !pending || tool.status !== "running");
    return chips.length ? <div className="tool-row">{chips.map((tool) => <ToolChip key={tool.id} tool={tool} />)}</div> : null;
  }
  const errors = visible.filter((t) => t.status === "error");
  return (
    <div className={`tool-row ${open ? "open" : "folded"}`}>
      <button className={`tool tool-sum ${running ? "running" : ""}`} aria-expanded={open} onClick={() => setOpen(!open)}
        title={open ? t("editor.chat.tools.collapseTip") : t("editor.chat.tools.expandTip", { list: visible.map(stepLabel).join(" → ") })}>
        {running ? <i className="spin" /> : <I.wand size={11} />}
        {inStatus ? t("editor.chat.tools.step", { n: visible.indexOf(inStatus) + 1 }) : t("editor.chat.tools.used", { n: visible.length })}
        {errors.length > 0 && !open && <em className="tool-err-count">{t("editor.chat.tools.errors", { n: errors.length })}</em>}
        <I.back size={11} className="tool-chev" />
      </button>
      {(open ? visible : errors).map((tool) => <ToolChip key={tool.id} tool={tool} firstInStatus={tool === inStatus} />)}
    </div>
  );
}

/** Editor address of a project, keeping the page's flags (desktop shell, host surface). */
export function projectHref(projectId: string): string {
  const q = new URLSearchParams(location.search);
  q.set("project", projectId);
  q.delete("wb");
  return `${location.pathname}?${q}`;
}

/** Open a project in a new window (desktop app) or tab; false when the browser blocked it. */
export function openProjectWindow(projectId: string): boolean {
  return Boolean(window.open(projectHref(projectId), "_blank"));
}

/**
 * When a reply hands the conversation over (switch_project) while this window watches the turn, open the new
 * project once, in a new window (desktop app) or tab; if that is blocked, offer a button. Reopening an old chat
 * never opens anything by itself.
 */
export function useHandoffOpener(chat: ChatMessage[]): void {
  const toast = useEditor((s) => s.toast);
  const watching = useRef(new Set<string>());
  useEffect(() => {
    for (const m of chat) if (m.pending) watching.current.add(m.id);
    const m = chat.at(-1);
    if (!m?.handoff || m.handoff.direction !== "out" || m.pending || !watching.current.has(m.id)) return;
    watching.current.delete(m.id);
    const { projectId, name } = m.handoff;
    if (!openProjectWindow(projectId)) toast({ tone: "info", text: t("editor.chat.handoff.moved", { name }), action: { label: t("editor.chat.open"), run: () => { if (!openProjectWindow(projectId)) location.assign(projectHref(projectId)); } } });
  }, [chat, toast]);
}

/** On the reply that handed the conversation over: where it went, and a way there. */
export function HandoffCard({ handoff }: { handoff: NonNullable<ChatMessage["handoff"]> }) {
  return (
    <div className="handoff-card">
      <span className="handoff-icon"><I.send size={14} /></span>
      <span className="handoff-text">
        <b data-user-content>{t("editor.chat.handoff.moved", { name: handoff.name })}</b>
        <em data-user-content>{t("editor.chat.handoff.note", { reason: handoff.reason ?? t("editor.chat.handoff.reasonDefault") })}</em>
      </span>
      <span className="handoff-acts">
        <button className="btn sm primary" onClick={() => { if (!openProjectWindow(handoff.projectId)) location.assign(projectHref(handoff.projectId)); }} title={t("editor.chat.handoff.openTip", { name: handoff.name })}>{t("editor.chat.open")}</button>
        <button className="btn sm ghost" onClick={() => location.assign(projectHref(handoff.projectId))} title={t("editor.chat.handoff.openHereTip")}>{t("editor.chat.handoff.openHere")}</button>
      </span>
    </div>
  );
}

/** First line of a conversation that came over from another project. */
export function HandoffDivider({ handoff }: { handoff: NonNullable<ChatMessage["handoff"]> }) {
  return (
    <div className="handoff-divider" role="separator">
      <span data-user-content>{t("editor.chat.handoff.from", { name: handoff.name, reason: handoff.reason ?? "" })}</span>
      <button className="chip link" onClick={() => { if (!openProjectWindow(handoff.projectId)) location.assign(projectHref(handoff.projectId)); }} title={t("editor.chat.handoff.viewOriginalTip", { name: handoff.name })}>{t("editor.chat.handoff.viewOriginal")}</button>
    </div>
  );
}
