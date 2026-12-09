import { t as tr } from "../../core/i18n/index.ts";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { I } from "../components/icons.tsx";
import { api, type ChatMessage, type ModelList, type QueuedMessage, type Settings } from "../lib/api.ts";
import { durationChange } from "../../core/diff.ts";
import { ago, errText } from "../lib/format.ts";
import { ContextMenu } from "../components/ContextMenu.tsx";
import { useEditor } from "../lib/store.ts";
import { READ_ONLY_STOP, tipOr } from "../lib/read-only.ts";
import { AgentModelPicker } from "./AgentModelPicker.tsx";
import { RuntimeWarn } from "./RuntimeWarn.tsx";
import { sendBlock } from "./chat-send.ts";
import { useRuntimes } from "../lib/runtimes.ts";
import { AttachTray, MessageAttachments, useAttachments, useChatDrop } from "./ChatAttachments.tsx";
import { autoStage, defaultFlow, projectFlow, saveFlow, SETTINGS_EVENT, type ChatAccess, type ChatFlow } from "../lib/auto-flow.ts";
import { foldList } from "../lib/project-info.ts";
import { ChatActivity, TurnDone, askNotifyPermission, useDoneNotice } from "./ChatActivity.tsx";
import { ModelDownloadCard } from "./ModelDownloadCard.tsx";
import { ChatIntro, HandoffCard, HandoffDivider, PlanCard, SampleCard, ToolRow, flowStage, useHandoffOpener } from "./ChatCards.tsx";
import { ChangeReview } from "./ChangeReview.tsx";
import { ChatModeBar } from "./ChatModeBar.tsx";
import { GenerationRef } from "../generate/GenerationRef.tsx";
import { SkillMention } from "../skills/SkillMention.tsx";
import { SkillCards, SkillTrail } from "../skills/SkillChatCards.tsx";
import { Markdown } from "./Markdown.tsx";
import { useChatScroll } from "./useChatScroll.ts";
import { useChosenAnswer } from "../storyboard/chat.ts";
import { clipWidth } from "../lib/chat-text.ts";
import { ChatStatus } from "./ChatStatus.tsx";
import "./chat-steps.css";

/** A change's summary 「延长 19秒 · 涉及画中画 · 导入素材 1 个」 in parts that each stay whole: the line breaks between them, not inside 「1 个」. */
function summaryParts(summary: string) {
  return summary.split(" · ").map((part, i) => <Fragment key={i}>{i > 0 && " · "}<span>{part}</span></Fragment>);
}

function ChangeCard({ m, onUndoTurn }: { m: ChatMessage; onUndoTurn: (turnId: string) => void }) {
  const changes = m.changes!;
  const [open, setOpen] = useState(false);
  const { shown, hidden, foldable } = foldList(changes, open);
  const first = changes.find((c) => c.before !== undefined);
  const last = [...changes].reverse().find((c) => c.after !== undefined);
  const total = first && last ? durationChange(first.before!, last.after!) : "";
  return (
    <div className="change-card">
      <div className="change-head"><I.sparkle size={13} />{tr("editor.chat.change.head", { n: changes.length })}<SkillTrail m={m} inline /></div>
      {total && <div className="change-total">{tr("editor.chat.change.duration", { total })}</div>}
      <ul>{shown.map((c, i) => <li key={i}><span>{c.label}</span><em>{summaryParts(c.summary)}</em>{c.reason && <em data-user-content>{c.reason}</em>}</li>)}</ul>
      {foldable && (
        <button className="change-more" aria-expanded={open} onClick={() => setOpen(!open)} title={open ? tr("editor.chat.change.collapseTip") : tr("editor.chat.change.expandTip")}>
          {open ? tr("editor.chat.fold") : tr("editor.chat.change.more", { n: hidden })}<I.back size={11} className="change-chev" />
        </button>
      )}
      {!m.pending && m.turnId && <button className="btn sm ghost" onClick={() => onUndoTurn(m.turnId!)}><I.undo size={13} />{tr("editor.chat.undoTurn")}</button>}
    </div>
  );
}

/** The AI marks its favourite option by starting the hint with 「推荐：」 (src/server/agent-prompt.ts); the option has no field of its own, so the prefix is read in either language. */
const RECOMMENDED = /^(?:推荐|Recommended)[：:\s·]*/i;

/**
 * Options the AI offered (one question at a time); clicking one answers. Only the latest, unanswered set is live.
 * Answered (here, or by a click in the 分镜 view that says the same words in the chat), it folds into one line with
 * what was picked (在哪边选都算选了，对话里的卡标成已选并收起); a click unfolds it.
 * A card asking which direction to take is answered once the 分镜 has one picked, whoever picked it: older projects kept
 * that card open long after, and clicking it again must not rewrite the storyboard.
 */
function Choices({ m, live, answer, onAnswer, onDraft }: { m: ChatMessage; live: boolean; answer?: string; onAnswer: (text: string) => void; onDraft: (text: string) => void }) {
  const c = m.choices!;
  const [picked, setPicked] = useState<string[]>([]);
  const [unfolded, setUnfolded] = useState(false);
  const decided = useChosenAnswer(c.options.map((o) => o.label));
  const said = answer ?? decided;
  const open = live && decided === undefined;
  const toggle = (label: string) => setPicked((p) => (p.includes(label) ? p.filter((x) => x !== label) : [...p, label]));
  const answered = !open && said !== undefined;
  if (answered && !unfolded) {
    const hit = c.options.filter((o) => said.includes(o.label)).map((o) => o.label);
    return (
      <button type="button" className="choices-done" onClick={() => setUnfolded(true)} title={tr("editor.chat.choices.expandTip")}>
        <I.check size={13} /><span>{c.question}</span><b>{hit.length ? tr("editor.chat.choices.picked", { names: hit }) : tr("editor.chat.choices.said")}</b>
      </button>
    );
  }
  return (
    <div className={`choices ui-ai-made ${open ? "live" : ""}`}>
      <div className="flow-kicker"><span className="flow-num">1</span>{c.multi ? tr("editor.chat.choices.multi") : tr("editor.chat.choices.single")}</div>
      <div className="choices-q">{c.question}</div>
      <div className="choices-list">
        {c.options.map((o, i) => {
          const chosen = said ? said.includes(o.label) : picked.includes(o.label);
          const rec = i === 0 && Boolean(o.hint && RECOMMENDED.test(o.hint));
          const hint = o.hint?.replace(RECOMMENDED, "");
          return (
            <button key={o.label} className={`choice ui-pick ${chosen ? "on" : ""} ${rec ? "rec" : ""}`} disabled={!open} onClick={() => (c.multi ? toggle(o.label) : onAnswer(o.label))} title={hint ? tr("editor.chat.choices.optionTip", { label: o.label, hint }) : o.label}>
              <b>{o.label}{rec && <em className="rec-badge">{tr("editor.chat.choices.recommended")}</em>}</b>{hint && <span>{hint}</span>}
            </button>
          );
        })}
      </div>
      {open && (
        <div className="choices-foot">
          {c.multi && <button className="btn sm primary" disabled={!picked.length} onClick={() => onAnswer(tr("editor.chat.choices.joined", { names: picked }))}>{tr("editor.chat.choices.confirm", { n: picked.length })}</button>}
          <button className="btn sm ghost" onClick={() => onDraft("")} title={tr("editor.chat.choices.noneTip")}>{tr("editor.chat.choices.none")}</button>
        </div>
      )}
      {answered && <button className="btn sm ghost" onClick={() => setUnfolded(false)}>{tr("editor.chat.fold")}</button>}
    </div>
  );
}

interface MessageProps { projectId: string; m: ChatMessage; onStop: () => void; onUndoTurn: (turnId: string) => void; live: boolean; answer?: string; onAnswer: (text: string) => void; onDraft: (text: string) => void }

function Message({ projectId, m, onStop, onUndoTurn, live, answer, onAnswer, onDraft }: MessageProps) {
  if (m.role === "user") {
    return (
      <div className={`msg user ${m.flow === "auto" ? "auto" : ""}`}>
        {m.flow === "auto" && <span className="msg-flow" title={tr("editor.chat.flow.autoSentTip")}><I.bolt size={10} />{tr("editor.chat.flow.auto")}</span>}
        {m.attachments?.length ? <MessageAttachments projectId={projectId} list={m.attachments} /> : null}{m.text && <Markdown text={m.text} content />}
      </div>
    );
  }
  if (m.handoff?.direction === "in") return <HandoffDivider handoff={m.handoff} />;
  return (
    <div className={`msg ${m.role === "error" ? "err" : "ai"}`}>
      <SkillTrail m={m} />
      <ToolRow tools={m.tools ?? []} pending={m.pending} />
      {m.text && <Markdown text={m.text} content={m.role !== "error"} />}
      {m.review?.items.length ? <ChangeReview m={m} onUndoTurn={onUndoTurn} /> : (m.changes?.length ?? 0) > 0 && <ChangeCard m={m} onUndoTurn={onUndoTurn} />}
      {m.choices && <Choices m={m} live={live && !m.plan && !m.sample} answer={answer} onAnswer={onAnswer} onDraft={onDraft} />}
      {/* in 一镜到底 the plan and samples are the AI's own record: it already went on, nothing waits for a click */}
      {m.plan && <PlanCard m={m} live={live && !m.sample && m.flow !== "auto"} answer={answer} onSend={onAnswer} onDraft={onDraft} />}
      {m.sample && <SampleCard m={m} live={live && m.flow !== "auto"} answer={answer} onSend={onAnswer} onDraft={onDraft} />}
      {m.download && <ModelDownloadCard m={m} live={live} answer={answer} onSend={onAnswer} />}
      {/* paid generation: one line here; deciding and following it happen in the dock in the editor's corner */}
      {m.generation && <GenerationRef projectId={projectId} planId={m.generation.planId} />}
      <SkillCards m={m} />
      {m.handoff?.direction === "out" && <HandoffCard handoff={m.handoff} />}
      {(m.pending || live) && <ChatStatus m={m} live={live} onStop={onStop} />}
      <TurnDone m={m} />
    </div>
  );
}

/**
 * Messages sent while the AI was busy. They go out one by one when each turn ends; 插队 interrupts the running
 * turn and sends that one first. After 停止 (or a failed turn) the queue waits until the user sends.
 */
function ChatQueue({ projectId, running, onEdit }: { projectId: string; running: boolean; onEdit: (q: QueuedMessage) => void }) {
  const queue = useEditor((s) => s.chatQueue);
  const toast = useEditor((s) => s.toast);
  if (!queue.length) return null;
  const act = (fn: () => Promise<unknown>) => { fn().catch((e) => toast({ tone: "error", text: errText(e) })); };
  return (
    <section className="chat-queue" aria-label={tr("editor.chat.queue.label")}>
      <div className="chat-queue-head">
        <span className="dot" aria-hidden="true" />
        <b>{running ? tr("editor.chat.queue.waiting", { n: queue.length }) : tr("editor.chat.queue.pending", { n: queue.length })}</b>
        <span>{running ? tr("editor.chat.queue.runningNote") : tr("editor.chat.queue.pausedNote")}</span>
      </div>
      <ol>
        {queue.map((q, i) => (
          <li key={q.id} className={q.interrupt ? "next" : ""}>
            <span className="chat-queue-n">{q.interrupt ? tr("editor.chat.queue.cutInBadge") : i + 1}</span>
            <p title={q.text}>{q.attachments?.length ? <span className="chat-queue-files"><I.clip size={11} />{q.attachments.length}</span> : null}{q.text || tr("editor.chat.queue.attachmentOnly")}</p>
            <span className="chat-queue-acts">
              <button className="btn sm ghost" title={running ? tr("editor.chat.queue.interruptTip") : tr("editor.chat.queue.sendNowTip")} onClick={() => act(() => api.queueNow(projectId, q.id))}>{running ? <><I.bolt size={12} />{tr("editor.chat.queue.cutIn")}</> : <><I.send size={12} />{tr("editor.chat.send")}</>}</button>
              <button className="icon-btn ghost" aria-label={tr("editor.chat.queue.edit")} title={tr("editor.chat.queue.editTip")} onClick={() => act(async () => { await api.queueRemove(projectId, q.id); onEdit(q); })}><I.text size={13} /></button>
              <button className="icon-btn ghost" aria-label={tr("editor.chat.queue.remove")} title={tr("editor.chat.queue.removeTip")} onClick={() => act(() => api.queueRemove(projectId, q.id))}><I.close size={13} /></button>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

interface ChatPanelProps { seed: string | null; onSeedUsed: () => void; layout: "top" | "full"; onToggleLayout: () => void; onCollapse: () => void }

export function ChatPanel({ seed, onSeedUsed, layout, onToggleLayout, onCollapse }: ChatPanelProps) {
  const project = useEditor((s) => s.project)!;
  const readOnly = useEditor((s) => s.readOnly);
  const chat = useEditor((s) => s.chat);
  const running = useEditor((s) => s.chatRunning);
  const selection = useEditor((s) => s.selection);
  const tsel = useEditor((s) => s.transcriptSelection);
  const toast = useEditor((s) => s.toast);
  const [text, setText] = useState("");
  const [agent, setAgent] = useState<"codex" | "claude">("codex");
  // kept current: a login made in a terminal afterwards shows here without a reload (src/web/lib/runtimes.ts)
  const { runtimes, recheck } = useRuntimes(agent);
  const [models, setModels] = useState<ModelList | null>(null);
  const [model, setModel] = useState<Record<"codex" | "claude", string>>({ codex: "", claude: "" });
  const [historyMenu, setHistoryMenu] = useState<{ x: number; y: number; items: Array<{ id: string; title: string; at: string; count: number; current?: boolean }> } | null>(null);
  // this project's last choice, else the editor default from the settings (filled in below)
  const [flow, setFlow] = useState<ChatFlow>(() => projectFlow(project.id) ?? "guided");
  const pickFlow = (f: ChatFlow) => { setFlow(f); saveFlow(project.id, f); };
  // the permission level is an app setting (every workbench reads it); the lock here changes it for all
  const [access, setAccess] = useState<ChatAccess>("open");
  const pickAccess = async (v: ChatAccess) => {
    setAccess(v);
    try {
      const s = await api.saveSettings({ aiAccess: v });
      dispatchEvent(new CustomEvent(SETTINGS_EVENT, { detail: s }));
      toast({ tone: "info", text: v === "open" ? tr("editor.chat.access.openToast") : tr("editor.chat.access.limitedToast") });
    } catch (e) { toast({ tone: "error", text: errText(e) }); }
  };
  useEffect(() => {
    const apply = (s: Settings) => { setAccess(s.aiAccess ?? "open"); if (!projectFlow(project.id)) setFlow(defaultFlow(s)); };
    setFlow(projectFlow(project.id) ?? "guided");
    api.settings().then(apply).catch(() => {});
    const onChange = (e: Event) => apply((e as CustomEvent<Settings>).detail);
    addEventListener(SETTINGS_EVENT, onChange);
    return () => removeEventListener(SETTINGS_EVENT, onChange);
  }, [project.id]);
  const scroll = useChatScroll(chat, running, project.id);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const files = useAttachments(project.id, useCallback((text: string) => toast({ tone: "error", text }), [toast]));
  const drop = useChatDrop(files.add);

  useEffect(() => {
    api.settings().then((s) => { setAgent(s.agent); setModel({ codex: s.codexModel ?? "", claude: s.claudeModel ?? "" }); }).catch(() => {});
    api.models().then(setModels).catch(() => {});
  }, []);
  // a failed turn may be a login that ran out after the last check: look again, so the card above the input says so
  const lastFailed = chat.at(-1)?.role === "error" ? chat.at(-1)!.id : null;
  useEffect(() => { if (lastFailed) void recheck(); }, [lastFailed, recheck]);

  // ⌘L
  useEffect(() => {
    const focus = () => inputRef.current?.focus();
    addEventListener("aicut:focus-chat", focus);
    return () => removeEventListener("aicut:focus-chat", focus);
  }, []);

  useEffect(() => {
    if (!seed) return;
    setText((t) => (t ? `${t} ${seed}` : `${seed} `));
    onSeedUsed();
    inputRef.current?.focus();
  }, [seed, onSeedUsed]);


  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(180, el.scrollHeight)}px`;
  }, [text]);

  const rt = runtimes?.find((r) => r.id === agent);
  const ready = rt?.installed && rt.loggedIn;

  /** While the AI works, a message waits in the queue; "now" interrupts the running turn and goes first. */
  const send = async (raw = text, mode: "auto" | "now" = "auto") => {
    const msg = raw.trim();
    // Enter and the starters go by the button's rule: a read-only project says why instead (the button is greyed)
    const block = sendBlock({ readOnly: Boolean(readOnly), attaching: files.busy, empty: !msg && !files.ready.length, running, ready: Boolean(ready) });
    if (block === "readOnly") { toast({ tone: "info", text: READ_ONLY_STOP }); return; }
    if (block === "attaching") { toast({ tone: "info", text: tr("editor.chat.attachBusy") }); return; }
    // the AI cannot be used: the card above the input says why; the words stay, and a check now may find a login made since
    if (block === "unavailable") { void recheck(); return; }
    if (block) return;
    setText("");
    scroll.toBottom();
    const sent = files.take();
    askNotifyPermission();
    try { await api.send(project.id, msg, agent, model[agent] || undefined, mode, sent.map((f) => f.att!.id), { flow, ...(flow === "auto" ? { source: "web" as const } : {}) }); } catch (e) { toast({ tone: "error", text: errText(e) }); setText(msg); files.restore(sent); }
  };
  const blocked = sendBlock({ readOnly: Boolean(readOnly), attaching: files.busy, empty: !(text.trim() || files.ready.length), running, ready: Boolean(ready) }) !== null;

  const openHistory = async (e: React.MouseEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    try { setHistoryMenu({ x: r.left - 8, y: r.bottom + 4, items: await api.chatArchived(project.id) }); } catch (err) { toast({ tone: "error", text: errText(err) }); }
  };

  const restore = async (chatId: string) => {
    try {
      const r = await api.chatRestore(project.id, chatId);
      useEditor.setState({ chat: r.messages });
    } catch (e) { toast({ tone: "error", text: errText(e) }); }
  };

  const draft = (prefix: string) => {
    setText(prefix);
    requestAnimationFrame(() => { const el = inputRef.current; if (el) { el.focus(); el.setSelectionRange(prefix.length, prefix.length); } });
  };
  // words from the generation dock (src/web/generate/chat.ts), marked as handled: aicut:chat-send goes to the AI as a
  // message of its own (the box and its files stay as they are); aicut:chat-draft is added after what the box holds
  const outside = useRef({ project, agent, model, flow, toast });
  outside.current = { project, agent, model, flow, toast };
  useEffect(() => {
    const onSend = (e: Event) => {
      e.preventDefault();
      const { project, agent, model, flow, toast } = outside.current;
      api.send(project.id, (e as CustomEvent<string>).detail, agent, model[agent] || undefined, "auto", [], { flow, ...(flow === "auto" ? { source: "web" as const } : {}) })
        .catch((err: unknown) => toast({ tone: "error", text: errText(err) }));
    };
    const onDraft = (e: Event) => {
      e.preventDefault();
      const words = (e as CustomEvent<string>).detail;
      setText((t) => (t.trim() ? `${t.trimEnd()}\n${words}` : words));
      requestAnimationFrame(() => { const el = inputRef.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
    };
    addEventListener("aicut:chat-send", onSend);
    addEventListener("aicut:chat-draft", onDraft);
    return () => { removeEventListener("aicut:chat-send", onSend); removeEventListener("aicut:chat-draft", onDraft); };
  }, []);
  const stage = flowStage(chat);
  // 逐步确认 progress only while it is live: the AI is working, or its last reply waits for the user's answer
  const lastReply = [...chat].reverse().find((m) => m.role !== "user");
  const awaiting = Boolean(lastReply && lastReply.flow !== "auto" && (lastReply.choices || lastReply.plan || lastReply.sample));
  const guidedStage = running || awaiting ? stage : 0;
  const auto = autoStage(chat);
  useDoneNotice(project.name, chat);
  useHandoffOpener(chat);

  const undoTurn = async (turnId: string) => {
    try { await api.undo(project.id, turnId); toast({ tone: "info", text: tr("editor.chat.undone") }); } catch (e) { toast({ tone: "error", text: errText(e) }); }
  };

  // the selected words are the user's own text: they stay as they are in any language
  const contextChips = [
    ...(selection.length ? [{ label: tr("editor.chat.ctx.selected", { n: selection.length }), user: false }] : []),
    ...(tsel ? [{ label: tr("editor.chat.ctx.text", clipWidth(tsel.text, 24)), user: true }] : []),
  ];

  return (
    <aside className={`chat ${drop.over ? "dropping" : ""}`} aria-label={tr("editor.chat.label")} {...drop.props}>
      {drop.over && <div className="chat-drop" aria-hidden="true"><I.clip size={22} /><b>{tr("editor.chat.drop.title")}</b><span>{tr("editor.chat.drop.hint")}</span></div>}
      <header className="chat-head">
        <div className="chat-title">
          <I.sparkle size={14} />
          <span>{tr("editor.chat.title")}</span>
        </div>
        <button className="icon-btn ghost" aria-label={tr("editor.chat.history")} title={tr("editor.chat.historyTip")} onClick={(e) => void openHistory(e)}><I.chats size={16} /></button>
        <button className={`icon-btn ghost ${layout === "full" ? "on" : ""}`} aria-pressed={layout === "full"} aria-label={layout === "full" ? tr("editor.chat.layout.topLabel") : tr("editor.chat.layout.fullLabel")} title={layout === "full" ? tr("editor.chat.layout.topTip") : tr("editor.chat.layout.fullTip")} onClick={onToggleLayout}>
          <I.sidebar size={16} />
        </button>
        {chat.length > 0 && <button className="icon-btn ghost" aria-label={tr("editor.chat.new")} title={tr("editor.chat.newTip")} onClick={() => void api.clearChat(project.id).then(() => useEditor.setState({ chat: [] }))}><I.plus /></button>}
        <button className="icon-btn ghost" aria-label={tr("editor.chat.panel.collapse")} title={tr("editor.chat.panel.collapse")} onClick={onCollapse}><I.back size={16} /></button>
      </header>
      {historyMenu && (
        <ContextMenu x={historyMenu.x} y={historyMenu.y} onClose={() => setHistoryMenu(null)}
          items={historyMenu.items.length ? historyMenu.items.map((h) => ({
            label: h.current ? tr("editor.chat.history.current", { title: h.title }) : h.title,
            hint: tr("editor.chat.history.meta", { ago: ago(h.at), n: h.count }),
            icon: h.current ? <I.check size={14} /> : <I.chats size={14} />,
            onSelect: () => { if (!h.current) void restore(h.id); },
          })) : [{ label: tr("editor.chat.history.empty"), disabled: true, onSelect: () => {} }]} />
      )}

      <div className="chat-list" ref={scroll.ref}>
        <ChatModeBar flow={flow} access={access} onFlow={pickFlow} onAccess={(v) => void pickAccess(v)} running={running} guidedStage={guidedStage} auto={auto} />
        {chat.length === 0 ? <ChatIntro ready={Boolean(ready)} running={running} flow={flow} onSend={(t) => void send(t)} /> : chat.map((m, i) => (
          <Message key={m.id} projectId={project.id} m={m} onStop={() => void api.stop(project.id)} onUndoTurn={(t) => void undoTurn(t)}
            live={!m.pending && !running && i === chat.length - 1}
            answer={chat[i + 1]?.role === "user" ? chat[i + 1]!.text : undefined}
            onAnswer={(text) => void send(text)} onDraft={draft} />
        ))}
        {scroll.notice && (
          <button className={`chat-jump ${scroll.notice}`} onClick={scroll.toBottom}>
            {scroll.notice === "done" ? <I.check size={13} /> : <I.back size={13} className="down" />}
            {scroll.notice === "done" ? tr("editor.chat.jump.done") : tr("editor.chat.jump.new")}
          </button>
        )}
      </div>

      {runtimes && !ready && <RuntimeWarn name={rt?.name ?? "AI"} detail={rt?.detail ?? tr("editor.chat.warn.detect")} onRecheck={() => recheck({ retry: true })} />}

      <ChatActivity running={running} replied={chat.at(-1)?.role === "assistant"} />
      <ChatQueue projectId={project.id} running={running} onEdit={(q) => { setText((cur) => (cur.trim() ? `${cur}\n${q.text}` : q.text)); if (q.attachments?.length) files.restoreSent(q.attachments); inputRef.current?.focus(); }} />

      <div className={`composer ${flow === "auto" ? "auto" : ""}`}>
        {contextChips.length > 0 && <div className="ctx">{contextChips.map((c) => <span key={c.label} className="chip" {...(c.user ? { "data-user-content": true } : {})}>{c.label}</span>)}</div>}
        <AttachTray projectId={project.id} items={files.items} onRemove={files.remove} />
        <SkillMention projectId={project.id} input={inputRef} text={text} setText={setText} />
        <textarea
          ref={inputRef}
          rows={1}
          value={text}
          placeholder={running ? tr("editor.chat.placeholder.running") : flow === "auto" ? tr("editor.chat.placeholder.auto") : awaiting ? tr("editor.chat.placeholder.awaiting") : tr("editor.chat.placeholder.default")}
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            const pasted = Array.from(e.clipboardData.files);
            if (pasted.length) { e.preventDefault(); files.add(pasted); }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send(text, running && (e.metaKey || e.ctrlKey) ? "now" : "auto");
            }
          }}
          aria-label={tr("editor.chat.inputLabel")}
        />
        <div className="composer-foot">
          <input ref={fileRef} type="file" multiple hidden onChange={(e) => { files.add(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
          <span className="composer-tools">
          <button className="icon-btn ghost attach-btn" aria-label={tr("editor.chat.attach")} title={tr("editor.chat.attachTip")} onClick={() => fileRef.current?.click()}><I.clip size={16} /></button>
          <AgentModelPicker agent={agent} model={model} models={models} runtimes={runtimes} onPick={(a, m) => {
            setAgent(a);
            setModel((prev) => ({ ...prev, [a]: m }));
            void api.saveSettings({ agent: a, ...(a === "codex" ? { codexModel: m || undefined } : { claudeModel: m || undefined }) });
          }} />
          </span>
          <button className="btn sm primary" disabled={blocked} title={readOnly ? tipOr(readOnly, tr("editor.chat.send"), "") : running ? tr("editor.chat.sendTip.running") : flow === "auto" ? tr("editor.chat.sendTip.auto") : tr("editor.chat.sendTip.default")} onClick={() => void send()}>{flow === "auto" && !running ? <><I.bolt size={14} />{tr("editor.chat.start")}</> : <><I.send size={14} />{tr("editor.chat.send")}</>}</button>
        </div>
      </div>
    </aside>
  );
}
