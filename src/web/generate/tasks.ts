import type { GenKind, GenTake } from "../../core/generate/plan.ts";
import type { TalkTask } from "../../core/visuals/talking.ts";
import type { PlanView, VoiceoverGroup } from "./api.ts";
import { fmt, t } from "../../core/i18n/index.ts";
import { approxCost, cost } from "../keys/cost.ts";
import { allVoice, moneyOf, yuanText } from "./voice-money.ts";
import type { Msg } from "../../core/tasks.ts";
import { taskWords } from "../ui/tasks.ts";

/**
 * The dock's task list (docs/research/2026-10-30-generation-dock.md §2.2): one row per task — a card the AI proposed,
 * or a reroll — saying in a line what it is, what it costs and where it stands; and the round button's numbers.
 * Pure, so the order and the wording are tested without a browser.
 */

export type TaskTone = "wait" | "run" | "ok" | "muted" | "bad";
/** what the editor knows of a running job (src/web/lib/api.ts Job) */
export interface JobLike { status: "running" | "done" | "error"; progress: number; message?: string; messageMsg?: Msg }

/** the server is waiting (for a free slot, or in the platform's queue): its line says so, in this page's language */
const WAITING = new Set(["generate.server.waitSlot", "generate.server.queued"]);

export interface TaskRow {
  planId: string;
  title: string;
  meta: string;
  state: string;
  tone: TaskTone;
  /** 0–1 while something is being made */
  progress?: number;
  /** 「3 条」「2 版」 on the picture */
  count?: string;
  /** a card waiting for the user: what confirming it costs (at the end of its line) */
  price?: string;
  /** the row's picture: a finished version, else the still it starts from, else the kind's icon */
  thumb: { kind: GenKind | "voice"; assetId?: string; frame?: string };
  finished: boolean;
  /** a row of paid AI voiceovers: no details to open, a click shows them on the timeline */
  voice?: { assetIds: string[] };
}

export const ACTIVE: readonly GenTake["status"][] = ["approved", "submitting", "queued", "running", "downloading"];
const hhmm = (iso: string) => fmt.date(iso, { hour: "2-digit", minute: "2-digit", hour12: false });
const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** Average progress of the versions being made (a queued one counts as 0); null when none is. */
export function progressOf(takes: readonly GenTake[], jobs: Readonly<Record<string, JobLike>>): number | null {
  const active = takes.filter((t) => ACTIVE.includes(t.status));
  if (!active.length) return null;
  return active.reduce((s, t) => s + (t.jobId && jobs[t.jobId]?.status === "running" ? jobs[t.jobId]!.progress : 0), 0) / active.length;
}

export function taskRow(plan: PlanView, jobs: Readonly<Record<string, JobLike>>): TaskRow {
  const items = plan.items;
  const first = items[0]!;
  const takes = items.flatMap((i) => i.results);
  // versions paid for (a music request's second piece came free with the first)
  const made = takes.filter((t) => t.status === "done" && !t.from);
  const failed = takes.filter((t) => t.status === "failed");
  const active = takes.filter((t) => ACTIVE.includes(t.status));
  const version = items.flatMap((i) => i.results).find((t) => t.status === "done" && t.assetId);
  const thumb = { kind: first.kind, ...(version?.assetId ? { assetId: version.assetId } : {}), ...(!version && (first.first ?? first.references?.[0]) ? { frame: (first.first ?? first.references![0]!).file } : {}) };
  // lines read by a paid voice: 句, and 元 when 我的声音 reads them
  const lines = allVoice(items);
  const money = (units: number) => moneyOf(items, units);
  const count = items.length > 1 ? (lines ? t("generate.count.lines", { n: items.length }) : t("generate.count.items", { n: items.length })) : made.length > 1 ? t("generate.count.versions", { n: made.length }) : undefined;
  const base = { planId: plan.id, title: plan.title.replace(/^AI 生成(视频|图片|音乐)：/, ""), thumb, ...(count ? { count } : {}) };
  if (plan.status === "pending") {
    return { ...base, tone: "wait", state: t("generate.row.waiting"), meta: t("generate.row.proposed", { time: hhmm(plan.createdAt), ai: plan.by !== "user" }), price: money(plan.waiting), finished: false };
  }
  if (plan.status === "partial") {
    const waiting = items.filter((i) => i.status === "pending").length;
    return { ...base, tone: "wait", state: t("generate.row.waiting"), meta: t("generate.row.partial", { lines, done: items.length - waiting, left: waiting }), price: money(plan.waiting), finished: false };
  }
  if (plan.status === "running") {
    const progress = progressOf(takes, jobs) ?? 0;
    const lone = active.length === 1 && items.length === 1 ? active[0]! : null;
    const job = lone?.jobId ? jobs[lone.jobId] : undefined;
    const queued = progress < 0.02 && active.every((t) => t.status !== "running" && t.status !== "downloading");
    // while the server waits for a slot or the platform's queue, its line says how long
    const meta = lines
      ? t("generate.row.linesDone", { done: made.length, total: made.length + active.length })
      : lone
        ? [first.modelName ?? first.model, first.params.resolution, job?.messageMsg && WAITING.has(job.messageMsg.key) ? taskWords(job.message ?? "", job.messageMsg) : t("generate.version", { n: lone.n })].filter(Boolean).join(" · ")
        : t("generate.row.versionsDone", { done: made.length, total: made.length + active.length, spent: cost(plan.spent) });
    return { ...base, tone: "run", state: queued ? t("generate.row.queued") : `${Math.round(progress * 100)}%`, progress, meta, finished: false };
  }
  if (plan.status === "declined") return { ...base, tone: "muted", state: lines ? t("generate.row.notVoiced") : t("generate.row.notMade"), meta: lines ? t("generate.row.declinedVoice") : t("generate.row.declined"), finished: true };
  if (!made.length && failed.length) {
    const why = taskWords(failed[0]!.error, failed[0]!.errorMsg) ?? t("generate.row.failedFallback");
    return { ...base, tone: "bad", state: t("generate.row.failed"), meta: failed[0]!.code === "after_paid" ? why : `${why}${t("task.notCharged")}`, finished: true };
  }
  const placed = items.filter((i) => i.placed.length > 0);
  const lost = failed.length ? t("generate.row.lost", { n: failed.length }) : "";
  if (placed.length) {
    const only = items.length === 1 ? items[0]! : null;
    const shown = only?.placed[0] ? only.versions.find((v) => v.takeId === only.placed[0]!.takeId) : undefined;
    const meta = lines ? t("generate.row.linesPlaced", { n: made.length, money: money(plan.spent) })
      : only && shown ? t("generate.row.placedAt", { n: shown.n, at: mmss(only.placed[0]!.start), spent: cost(plan.spent) }) : t("generate.row.madePlaced", { n: made.length, spent: cost(plan.spent), placed: placed.length });
    return { ...base, tone: "ok", state: t("generate.row.done"), meta: meta + lost, finished: true };
  }
  return { ...base, tone: "muted", state: t("generate.row.inMedia"), meta: `${t("generate.row.inMediaMeta", { spent: cost(plan.spent) })}${lost}`, finished: true };
}

/** Waiting for the user first, then what is being made, then what is finished (newest first in each; 20 finished at most). */
/**
 * The paid AI voiceovers of one conversation turn (or one made from the 「AI 配音」 panel), once they are made: no
 * progress, just what it was, where it is and what it cost (docs/research/2026-10-30-dock-tasks.md ①).
 */
export function voiceRow(g: VoiceoverGroup, span: { start: number; end: number } | null): TaskRow {
  // credits when voiced through the platform (配音中心), yuan when billed by the voice service; both if a turn had both
  // the voice: its name, or how many when the turn used several; older records name none (only 我的声音 cost money then)
  const voices = g.voices ?? [];
  const who = voices.length > 1 ? t("generate.voice.kinds", { n: voices.length }) : voices[0] || t("generate.voice.yours");
  const spent = [g.credits ? cost(g.credits) : "", g.yuan || !g.credits ? yuanText(g.yuan * 10) : ""].filter(Boolean).join(" + ");
  const where = span ? t("generate.voice.onTrack", { from: mmss(span.start), to: mmss(span.end) }) : t("generate.voice.offTimeline");
  return {
    planId: `vo:${g.id}`, title: t("generate.voice.rowTitle", { label: g.label }),
    meta: t("generate.voice.rowMeta", { who, n: g.count, where, spent }),
    state: t("generate.row.done"), tone: "ok", count: t("generate.count.lines", { n: g.count }), thumb: { kind: "voice" }, finished: true, voice: { assetIds: g.assetIds },
  };
}

/** Waiting cards, then what is being made, then what is done — cards and voiceovers, newest first, at most 20. */
export function taskRows(plans: readonly PlanView[], jobs: Readonly<Record<string, JobLike>>, voiceovers: readonly VoiceoverGroup[] = [], spanOf: (assetIds: readonly string[]) => { start: number; end: number } | null = () => null): TaskRow[] {
  const rows = plans.map((p) => ({ at: p.createdAt, row: taskRow(p, jobs) }));
  const newest = (a: { at: string }, b: { at: string }) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0);
  const pick = (f: (r: TaskRow) => boolean) => rows.filter((x) => f(x.row)).sort(newest).map((x) => x.row);
  const done = [...rows.filter((x) => x.row.finished), ...voiceovers.map((g) => ({ at: g.at, row: voiceRow(g, spanOf(g.assetIds)) }))].sort(newest).map((x) => x.row);
  return [...pick((r) => r.tone === "wait"), ...pick((r) => !r.finished && r.tone !== "wait"), ...done.slice(0, 20)];
}

export interface DockBadge {
  /** cards waiting for the user */
  waiting: number;
  /** versions being made */
  running: number;
  /** their average progress (the ring), null when none is */
  progress: number | null;
  /** a version finished since the user last looked */
  fresh: boolean;
}

export function dockBadge(plans: readonly PlanView[], jobs: Readonly<Record<string, JobLike>>, seenAt: string | null): DockBadge {
  const takes = plans.flatMap((p) => p.items.flatMap((i) => i.results));
  return {
    waiting: plans.filter((p) => p.status === "pending" || p.status === "partial").length,
    running: takes.filter((t) => ACTIVE.includes(t.status)).length,
    progress: progressOf(takes, jobs),
    fresh: seenAt !== null && takes.some((t) => t.status === "done" && t.doneAt !== undefined && t.doneAt > seenAt),
  };
}

/** 让照片说话 in the list (src/web/preview/TalkingPhoto.tsx): one task of the project, not a card; `job` while it runs. */
export function talkRow(task: TalkTask, job: JobLike | null): TaskRow {
  const base = { planId: "talk", title: t("generate.talk.title"), thumb: { kind: "image" as const, ...(task.photo ? { assetId: task.photo.assetId } : {}) } };
  if (job) return { ...base, tone: "run", state: `${Math.round(job.progress * 100)}%`, progress: job.progress, meta: taskWords(job.message, job.messageMsg) ?? t("generate.making"), finished: false };
  if (task.status === "running") return { ...base, tone: "run", state: "0%", progress: 0, meta: t("generate.making"), finished: false };
  if (task.status === "done") {
    const r = task.result;
    return { ...base, tone: "ok", state: t("generate.row.done"), meta: t("generate.talk.done", { n: r?.pieces ?? 0, spent: cost(r?.credits ?? 0), cached: r?.cached ?? 0 }), finished: true };
  }
  if (task.status === "failed") return { ...base, tone: "bad", state: t("task.failed", {}), meta: task.error ?? t("generate.row.failedFallback"), finished: false };
  return { ...base, tone: "wait", state: t("generate.row.waiting"), meta: t("generate.talk.waiting", { time: hhmm(task.createdAt), ai: task.by === "ai", ...(task.quote ? { price: approxCost(task.quote.credits) } : {}) }), finished: false };
}

/** The row among the others: waiting first, then with what is being made, then the newest of what is done. */
export function withTalkRow(rows: readonly TaskRow[], row: TaskRow | null): TaskRow[] {
  if (!row) return [...rows];
  const firstDone = rows.findIndex((r) => r.finished);
  const at = row.tone === "wait" ? 0 : firstDone < 0 ? rows.length : firstDone;
  return [...rows.slice(0, at), row, ...rows.slice(at)];
}

/** The round button with the task counted in. */
export function talkBadge(b: DockBadge, t: TalkTask | null, job: JobLike | null, seenAt: string | null): DockBadge {
  if (!t) return b;
  const running = job ? b.running + 1 : b.running;
  // the ring shows the average of everything being made
  const progress = job ? ((b.progress ?? 0) * b.running + job.progress) / running : b.progress;
  return { ...b, running, progress, waiting: b.waiting + (!job && t.status === "waiting" ? 1 : 0), fresh: b.fresh || (seenAt !== null && t.status === "done" && t.updatedAt > seenAt) };
}

/** What the notice beside the round button says about the task: a new one from the AI, or a run that just ended. */
export function talkNotice(task: TalkTask, wasRunning: boolean): { tone: "new" | "done" | "bad"; title: string; meta: string } | null {
  if (task.status === "waiting" && task.by === "ai") return { tone: "new", title: t("generate.talk.ready"), meta: task.quote ? t("generate.talk.readyMeta", { n: task.quote.pieces, price: approxCost(task.quote.credits) }) : t("generate.row.waiting") };
  if (!wasRunning) return null;
  if (task.status === "done") return { tone: "done", title: t("generate.talk.made"), meta: t("generate.talk.madeMeta", { n: task.result?.pieces ?? 0, spent: cost(task.result?.credits ?? 0) }) };
  return task.status === "failed" ? { tone: "bad", title: t("generate.talk.failed"), meta: task.error ?? t("generate.row.failedFallback") } : null;
}
