import { EventEmitter } from "node:events";
import { TaskRunner, tombstoneView } from "./base/tasks/runner.ts";
import type { TaskView } from "./base/tasks/types.ts";
import type { Msg } from "../core/tasks.ts";

/**
 * Background work of a project, pushed to the page over the project WebSocket (`{ type: "job", job }`).
 * Since 2026-11-13 a thin layer over the task runner (src/server/base/tasks):
 * the same API as before, plus `cancel(id)` (the work gets a signal) and clean-up — a finished job leaves memory after
 * 30 minutes; asking for it later says it finished long ago, not that it is unknown.
 */

export interface Job {
  id: string;
  projectId: string;
  kind: "import" | "transcribe" | "render" | "jianying-export" | "jianying-import" | "translate" | "keywords" | "graphic" | "recommend" | "audio" | "meta" | "sample" | "remix" | "enhance" | "analyze" | "generate";
  label: string;
  /** the label as table words, when the work gave them (the page shows these in its language) */
  labelMsg?: Msg;
  status: "running" | "done" | "error";
  progress: number;
  message?: string;
  /** the message as table words */
  messageMsg?: Msg;
  result?: unknown;
  /** background work the user did not ask for: failures are not announced */
  quiet?: boolean;
  /** for the page: a tool call is waiting on it, so it is what the AI is doing right now, not background work */
  awaited?: boolean;
}

/** a task as the old Job shape: waiting counts as running, stopped or cut off as an error with its message */
function asJob(v: TaskView): Job {
  const status: Job["status"] = v.status === "done" ? "done" : v.status === "queued" || v.status === "running" ? "running" : "error";
  return {
    id: v.id, projectId: v.topic, kind: v.kind as Job["kind"], label: v.label, status, progress: v.progress ?? 0,
    ...(v.labelMsg ? { labelMsg: v.labelMsg } : {}),
    ...(v.message !== undefined ? { message: v.message } : {}),
    ...(v.messageMsg ? { messageMsg: v.messageMsg } : {}),
    ...(v.result !== undefined ? { result: v.result } : {}),
    ...(v.quiet ? { quiet: true } : {}),
  };
}

export class Jobs extends EventEmitter {
  /** how many tool calls are waiting on a job */
  private held = new Map<string, number>();

  constructor(readonly runner: TaskRunner = new TaskRunner()) {
    super();
    this.setMaxListeners(0);
    // every task the runner runs is announced here as a job (waiting ones only once they start, as before)
    runner.on("task", (v: TaskView) => { if (v.status !== "queued") this.announce(asJob(v)); });
  }

  /** A job as the page sees it. What a tool hands the AI (`get`, `settle`) stays without `awaited`. */
  private forPage(job: Job): Job {
    return { ...job, ...(this.held.has(job.id) ? { awaited: true } : {}) };
  }

  private announce(job: Job): void {
    this.emit("job", this.forPage(job));
  }

  /** Marks a running job as waited on; the function ends that, and a job the AI stopped waiting for is background work again. */
  private hold(id: string): () => void {
    const job = this.get(id);
    if (!job || job.status !== "running") return () => {};
    const waiting = this.held.get(id) ?? 0;
    this.held.set(id, waiting + 1);
    if (!waiting) this.announce(job);
    return () => {
      const left = (this.held.get(id) ?? 1) - 1;
      if (left) { this.held.set(id, left); return; }
      this.held.delete(id);
      const now = this.get(id);
      if (now?.status === "running") this.announce(now);
    };
  }

  /** true while any job (export, transcription, AI batch…) is still running */
  busy(): boolean {
    return this.runner.busy();
  }

  /** `work` gets a report function and a signal that aborts when the job is cancelled. */
  start<T>(projectId: string, kind: Job["kind"], label: string | Msg, work: (report: (progress: number, message?: string | Msg) => void, signal: AbortSignal) => Promise<T>, opts: { quiet?: boolean } = {}): Job {
    const v = this.runner.run({ kind, topic: projectId, label, quiet: opts.quiet }, (ctx) => work((p, m) => ctx.report(p, m), ctx.signal));
    return asJob(this.runner.get(v.id) ?? v);
  }

  /** Ask a running job to stop (its work sees the signal). False when there is nothing to stop. */
  cancel(id: string): boolean {
    return this.runner.cancel(id);
  }

  /** A job; one cleared from memory after it ended comes back as ended, saying so (not as unknown). */
  get(id: string): Job | undefined {
    const v = this.runner.get(id);
    if (v) return asJob(v);
    const t = this.runner.tombstone(id);
    return t ? asJob(tombstoneView(t)) : undefined;
  }

  list(projectId: string): Job[] {
    return this.runner.list(projectId).map((v) => this.forPage(asJob(v)));
  }

  /**
   * Wait up to `ms` for a job. One still running at the end is returned as it stands (status "running", with
   * what to call next) instead of being reported as a failure; a finished one is returned with its result.
   */
  async settle(id: string, ms: number): Promise<Job & { next?: string }> {
    const release = ms > 0 ? this.hold(id) : () => {};
    try {
      const done = await this.wait(id, ms).catch((e: unknown) => {
        const j = this.get(id);
        if (!j) throw e;
        return j;
      });
      if (done.status !== "running") return done;
      return { ...done, next: `任务还在进行（${Math.round(done.progress * 100)}%${done.message ? `，${done.message}` : ""}）：调用 wait_job { jobId: "${id}" } 继续等待` };
    } finally {
      release();
    }
  }

  /** resolve once a job finishes (used by tools that should block until done) */
  async wait(id: string, timeoutMs = 30 * 60_000): Promise<Job> {
    return asJob(await this.runner.wait(id, timeoutMs));
  }
}

/** Longest a tool call blocks on a job: under the agents' 30-minute MCP tool timeout (`tool_timeout_sec=1800`). */
export const TOOL_WAIT_MS = 25 * 60_000;
