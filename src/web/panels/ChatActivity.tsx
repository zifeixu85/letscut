import { useEffect, useRef, useState } from "react";
import { t } from "../../core/i18n/index.ts";
import { I } from "../components/icons.tsx";
import { ProgressLine } from "../components/ProgressLine.tsx";
import type { ChatMessage, Job } from "../lib/api.ts";
import { busyJobs, spent } from "../lib/auto-flow.ts";
import { clipWidth } from "../lib/chat-text.ts";
import { useEditor, useJobPlaces } from "../lib/store.ts";

/** Work shorter than this ends quietly (a quick edit needs no notice). */
const NOTICE_AFTER_MS = 15_000;
const SHOWN = 3;
/** How long a finished job stays with its tick before it is gone (its fade is in app.css, .chat-activity li.done). */
const DONE_SHOWN_MS = 1_500;

type Row = Job & { done?: boolean };

/** The jobs shown, plus the ones that just finished: they stay a moment with a tick, so finishing is seen, not a row vanishing. */
function useRows(jobs: Job[]): Row[] {
  const all = useEditor((s) => s.jobs);
  const [finished, setFinished] = useState<Row[]>([]);
  const before = useRef<Job[]>([]);
  const timers = useRef<number[]>([]);
  useEffect(() => {
    const now = new Set(jobs.map((j) => j.id));
    const done = before.current.filter((j) => !now.has(j.id) && all[j.id]?.status === "done").map((j) => ({ ...j, progress: 1, done: true }));
    before.current = jobs;
    if (!done.length) return;
    setFinished((f) => [...f.filter((x) => !done.some((d) => d.id === x.id)), ...done]);
    const ids = new Set(done.map((d) => d.id));
    timers.current.push(window.setTimeout(() => setFinished((f) => f.filter((x) => !ids.has(x.id))), DONE_SHOWN_MS));
  }, [jobs, all]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  return [...jobs, ...finished.filter((f) => !jobs.some((j) => j.id === f.id))];
}

/**
 * Background jobs (motion graphics, voice…) shown where the user is looking: in the chat, one quiet line each above
 * the input, with a thin line for how far it is. Not what the AI is waiting on, which is on its status line, nor
 * exports, which have their card. While no AI turn runs each line starts with 「后台」, so a quiet chat is not
 * mistaken for finished work; the full sentence (and that a notice comes when it is done) is in the tooltip.
 */
export function ChatActivity({ running, replied }: { running: boolean; replied: boolean }) {
  const rows = useRows(useJobPlaces(true).chat);
  if (!rows.length) return null;
  const head = running ? t("editor.chat.activity.running") : replied ? t("editor.chat.activity.after") : t("editor.chat.activity.background");
  const about = running ? head : `${head} · ${t("editor.chat.activity.notify")}`;
  return (
    <section className="chat-activity" role="status" aria-live="polite" aria-label={about} title={about}>
      <ul>
        {rows.slice(0, SHOWN).map((j) => (
          <li key={j.id} className={j.done ? "done" : ""} title={j.message ? t("editor.chat.labelAndNote", { label: j.label, note: j.message }) : j.label}>
            {j.done ? <I.check size={11} /> : <i className="spin sm" />}
            <span className="ca-name">{!running && <small>{t("editor.chat.activity.tag")}</small>}{j.label}</span>
            <em>{j.done ? t("editor.chat.activity.done") : j.progress > 0.005 ? `${Math.round(j.progress * 100)}%` : t("editor.chat.activity.preparing")}</em>
            <ProgressLine value={j.progress} ai done={j.done} className="ca-line" />
          </li>
        ))}
      </ul>
      {rows.length > SHOWN && <p className="ca-more">{t("editor.chat.activity.more", { n: rows.length - SHOWN })}</p>}
    </section>
  );
}

/** Ask once, from a click, so the system notification can show when work finishes in the background. */
export function askNotifyPermission(): void {
  if (typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission().catch(() => {});
}

function notifySystem(title: string, body: string): void {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  // the user is looking at the editor: the toast is enough
  if (document.visibilityState === "visible" && document.hasFocus()) return;
  const n = new Notification(title, { body });
  n.onclick = () => { window.focus(); n.close(); };
}

const firstLineOf = (text: string) => text.replace(/[#*`>|[\]()]/g, "").split("\n").map((l) => l.trim()).find(Boolean);
// the notification body: about 60 Chinese characters, as many as fit in the same width in English
const firstLine = (text: string) => { const l = firstLineOf(text); return l ? clipWidth(l, 120).text : ""; };

/**
 * Done = the AI's turn has ended and every job it set off has finished. Then a toast in the editor, and a system
 * notification when the window is not in front.
 */
export function useDoneNotice(projectName: string, chat: ChatMessage[]): void {
  const running = useEditor((s) => s.chatRunning);
  const jobCount = busyJobs(useEditor((s) => s.jobs)).length;
  const toast = useEditor((s) => s.toast);
  const busy = running || jobCount > 0;
  const since = useRef<number | null>(null);
  const latest = useRef({ chat, projectName });
  latest.current = { chat, projectName };

  useEffect(() => {
    if (busy) {
      since.current ??= Date.now();
      return;
    }
    if (since.current === null) return;
    const took = Date.now() - since.current;
    since.current = null;
    if (took < NOTICE_AFTER_MS) return;
    const { chat: messages, projectName: name } = latest.current;
    const last = [...messages].reverse().find((m) => m.role !== "user");
    const failed = last?.role === "error";
    const title = failed ? t("editor.chat.notice.failed", { name }) : t("editor.chat.notice.done", { name });
    const summary = last ? firstLine(last.text) : "";
    toast({ tone: failed ? "error" : "ok", text: t("editor.chat.notice.took", { title, time: spent(took) }) });
    notifySystem(title, t("editor.chat.notice.body", { time: spent(took), summary }));
  }, [busy, toast]);
}

/** Under a long reply: how long the turn took. */
export function TurnDone({ m }: { m: ChatMessage }) {
  if (!m.doneAt || m.pending || m.role === "error") return null;
  const took = Date.parse(m.doneAt) - Date.parse(m.at);
  if (!(took >= 30_000)) return null;
  return <p className="turn-done"><I.check size={12} />{t("editor.chat.turnDone", { time: spent(took) })}</p>;
}
