/**
 * 统一的后台任务。这里是形状，运行器在 runner.ts。
 * 推送给页面的就是 TaskView（和前端对过）。
 */

// the shapes the page shares (status, the restart sentence, TaskView) live in src/core/tasks.ts
export { FINISHED, INTERRUPTED_TEXT } from "../../../core/tasks.ts";
export type { Msg, TaskPart, TaskStage, TaskStatus, TaskView } from "../../../core/tasks.ts";
import type { Msg, TaskPart, TaskStatus, TaskView } from "../../../core/tasks.ts";

/** 重启后怎么办：interrupt 标「上次没做完」可重试；resume 用原输入再跑（任务自己保证不重复花钱）；drop 当没发生 */
export type OnRestart = "interrupt" | "resume" | "drop";

/** What a running task can do. */
export interface TaskContext<I = unknown> {
  readonly id: string;
  readonly input: I;
  /** aborts on cancel (and on shutdown); pass it to run(), renderProject() … */
  readonly signal: AbortSignal;
  /**
   * progress 0..1 (null: no percentage) and what it is doing now; ignored once the task has ended. Words as a Msg
   * (`{ key: "clips.task.reading" }`) follow the page's language; a string stays as it is.
   */
  report(progress: number | null, message?: string | Msg): void;
  /** the other fields the page shows (a label as a Msg, like report's message) */
  update(patch: Partial<Pick<TaskView, "stage" | "parts" | "charged" | "ref">> & { label?: string | Msg }): void;
  /**
   * From here on it cannot be stopped (it is writing into the project, copying a finished file out…): cancel() says no
   * and the page's 停止 goes (canCancel false, kept on disk). Throws when a stop was already asked: the work ends there
   * instead of going on to write.
   */
  noStopFromHere(): void;
}

export interface TaskDef<I = unknown, R = unknown> {
  run(ctx: TaskContext<I>): Promise<R>;
  /** kept on disk (the input must be plain JSON: ids and options, not big objects) */
  persist?: boolean;
  onRestart?: OnRestart;
  /** tasks with the same lane run one at a time, in the order asked (undefined: no lane for this one) */
  lane?(input: I): string | undefined;
  /** at most this many of this kind at once (the rest wait in order) */
  concurrency?: number;
  /** the same thing asked again while it is waiting or running: the running one is handed back */
  dedupe?(input: I): string;
  /** can be run again with the same input after it failed, was stopped or cut off */
  retry?: boolean;
  /**
   * The input a retry runs with (default: the same input). `last` is the task as it ended: e.g. only the parts it had
   * not finished (口播识别: the files not yet recognized when the app stopped).
   */
  retryInput?(input: I, last: TaskView): I;
  /**
   * A task still waiting in line when the app stopped runs after a restart (default true). false: it is marked
   * 「上次没做完」 like a running one, and the user starts it again (work that should not start by itself on launch).
   */
  keepQueue?: boolean;
  /** what a task cut off by a restart says (default INTERRUPTED_TEXT): e.g. how far it got (统一人声: 3 段已经统一，还差 2 段) */
  interruptedText?(last: TaskView): string;
  /** can spend money: shown to the page; the entry route still decides the window gate */
  paid?: boolean;
  /**
   * false: once it has started it cannot be stopped (what it sent is paid for: a talking photo, a generation). Waiting
   * in line it can still be cancelled, since nothing has been sent yet. Default true.
   */
  cancellable?: boolean;
}

export interface StartOptions<I = unknown> {
  topic: string;
  /** a string, or table words that follow the page's language */
  label: string | Msg;
  input: I;
  ref?: string;
  quiet?: boolean;
  /** the parts it is made of, known from the start (kept on disk even if it never gets to run) */
  parts?: TaskPart[];
}

/** A task cleared from memory after it ended (kept so a late `wait_job` is told it finished, not that it is unknown). */
export interface Tombstone {
  id: string;
  kind: string;
  topic: string;
  label: string;
  status: TaskStatus;
  endedAt: string;
}
