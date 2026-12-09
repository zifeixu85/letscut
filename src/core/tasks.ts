/**
 * What the page and the server both know about a background task: its status, the
 * sentence a task cut off by a restart says, and the shape pushed to the page (TaskView). Plain data, no code: a
 * workbench file used by both its server part and its page imports from here (src/server/base/tasks/types.ts and the
 * module interfaces re-export it). The runner and what a running task can do stay in src/server/base/tasks/.
 */

export type TaskStatus = "queued" | "running" | "done" | "error" | "cancelled" | "interrupted";

export const FINISHED: ReadonlySet<TaskStatus> = new Set(["done", "error", "cancelled", "interrupted"]);

/**
 * The sentence a task that the app's restart cut off says (task.interrupted; "Didn't finish last time"), as plain
 * text for MCP, the AI and modules that copy it onto their own cards. It does not add 「可以重试」: the 重试 button
 * next to it says so.
 */
export const INTERRUPTED_TEXT = "上次没做完";

/**
 * Words kept as a key of the interface's tables and its parameters (docs/requests/app-error.md): the page shows them
 * in its own language, also for a task read back from disk after the language changed. The plain text next to a Msg
 * is the same words in the server's language, for whoever has no tables (MCP, the AI, an older page).
 */
export interface Msg { key: string; params?: Record<string, string | number> }

export interface TaskStage { index: number; total: number; name: string; nameMsg?: Msg }
export interface TaskPart { id: string; label: string; labelMsg?: Msg; status: TaskStatus; progress: number | null }

/** What the page sees (WebSocket `{ type: "task", topic, task }`, GET /api/tasks?topic=). */
export interface TaskView {
  id: string;
  kind: string;
  /** where it is pushed: a project id, or a workbench's own key such as `clips:<sid>` */
  topic: string;
  /** what it is about inside the topic: "card:<id>", "shot:<id>", "variant:<id>", "asset:<id>" */
  ref?: string;
  label: string;
  /** the label as table words, when the task gave them */
  labelMsg?: Msg;
  status: TaskStatus;
  /** 0..1; null = no percentage (the page shows a spinner) */
  progress: number | null;
  /** what it is doing now, or why it failed, in the server's language */
  message?: string;
  /** the same as table words: the page shows these when they are there */
  messageMsg?: Msg;
  stage?: TaskStage;
  parts?: TaskPart[];
  /** place in its lane's queue, 1 = next */
  queuePosition?: number;
  /** asked to stop, not stopped yet */
  stopping?: boolean;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  canCancel: boolean;
  canRetry: boolean;
  /** this kind can spend money (a retry outside the app window is not offered) */
  paid?: boolean;
  /** whether this run was charged: true / false / null = not known (shown as 「没做成 · 没扣费」 when false) */
  charged?: boolean | null;
  /** background work the user did not ask for: failures are not announced */
  quiet?: boolean;
  /** goes up with every change: the page keeps the newer one when a GET and a push cross */
  rev: number;
  result?: unknown;
}
