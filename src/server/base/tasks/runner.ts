import { EventEmitter } from "node:events";
import { nanoid } from "nanoid";
import { nextRev } from "../rev.ts";
import { TaskDisk, type Persisted } from "./store.ts";
import { FINISHED, type Msg, type StartOptions, type TaskContext, type TaskDef, type TaskView, type Tombstone } from "./types.ts";
import { isDiskFull } from "../disk.ts";
import { AppError, errorWords, userText } from "../app-error.ts";
import { serverLang, wordsOf } from "../words.ts";

/**
 * 统一的后台任务运行器。
 * - 取消：每个任务一个 AbortController；排队中的直接取消，运行中的发 abort，等 run 自己结束（子进程由 process.ts 先 SIGTERM 再 SIGKILL）。
 * - 存盘：`persist` 的任务按 topic 存在 `<dir>/`（jsonFile）；状态变化马上写，进度最多 1.5 秒写一次。
 * - 重启：recover() 按 onRestart 处理上次没做完的；没定义的 kind（没装的工作台）原样留在盘上。
 * - 清理：做完 30 分钟后、或同一个 topic 做完的超过 50 个时，从内存清掉，只留一块「墓碑」，晚到的 wait_job 能知道它做完了。
 * - 资源池：任务不占池里的名额，任务里起的每个进程各自进池（src/server/base/pool.ts）；任务自己的并发用 lane / concurrency。
 * 每次变化发一个 "task" 事件（TaskView）。
 */

export interface RunnerOptions {
  /** where persisted tasks live (null: nothing is kept on disk) */
  dir?: string | null;
  /** how long a finished task stays in memory */
  keepMs?: number;
  /** finished tasks kept in memory per topic */
  keepPerTopic?: number;
}

export interface InlineSpec {
  kind: string;
  topic: string;
  label: string | Msg;
  quiet?: boolean;
  ref?: string;
  paid?: boolean;
  lane?: string;
  /** false: cannot be stopped once started (see TaskDef.cancellable) */
  cancellable?: boolean;
}

interface Entry {
  view: TaskView;
  input: unknown;
  def?: TaskDef<unknown, unknown>;
  work?: (ctx: TaskContext<unknown>) => Promise<unknown>;
  abort: AbortController;
  /** can be stopped once running */
  cancellable: boolean;
  lane?: string;
  dedupeKey?: string;
  persist: boolean;
  savedAt: number;
  waiters: Array<(v: TaskView) => void>;
}

const MAX_TOMBSTONES = 5000;

const isMsg = (m: unknown): m is Msg => typeof m === "object" && m !== null && typeof (m as Msg).key === "string";
/** words as the task gave them: table words keep their key (the page shows them in its language) next to the text */
function said(m: string | Msg, field: "message" | "label"): Partial<TaskView> {
  const msgField = field === "message" ? "messageMsg" : "labelMsg";
  return isMsg(m) ? { [field]: wordsOf(serverLang(), m.key, m.params), [msgField]: m } : { [field]: m, [msgField]: undefined };
}
/** a patch onto a view; a field set to undefined goes (a plain message replaces earlier table words) */
function patched(view: TaskView, patch: Partial<TaskView>): TaskView {
  const next = { ...view, ...patch } as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete next[k];
  return next as unknown as TaskView;
}
/** the runner's own sentences: the shared task.* words */
const STOPPED: Msg = { key: "task.stopped" };
const STOPPING: Msg = { key: "task.stopping" };
const INTERRUPTED: Msg = { key: "task.interrupted" };
const SAVE_EVERY_MS = 1500;

export class TaskRunner extends EventEmitter {
  private readonly defs = new Map<string, TaskDef<unknown, unknown>>();
  private readonly tasks = new Map<string, Entry>();
  private readonly tombstones = new Map<string, Tombstone>();
  private readonly disk: TaskDisk | null;
  private readonly keepMs: number;
  private readonly keepPerTopic: number;
  /** the server is stopping (stop()): what ends now, unfinished, is not saved as ended */
  private stopping = false;

  constructor(opts: RunnerOptions = {}) {
    super();
    this.setMaxListeners(0);
    this.disk = opts.dir ? new TaskDisk(opts.dir) : null;
    this.keepMs = opts.keepMs ?? 30 * 60_000;
    this.keepPerTopic = opts.keepPerTopic ?? 50;
  }

  /** Register a kind (workbenches do it in their register(); once per kind). */
  define<I, R>(kind: string, def: TaskDef<I, R>): void {
    if (this.defs.has(kind)) throw new Error(`任务种类重名：${kind}`);
    this.defs.set(kind, def as TaskDef<unknown, unknown>);
  }

  /** Start a defined kind. The same thing asked again while it waits or runs hands back that one. */
  start<I>(kind: string, opts: StartOptions<I>): TaskView {
    const def = this.defs.get(kind);
    if (!def) throw new Error(`没有这种任务：${kind}`);
    const dedupeKey = def.dedupe ? `${kind}|${def.dedupe(opts.input)}` : undefined;
    if (dedupeKey) for (const e of this.tasks.values()) if (e.dedupeKey === dedupeKey && !FINISHED.has(e.view.status)) return { ...e.view };
    return this.add({ kind, opts, def, dedupeKey, lane: def.lane?.(opts.input), persist: Boolean(def.persist && this.disk) });
  }

  /** Run a closure as a task (not kept on disk, not resumed): what Jobs.start() does. */
  run<R>(spec: InlineSpec, work: (ctx: TaskContext<undefined>) => Promise<R>): TaskView {
    return this.add({ kind: spec.kind, opts: { topic: spec.topic, label: spec.label, input: undefined, ref: spec.ref, quiet: spec.quiet }, work: work as Entry["work"], lane: spec.lane, paid: spec.paid, cancellable: spec.cancellable, persist: false });
  }

  get(id: string): TaskView | undefined {
    const e = this.tasks.get(id);
    return e ? { ...e.view } : undefined;
  }

  /** A task cleared from memory after it ended, if it was one. */
  tombstone(id: string): Tombstone | undefined {
    return this.tombstones.get(id);
  }

  list(topic: string): TaskView[] {
    return [...this.tasks.values()].filter((e) => e.view.topic === topic).map((e) => ({ ...e.view }));
  }

  /** anything waiting or running */
  busy(): boolean {
    return [...this.tasks.values()].some((e) => !FINISHED.has(e.view.status));
  }

  /** Stop a task: one waiting is cancelled now, one running is asked to stop. False when there is nothing to stop. */
  cancel(id: string): boolean {
    const e = this.tasks.get(id);
    if (!e || FINISHED.has(e.view.status) || e.view.stopping) return false;
    if (e.view.status === "running" && !e.cancellable) return false;
    if (e.view.status === "queued") {
      e.abort.abort(new Error("已停止"));
      this.finish(e, "cancelled", said(STOPPED, "message"));
      this.pump();
      return true;
    }
    this.change(e, { stopping: true, canCancel: false, ...said(STOPPING, "message") });
    e.abort.abort(new Error("已停止"));
    return true;
  }

  /** Run a failed, stopped or cut-off task again with the same input: a new task (same kind, topic, label). */
  retry(id: string): TaskView {
    const e = this.tasks.get(id);
    if (!e) throw new AppError(this.tombstones.has(id) ? "errors.taskGone" : "errors.taskMissing", { status: 404 });
    if (!e.view.canRetry) throw new AppError(e.view.status === "done" ? "errors.taskDone" : "errors.taskNoRetry", { status: 409 });
    const v = e.view;
    const input = e.def?.retryInput ? e.def.retryInput(e.input, { ...v }) : e.input;
    return this.start(v.kind, { topic: v.topic, label: v.labelMsg ?? v.label, input, ref: v.ref, quiet: v.quiet });
  }

  /** Resolve once the task has ended (a task already cleared resolves as it ended). */
  wait(id: string, timeoutMs = 30 * 60_000): Promise<TaskView> {
    const e = this.tasks.get(id);
    if (!e) {
      const t = this.tombstones.get(id);
      return t ? Promise.resolve(tombstoneView(t)) : Promise.reject(new Error("任务不存在"));
    }
    if (FINISHED.has(e.view.status)) return Promise.resolve({ ...e.view });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        e.waiters.splice(e.waiters.indexOf(done), 1);
        reject(new Error("任务超时"));
      }, timeoutMs);
      const done = (v: TaskView) => { clearTimeout(timer); resolve(v); };
      e.waiters.push(done);
    });
  }

  /**
   * After a restart: read the tasks kept on disk and do what each kind says. Kinds not defined here (a workbench not
   * installed) are left on disk as they are. Returns how many were run again.
   */
  async recover(): Promise<number> {
    if (!this.disk) return 0;
    let again = 0;
    for (const p of this.disk.readAll()) {
      if (this.tasks.has(p.view.id)) continue;
      const def = this.defs.get(p.view.kind);
      if (!def) continue;
      const open = !FINISHED.has(p.view.status);
      const how = def.onRestart ?? "interrupt";
      if (open && how === "drop") { this.disk.remove(p.view.topic, p.view.id); continue; }
      // waiting in line when the app stopped: run it now — unless it spends money (nobody may be there to agree
      // again; it is marked 「上次没做完」 and the retry goes through the app window like a start)
      const runAgain = open && (how === "resume" || (p.view.status === "queued" && !def.paid && def.keepQueue !== false));
      if (runAgain) {
        this.add({ kind: p.view.kind, opts: { topic: p.view.topic, label: p.view.labelMsg ?? p.view.label, input: p.input, ref: p.view.ref, quiet: p.view.quiet }, def, id: p.view.id, createdAt: p.view.createdAt, lane: def.lane?.(p.input), dedupeKey: def.dedupe ? `${p.view.kind}|${def.dedupe(p.input)}` : undefined, persist: true });
        again += 1;
        continue;
      }
      const e = this.adopt(p, def);
      if (open) this.finish(e, "interrupted", said(def.interruptedText?.({ ...p.view }) ?? INTERRUPTED, "message"));
      else this.scheduleCleanup(e);
    }
    return again;
  }

  /** Stop everything (tests). */
  close(): void {
    for (const e of this.tasks.values()) if (!FINISHED.has(e.view.status)) e.abort.abort(new Error("服务已停止"));
  }

  /**
   * The server is stopping (src/server/index.ts): work that can still be stopped is stopped now; work past
   * noStopFromHere (copying a finished file out, writing into the project) gets up to `graceMs` to finish. What ends
   * now is not written to disk as stopped or failed: a kept task stays as it was saved and is marked 「上次没做完」 at
   * the next start. A task that finishes within the grace is saved as done.
   */
  async stop(graceMs: number): Promise<void> {
    this.stopping = true;
    const open = [...this.tasks.values()].filter((e) => !FINISHED.has(e.view.status));
    for (const e of open) if (e.view.status === "queued" || e.cancellable) e.abort.abort(new Error("服务已停止"));
    const finishing = open.filter((e) => e.view.status === "running" && !e.cancellable);
    if (!finishing.length) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      // a wait that times out only means it did not finish within the grace: the server stops anyway
      Promise.all(finishing.map((e) => this.wait(e.view.id, graceMs).catch(() => undefined))),
      new Promise<void>((r) => { timer = setTimeout(r, graceMs); }),
    ]);
    clearTimeout(timer);
  }

  // ---------------------------------------------------------------- inside

  private add(a: { kind: string; opts: StartOptions<unknown>; def?: TaskDef<unknown, unknown>; work?: Entry["work"]; lane?: string; dedupeKey?: string; persist: boolean; paid?: boolean; cancellable?: boolean; id?: string; createdAt?: string }): TaskView {
    const view: TaskView = patched({
      id: a.id ?? `job_${nanoid(8)}`, kind: a.kind, topic: a.opts.topic, label: "", status: "queued", progress: 0,
      createdAt: a.createdAt ?? new Date().toISOString(), canCancel: true, canRetry: false, rev: 0,
      ...(a.opts.ref ? { ref: a.opts.ref } : {}), ...(a.opts.quiet ? { quiet: true } : {}), ...(a.def?.paid || a.paid ? { paid: true } : {}),
      ...(a.opts.parts?.length ? { parts: a.opts.parts.map((p) => ({ ...p })) } : {}),
    }, said(a.opts.label, "label"));
    const e: Entry = { view, input: a.opts.input, def: a.def, work: a.work, abort: new AbortController(), cancellable: (a.cancellable ?? a.def?.cancellable) !== false, lane: a.lane, dedupeKey: a.dedupeKey, persist: a.persist, savedAt: 0, waiters: [] };
    this.tasks.set(view.id, e);
    // a kept task is on disk before start() returns and before its work (and any spending) begins: the write is
    // synchronous (2026-11-13: one started and the process ended at once was lost). One that cannot be written never runs.
    const unsaved = this.announce(e, true);
    if (unsaved) {
      this.finish(e, "error", said({ key: "task.notSaved", params: { reason: userText(unsaved) } }, "message"));
      return { ...e.view };
    }
    this.pump();
    return { ...e.view };
  }

  /** a finished task read back from disk */
  private adopt(p: Persisted, def: TaskDef<unknown, unknown>): Entry {
    const e: Entry = { view: { ...p.view }, input: p.input, def, abort: new AbortController(), cancellable: def.cancellable !== false, persist: true, savedAt: 0, waiters: [] };
    this.tasks.set(e.view.id, e);
    return e;
  }

  /** start what may start now: a lane runs one at a time, a kind at most its concurrency */
  private pump(): void {
    // stopping: nothing waiting starts any more (its signal is aborted, but its first lines could still do something)
    if (this.stopping) return;
    const running = [...this.tasks.values()].filter((e) => e.view.status === "running");
    const waiting = [...this.tasks.values()].filter((e) => e.view.status === "queued").sort((a, b) => a.view.createdAt.localeCompare(b.view.createdAt));
    const lanes = new Set(running.flatMap((e) => (e.lane ? [e.lane] : [])));
    const perKind = new Map<string, number>();
    for (const e of running) perKind.set(e.view.kind, (perKind.get(e.view.kind) ?? 0) + 1);
    const queued = new Map<string, number>();
    for (const e of waiting) {
      const limit = e.def?.concurrency;
      const blocked = (e.lane && lanes.has(e.lane)) || (limit !== undefined && (perKind.get(e.view.kind) ?? 0) >= limit);
      if (blocked) {
        const key = e.lane ?? `kind:${e.view.kind}`;
        const pos = (queued.get(key) ?? 0) + 1;
        queued.set(key, pos);
        if (e.view.queuePosition !== pos) this.change(e, { queuePosition: pos });
        continue;
      }
      if (e.lane) lanes.add(e.lane);
      perKind.set(e.view.kind, (perKind.get(e.view.kind) ?? 0) + 1);
      this.begin(e);
    }
  }

  private begin(e: Entry): void {
    const { queuePosition: _q, ...rest } = e.view;
    e.view = { ...rest, status: "running", startedAt: new Date().toISOString(), canCancel: e.cancellable, rev: e.view.rev };
    this.announce(e, true);
    const ctx: TaskContext<unknown> = {
      id: e.view.id,
      input: e.input,
      signal: e.abort.signal,
      report: (progress, message) => {
        if (e.view.status !== "running") return; // late output of a stopped process must not overwrite how it ended
        this.change(e, { progress: progress === null ? null : Math.max(0, Math.min(1, progress)), ...(message !== undefined ? said(message, "message") : {}) }, false);
      },
      update: ({ label, ...rest }) => { if (e.view.status === "running") this.change(e, { ...rest, ...(label !== undefined ? said(label, "label") : {}) }); },
      noStopFromHere: () => {
        if (e.abort.signal.aborted) throw e.abort.signal.reason instanceof Error ? e.abort.signal.reason : new Error("已停止");
        e.cancellable = false;
        if (e.view.status === "running" && e.view.canCancel) this.change(e, { canCancel: false });
      },
    };
    const work = e.work ?? e.def!.run;
    // started right away, as Jobs.start() always did (callers may count on what the first lines of the work set up)
    let running: Promise<unknown>;
    try { running = work(ctx); } catch (err) { running = Promise.reject(err); }
    running.then(
      (result) => this.finish(e, "done", { progress: 1, result }),
      (err: unknown) => {
        const stopped = e.abort.signal.aborted;
        // people read the error's own words (a full disk in plain words, whichever program ran into it; a program's
        // name, not its path or stderr); the log keeps everything it said
        if (!stopped) process.stderr.write(`[任务出错] ${e.view.kind}「${e.view.label}」：${err instanceof Error ? (err instanceof AppError || isDiskFull(err) ? err.message : err.stack ?? err.message) : String(err)}\n`);
        const words = errorWords(err);
        this.finish(e, stopped ? "cancelled" : "error", stopped ? said(STOPPED, "message") : words ? said(words, "message") : said(userText(err), "message"));
      },
    ).finally(() => this.pump());
  }

  private finish(e: Entry, status: TaskView["status"], patch: Partial<TaskView>): void {
    if (FINISHED.has(e.view.status)) return;
    const retry = Boolean(e.def?.retry) && status !== "done";
    const { stopping: _s, queuePosition: _q, ...rest } = e.view;
    e.view = patched(rest as TaskView, { ...patch, status, endedAt: new Date().toISOString(), canCancel: false, canRetry: retry, rev: e.view.rev });
    this.announce(e, true);
    for (const w of e.waiters.splice(0)) w({ ...e.view });
    this.scheduleCleanup(e);
  }

  private change(e: Entry, patch: Partial<TaskView>, important = true): void {
    e.view = patched(e.view, patch);
    this.announce(e, important);
  }

  /**
   * a new rev, the event, and the disk (status changes now, progress at most every 1.5 s). The rev comes from
   * nextRev (clock-based): it never goes back, also after a restart that read an older rev from disk.
   */
  /** returns the error when a write to disk failed (it is also logged) */
  private announce(e: Entry, important: boolean): Error | undefined {
    e.view = { ...e.view, rev: nextRev(e.view.rev) };
    this.emit("task", { ...e.view });
    if (!e.persist || !this.disk) return undefined;
    // stopping: a task cut short keeps what was saved last (still open), so the next start says 「上次没做完」
    if (this.stopping && FINISHED.has(e.view.status) && e.view.status !== "done") return undefined;
    if (!important && Date.now() - e.savedAt < SAVE_EVERY_MS) return undefined;
    e.savedAt = Date.now();
    try {
      this.disk.save({ view: { ...e.view, result: undefined }, input: e.input });
      return undefined;
    } catch (err) {
      console.error(`任务没能存盘：${e.view.label}`, err);
      return err instanceof Error ? err : new Error(String(err));
    }
  }

  private scheduleCleanup(e: Entry): void {
    const t = setTimeout(() => this.evict(e.view.id), this.keepMs);
    t.unref?.();
    const done = [...this.tasks.values()].filter((x) => x.view.topic === e.view.topic && FINISHED.has(x.view.status)).sort((a, b) => (a.view.endedAt ?? "").localeCompare(b.view.endedAt ?? ""));
    for (const old of done.slice(0, Math.max(0, done.length - this.keepPerTopic))) this.evict(old.view.id);
  }

  private evict(id: string): void {
    const e = this.tasks.get(id);
    if (!e || !FINISHED.has(e.view.status)) return;
    this.tasks.delete(id);
    const v = e.view;
    this.tombstones.set(id, { id, kind: v.kind, topic: v.topic, label: v.label, status: v.status, endedAt: v.endedAt ?? new Date().toISOString() });
    if (this.tombstones.size > MAX_TOMBSTONES) this.tombstones.delete(this.tombstones.keys().next().value!);
  }
}

/** How a task cleared from memory is told to whoever still asks: ended, and how. */
export function tombstoneView(t: Tombstone): TaskView {
  const at = t.endedAt.slice(11, 16);
  return {
    id: t.id, kind: t.kind, topic: t.topic, label: t.label, status: t.status, progress: t.status === "done" ? 1 : null,
    message: t.status === "done"
      ? `这个任务 ${at}（UTC）就做完了，做完太久已从内存清理，不是丢了：不用重新开始，结果已经在项目里`
      : `这个任务 ${at}（UTC）就结束了（没做成），结束太久已从内存清理：要再做就重新开始`,
    createdAt: t.endedAt, endedAt: t.endedAt, canCancel: false, canRetry: false, rev: 0,
  };
}
