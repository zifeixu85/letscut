import type { Msg, TaskStatus, TaskView } from "../../server/base/tasks/types.ts";

/**
 * 后台任务在页面上的样子（服务端是 src/server/base/tasks）。
 * 这里只有纯函数：合并推送、挑出要显示的、统一的说法。说法和 docs/glossary.md 第七节一致。
 */

export type { TaskStatus, TaskView };

export const FINISHED: ReadonlySet<TaskStatus> = new Set(["done", "error", "cancelled", "interrupted"]);
export const isActive = (t: TaskView): boolean => t.status === "queued" || t.status === "running";

export type TaskMap = ReadonlyMap<string, TaskView>;

/** a push or a GET answer: the higher rev wins (a GET and a push may cross after a reconnect) */
export function mergeTask(map: TaskMap, t: TaskView): TaskMap {
  const cur = map.get(t.id);
  if (cur && cur.rev >= t.rev) return map;
  const next = new Map(map);
  next.set(t.id, t);
  return next;
}

export function mergeTasks(map: TaskMap, list: readonly TaskView[]): TaskMap {
  return list.reduce(mergeTask, map);
}

/**
 * After (re)connecting, the server is the truth: a restarted server may count rev from lower than what this page
 * holds, so "keep the higher rev" would keep a stale 「在做」 forever. A push since this connection opened replaces what
 * we held from before it, then pushes merge by rev again (`fresh` = ids pushed since this connection opened).
 */
export function takePush(map: TaskMap, t: TaskView, fresh: ReadonlySet<string>): TaskMap {
  if (fresh.has(t.id)) return mergeTask(map, t);
  const next = new Map(map);
  next.set(t.id, t);
  return next;
}

/** the GET answer after (re)connecting replaces what we held, except pushes since then that are newer; tasks the server no longer has go away */
export function fromSnapshot(map: TaskMap, snapshot: readonly TaskView[], fresh: ReadonlySet<string>): TaskMap {
  const next = new Map<string, TaskView>();
  for (const t of snapshot) {
    const cur = map.get(t.id);
    next.set(t.id, cur && fresh.has(t.id) && cur.rev >= t.rev ? cur : t);
  }
  for (const id of fresh) {
    const cur = map.get(id);
    if (cur && !next.has(id)) next.set(id, cur);
  }
  return next;
}

const newestFirst = (a: TaskView, b: TaskView) => b.createdAt.localeCompare(a.createdAt) || b.rev - a.rev;

/** is the task one of `kinds` (every kind when none are given)? */
export const ofKinds = (t: TaskView, kinds?: readonly string[]): boolean => !kinds || kinds.includes(t.kind);

export function listTasks(map: TaskMap, kinds?: readonly string[]): TaskView[] {
  return [...map.values()].filter((t) => ofKinds(t, kinds)).sort(newestFirst);
}

/** the newest of one kind (on one thing when ref is given), finished or not */
export function latestTask(map: TaskMap, kind: string, ref?: string): TaskView | null {
  return listTasks(map, [kind]).find((t) => ref === undefined || t.ref === ref) ?? null;
}

export const tasksOn = (map: TaskMap, ref: string): TaskView[] => listTasks(map).filter((t) => t.ref === ref);

/** did this change finish the task (it was waiting or running before, or we had not seen it)? */
export function justSettled(before: TaskView | undefined, after: TaskView): boolean {
  return FINISHED.has(after.status) && (!before || !FINISHED.has(before.status));
}

/**
 * does a page that follows `kinds` hear that this task ended (useJobs' onSettled)? Only its own kinds: the topic is
 * shared (a project's tasks), so a recognition ending must not move 包装台 to its next step (S2, 11-13).
 */
export function heardSettled(before: TaskView | undefined, after: TaskView, kinds?: readonly string[]): boolean {
  return !!before && justSettled(before, after) && ofKinds(after, kinds);
}

export type TaskTone = "muted" | "accent" | "ai" | "ok" | "danger" | "warn";
export type TaskAction = "stop" | "retry" | "restart" | null;

export interface TaskLook {
  /** the status line: 「排队中 · 第 2 个」「正在识别 · 42%」「没做成：… · 没扣费」 */
  text: string;
  tone: TaskTone;
  /** draw a bar (a percentage is known) or a spinner (it is working, no percentage) */
  bar: number | null;
  spinner: boolean;
  /** the one button the line offers */
  action: TaskAction;
}

/**
 * Words the server kept as a table key (`labelMsg`, `messageMsg`, `stage.nameMsg`; docs/requests/app-error.md): shown
 * in this page's language, also for a task saved before the language changed. Without one, the server's own text.
 */
export function taskWords(text: string, msg?: Msg): string;
export function taskWords(text: string | undefined, msg?: Msg): string | undefined;
export function taskWords(text: string | undefined, msg?: Msg): string | undefined {
  if (!msg) return text;
  const said = (tr as (key: string, params?: Msg["params"]) => string)(msg.key, msg.params ?? {});
  // a key this page's tables do not have yet (the server is newer): the server's own text, never the key itself
  return said === msg.key || said === `[${msg.key}]` ? text ?? said : said;
}

const pct = (p: number) => `${Math.round(Math.max(0, Math.min(1, p)) * 100)}%`;

function chargedNote(t: TaskView): string {
  if (!t.paid || t.charged === undefined || t.charged === null) return "";
  return t.charged ? tr("task.charged") : tr("task.notCharged");
}

/**
 * One wording for every task (docs/glossary.md 第七节). `ai`: the work is the AI's (its spinner is violet).
 * The stage name and the part counts go in front of the message when there are any.
 */
export function taskLook(t: TaskView, opts: { ai?: boolean } = {}): TaskLook {
  switch (t.status) {
    case "queued":
      return { text: t.queuePosition ? tr("task.queuedAt", { n: t.queuePosition }) : tr("task.queued"), tone: "muted", bar: null, spinner: false, action: t.canCancel ? "stop" : null };
    case "running": {
      if (t.stopping) return { text: tr("task.stopping"), tone: "muted", bar: null, spinner: true, action: null };
      const stage = t.stage ? `${t.stage.index + 1}/${t.stage.total} ${taskWords(t.stage.name, t.stage.nameMsg)}` : "";
      const parts = t.parts?.length ? `${t.parts.filter((p) => p.status === "done").length}/${t.parts.length}` : "";
      const what = [stage, taskWords(t.message, t.messageMsg) || (stage ? "" : tr("task.working")), parts].filter(Boolean).join(" · ");
      const text = t.progress === null ? what : `${what} · ${pct(t.progress)}`;
      return { text, tone: opts.ai ? "ai" : "accent", bar: t.progress, spinner: t.progress === null, action: t.canCancel ? "stop" : null };
    }
    case "done":
      return { text: tr("task.done"), tone: "ok", bar: null, spinner: false, action: null };
    case "error":
      return { text: `${tr("task.failed", { reason: taskWords(t.message, t.messageMsg) || undefined })}${chargedNote(t)}`, tone: "danger", bar: null, spinner: false, action: t.canRetry ? "retry" : null };
    case "cancelled":
      return { text: tr("task.stopped"), tone: "muted", bar: null, spinner: false, action: t.canRetry ? "restart" : null };
    case "interrupted":
      return { text: tr("task.interrupted"), tone: "warn", bar: null, spinner: false, action: t.canRetry ? "retry" : null };
  }
}

export const ACTION_LABEL: Record<Exclude<TaskAction, null>, string> = { stop: tr("task.stop"), retry: tr("task.retry"), restart: tr("task.startOver") };
import { t as tr } from "../../core/i18n/index.ts";
