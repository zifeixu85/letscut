import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { nanoid } from "nanoid";
import { diffProjects, type ProjectDiff } from "../core/diff.ts";
import { Project, projectDuration } from "../core/model.ts";
import { applyOps, type OpInput } from "../core/ops.ts";
import { createProject } from "../core/project.ts";
import { diskErrorText } from "./base/json-file.ts";
import { PROJECTS_DIR } from "./config.ts";
import { loadHistory, loadProject, parseProject, PROJECT_FILE, restoreProject, saveProject, unreadableIn, type Unreadable } from "./store-files.ts";
import { AppError } from "./base/app-error.ts";

export type Author = "user" | "codex" | "claude" | "host" | "system";

/** the undo step the edits of a running background job join (ProjectStore.step) */
const jobStep = new AsyncLocalStorage<{ label: string; merge: string }>();

export interface Transaction {
  id: string;
  author: Author;
  label: string;
  at: string;
  /** groups all edits made during one AI turn */
  turnId?: string;
  reason?: string;
  diff: ProjectDiff;
  before: Project;
  afterVersion: number;
  /** edits sent with the same key one after another are one undo step (a background job's progress) */
  merge?: string;
}

export interface TransactionInfo extends Omit<Transaction, "before"> { undone?: boolean }

export interface StoreEvent {
  type: "project";
  project: Project;
  /** set when the project can only be looked at (see ProjectStore.readOnly); only a restore can bring one in */
  readOnly?: string;
  tx?: TransactionInfo;
  reason: "edit" | "undo" | "redo" | "load";
}

const HISTORY_LIMIT = 200;

const info = (t: Transaction): TransactionInfo => {
  const { before: _before, ...rest } = t;
  return rest;
};

type Snapshot = Pick<Loaded, "project" | "undo" | "redo">;

interface Loaded {
  project: Project;
  /** written by a newer version: shown, never written back (store-files.ts PROJECT_FORMAT); says why */
  readOnly?: string;
  /** some undo steps could not be read back (store-files.ts loadHistory): which, for the history list */
  historyNote?: string;
  undo: Transaction[];
  redo: Transaction[];
  /** what the last write that went through put on disk (a failed write brings memory back to this) */
  saved: Snapshot;
  /** the write in progress, if any */
  writing: Promise<void> | null;
  /** edits waiting for a write that includes them (the next one starts when the current one ends) */
  waiting: Array<{ done: () => void; failed: (e: unknown) => void }>;
  /** last read or changed (Date.now()): what has not been used for a while can leave memory (releaseIdle) */
  usedAt: number;
}

/** an entry as it was read (or created): memory and disk the same */
const fresh = (project: Project, undo: Transaction[]): Loaded => ({ project, undo, redo: [], saved: { project, undo, redo: [] }, writing: null, waiting: [], usedAt: Date.now() });

/** Owns all project state. Every write goes through `edit` so UI, in-app agent and MCP hosts share one history. */
/**
 * 编辑后补几步：一笔编辑应用完以后，挂上来的函数可以再补几条 op，和这一笔一起提交、同一步撤销
 * （画布：项目里做出来的东西自动上画布，src/core/canvas/auto-hook.ts）。
 * - 补的 op 直接应用，不再触发钩子，所以钩子自己的改动不会又叫一遍钩子。
 * - 钩子出错只记一行，原来那笔照常提交（画布下次打开时用 backfill 补上）。
 * - backfill、undo、redo 不经过钩子。
 */
export type AfterEdit = (before: Project, after: Project, ops: readonly OpInput[]) => OpInput[];

/** what the project list shows of one project */
export type ProjectSummary = Pick<Project, "id" | "name" | "updatedAt" | "settings"> & { clips: number; assets: number; duration: number; cover?: string; readOnly?: string };

function summarize(p: Project, readOnly?: string): ProjectSummary {
  const cover = p.assets.find((a) => a.kind === "video" || a.kind === "image")?.id;
  return { id: p.id, name: p.name, updatedAt: p.updatedAt, settings: p.settings, clips: p.tracks.reduce((n, t) => n + t.clips.length, 0), assets: p.assets.length, duration: projectDuration(p), cover, ...(readOnly ? { readOnly } : {}) };
}

export class ProjectStore extends EventEmitter {
  private readonly afterEdits: AfterEdit[] = [];

  /** 挂一个编辑后补几步的函数（见 AfterEdit）；同一个函数挂两次只算一次。返回取下它的函数 */
  addAfterEdit(fn: AfterEdit): () => void {
    if (!this.afterEdits.includes(fn)) this.afterEdits.push(fn);
    return () => { const k = this.afterEdits.indexOf(fn); if (k >= 0) this.afterEdits.splice(k, 1); };
  }

  private settle(before: Project, after: Project, ops: readonly OpInput[]): Project {
    let out = after;
    for (const fn of this.afterEdits) {
      try {
        const extra = fn(before, out, ops);
        if (extra.length) out = { ...applyOps(out, extra), version: out.version, updatedAt: out.updatedAt };
      } catch (e) {
        console.warn(`编辑后补几步出错，这一笔照常保存：${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return out;
  }

  private loaded = new Map<string, Loaded>();
  /** the list's summary of each project folder, with the stamp of the file it was made from */
  private readonly summaries = new Map<string, { stamp: string; summary: ProjectSummary | null }>();
  private loading = new Map<string, Promise<Loaded>>();

  constructor(private readonly root = PROJECTS_DIR) {
    super();
  }

  private dir(id: string) {
    if (!/^prj_[A-Za-z0-9_-]+$/.test(id)) throw new AppError("errors.invalidProjectId");
    return join(this.root, id);
  }

  /**
   * Every project that opens, newest first. Each one's summary is kept by its file's size, time and inode and worked out
   * again only when the file changed (a save here writes a new file in place, a sync or restore elsewhere changes it
   * too): with 140 projects the home page no longer reads and parses 14 MB each time.
   */
  async list(): Promise<ProjectSummary[]> {
    await mkdir(this.root, { recursive: true });
    const out: ProjectSummary[] = [];
    const seen = new Set<string>();
    for (const name of await readdir(this.root)) {
      const file = join(this.root, name, PROJECT_FILE);
      // no project.json in this folder (or it went away meanwhile): not a project
      const st = await stat(file).catch(() => null);
      if (!st?.isFile()) continue;
      seen.add(name);
      const stamp = `${st.size}:${st.mtimeMs}:${st.ino}`;
      let kept = this.summaries.get(name);
      if (kept?.stamp !== stamp) {
        // one that cannot be read is not in this list but in unreadable(): the home page shows it there
        const read = parseProject(await readFile(file, "utf8").catch(() => ""));
        kept = { stamp, summary: read.ok ? summarize(read.project, read.readOnly) : null };
        this.summaries.set(name, kept);
      }
      if (kept.summary) out.push({ ...kept.summary, settings: { ...kept.summary.settings } });
    }
    for (const name of this.summaries.keys()) if (!seen.has(name)) this.summaries.delete(name);
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /** The project folders whose project.json cannot be read: what is wrong, and whether the previous copy can come back. */
  async unreadable(): Promise<Unreadable[]> {
    await mkdir(this.root, { recursive: true });
    const out: Unreadable[] = [];
    for (const name of await readdir(this.root)) {
      if (!/^prj_[A-Za-z0-9_-]+$/.test(name) || this.loaded.has(name)) continue;
      const bad = await unreadableIn(join(this.root, name));
      if (bad) out.push(bad);
    }
    return out;
  }

  /** Bring back the previous good copy of a project whose project.json cannot be read (that file stays kept aside). */
  async restore(id: string): Promise<Project> {
    if (this.loaded.has(id)) return this.get(id);
    await restoreProject(this.dir(id));
    const project = await this.get(id);
    const readOnly = await this.readOnly(id);
    this.emit("change", { type: "project", project, reason: "load", ...(readOnly ? { readOnly } : {}) } satisfies StoreEvent);
    return project;
  }

  async create(name: string, settings?: Parameters<typeof createProject>[1]): Promise<Project> {
    const p = createProject(name, settings);
    await mkdir(this.dir(p.id), { recursive: true });
    this.loaded.set(p.id, fresh(p, []));
    await this.persist(p.id);
    return p;
  }

  async get(id: string): Promise<Project> {
    return (await this.load(id)).project;
  }

  /**
   * Why this project can only be looked at, or undefined when it can be changed: one a newer version of the app wrote
   * (store-files.ts PROJECT_FORMAT). The page shows it and greys what would change the project; every change is refused.
   */
  async readOnly(id: string): Promise<string | undefined> {
    return (await this.load(id)).readOnly;
  }

  /** Concurrent first loads share one in-flight read so there is only ever one live entry per project. */
  private load(id: string): Promise<Loaded> {
    const hit = this.loaded.get(id);
    if (hit) {
      hit.usedAt = Date.now();
      return Promise.resolve(hit);
    }
    let p = this.loading.get(id);
    if (!p) {
      p = this.readEntry(id).finally(() => this.loading.delete(id));
      this.loading.set(id, p);
    }
    return p;
  }

  private async readEntry(id: string): Promise<Loaded> {
    const file = join(this.dir(id), PROJECT_FILE);
    if (!existsSync(file)) throw new AppError("errors.projectNotFound", { id }, { status: 404 });
    const { project, written, readOnly } = await loadProject(this.dir(id));
    const history = await loadHistory(this.dir(id), project, written);
    const why = readOnly ?? history.readOnly;
    const entry: Loaded = { ...fresh(project, history.undo), ...(why ? { readOnly: why } : {}), ...(history.note ? { historyNote: history.note } : {}) };
    this.loaded.set(id, entry);
    return entry;
  }

  /**
   * Save what is in memory now; resolves once a write that includes it is on disk (server-base.md
   * 10.3). One write at a time per project: edits that come while one is running wait, and the next write takes the
   * latest state for all of them, so a background job reporting progress writes the files once or twice, not once per
   * report. A write that fails brings memory back to what is on disk, and every edit not on disk yet (this batch and
   * the ones waiting behind it, which were built on it) is reported failed: memory and disk never differ.
   */
  private persist(id: string): Promise<void> {
    const entry = this.loaded.get(id)!;
    const queued = new Promise<void>((done, failed) => entry.waiting.push({ done, failed }));
    if (!entry.writing) this.flush(id, entry);
    return queued;
  }

  private flush(id: string, entry: Loaded): void {
    const batch = entry.waiting.splice(0);
    const state: Snapshot = { project: entry.project, undo: entry.undo, redo: entry.redo };
    entry.writing = saveProject(this.dir(id), state.project, state.undo.slice(-50)).then(
      () => {
        entry.saved = state;
        for (const w of batch) w.done();
      },
      (e: unknown) => {
        console.error(`项目 ${id} 没保存上：`, e);
        Object.assign(entry, entry.saved);
        for (const w of [...batch, ...entry.waiting.splice(0)]) w.failed(e);
      },
    ).finally(() => {
      entry.writing = null;
      if (entry.waiting.length) this.flush(id, entry);
    });
  }

  /** Apply a state change, persist it, and roll the in-memory state back if the disk write fails. */
  private async commit(id: string, entry: Loaded, next: Snapshot): Promise<void> {
    if (entry.readOnly) throw new Error(entry.readOnly);
    Object.assign(entry, next);
    try {
      await this.persist(id);
    } catch (e) {
      // memory is already back to what is on disk (flush)
      throw new AppError("errors.saveFailed", { reason: diskErrorText(e) }, { status: 500, cause: e });
    }
  }

  /**
   * meta.merge: when the latest undo step was sent with the same key, this edit joins it (one undo step takes back
   * all of them), so a background job's progress is one step, not one per write.
   */
  async edit(id: string, ops: OpInput[], meta: { author: Author; label: string; turnId?: string; baseVersion?: number; merge?: string; reason?: string }): Promise<{ project: Project; tx: TransactionInfo }> {
    const step = jobStep.getStore();
    if (step) meta = { ...meta, label: step.label, merge: step.merge };
    const entry = await this.load(id);
    if (meta.baseVersion !== undefined && meta.baseVersion !== entry.project.version) {
      throw new AppError("errors.projectChanged", { now: entry.project.version, base: meta.baseVersion }, { status: 409 });
    }
    const before = entry.project;
    const after = this.settle(before, applyOps(before, ops), ops);
    const top = entry.undo[entry.undo.length - 1];
    const joined = meta.merge !== undefined && top?.merge === meta.merge ? top : undefined;
    const tx: Transaction = joined
      ? { ...joined, label: meta.label, at: after.updatedAt, diff: diffProjects(joined.before, after), afterVersion: after.version }
      : { id: `tx_${nanoid(8)}`, author: meta.author, label: meta.label, at: after.updatedAt, turnId: meta.turnId, diff: diffProjects(before, after), before, afterVersion: after.version, ...(meta.merge !== undefined ? { merge: meta.merge } : {}), ...(meta.reason ? { reason: meta.reason } : {}) };
    const undo = joined ? [...entry.undo.slice(0, -1), tx] : [...entry.undo, tx].slice(-HISTORY_LIMIT);
    await this.commit(id, entry, { project: after, undo, redo: [] });
    const event: StoreEvent = { type: "project", project: after, tx: info(tx), reason: "edit" };
    this.emit("change", event);
    return { project: after, tx: info(tx) };
  }

  /**
   * Run a background job as one undo step called `label`: every edit made inside fn, by whatever code it calls
   * (imports, renderers, workbenches), joins the step while nothing else is edited in between. An edit from elsewhere
   * (the user, an AI turn) is a step of its own, and the job's next edits start a new step after it. Two runs are
   * two steps. A job started inside fn that should be its own step runs its body in a step of its own.
   */
  step<T>(label: string, fn: () => Promise<T>): Promise<T> {
    return jobStep.run({ label, merge: `step_${nanoid(8)}` }, fn);
  }

  /** Undo the latest transaction, or every transaction of the latest AI turn when `turn` is set. */
  async undo(id: string, opts: { turnId?: string } = {}): Promise<Project> {
    const entry = await this.load(id);
    const last = entry.undo[entry.undo.length - 1];
    if (!last) throw new AppError("errors.nothingToUndo", { status: 409 });
    const undo = [...entry.undo];
    const group: Transaction[] = [];
    if (opts.turnId) {
      while (undo.length && undo[undo.length - 1]!.turnId === opts.turnId) group.push(undo.pop()!);
      if (!group.length) throw new AppError("errors.undoLaterFirst", { status: 409 });
    } else group.push(undo.pop()!);
    const oldest = group[group.length - 1]!;
    const current = entry.project;
    const project = { ...oldest.before, version: current.version + 1, updatedAt: new Date().toISOString() };
    const redo = [...entry.redo, { ...oldest, id: `tx_${nanoid(8)}`, before: current, label: group.length > 1 ? `整轮：${oldest.label}` : oldest.label }];
    await this.commit(id, entry, { project, undo, redo });
    this.emit("change", { type: "project", project: entry.project, tx: { ...info(oldest), undone: true }, reason: "undo" } satisfies StoreEvent);
    return entry.project;
  }

  async redo(id: string): Promise<Project> {
    const entry = await this.load(id);
    const redo = [...entry.redo];
    const t = redo.pop();
    if (!t) throw new AppError("errors.nothingToRedo", { status: 409 });
    const current = entry.project;
    const project = { ...t.before, version: current.version + 1, updatedAt: new Date().toISOString() };
    await this.commit(id, entry, { project, undo: [...entry.undo, { ...t, before: current }], redo });
    this.emit("change", { type: "project", project: entry.project, tx: info(t), reason: "redo" } satisfies StoreEvent);
    return entry.project;
  }

  /**
   * Bring in data that was kept elsewhere as if it had always been in the project: the ops apply to the project and to
   * every snapshot in its history, so no undo or redo takes it away and no undo step is added. Only for ops that do not
   * depend on the timeline (setStoryboard moving an old storyboard in); a snapshot the ops do not fit stays as it was.
   */
  async backfill(id: string, ops: OpInput[]): Promise<Project> {
    const entry = await this.load(id);
    const fill = (p: Project): Project => {
      try { return { ...applyOps(p, ops), version: p.version, updatedAt: p.updatedAt }; } catch { return p; }
    };
    const project = applyOps(entry.project, ops);
    await this.commit(id, entry, { project, undo: entry.undo.map((t) => ({ ...t, before: fill(t.before) })), redo: entry.redo.map((t) => ({ ...t, before: fill(t.before) })) });
    this.emit("change", { type: "project", project, reason: "load" } satisfies StoreEvent);
    return project;
  }

  /**
   * Point the project at files that moved (`moved`: old path → new path), as if they had always been there: the project,
   * every undo and redo snapshot. Only strings that are exactly an old path change; no undo step is added (an undo must
   * not bring a path back that is gone). Returns how many places changed (cache-migrate.ts; server-base.md 10.5).
   */
  async replacePaths(id: string, moved: ReadonlyMap<string, string>): Promise<number> {
    const entry = await this.load(id);
    let changed = 0;
    const swap = <T>(v: T): T => {
      if (typeof v === "string") {
        const to = moved.get(v);
        if (to === undefined) return v;
        changed++;
        return to as T;
      }
      if (Array.isArray(v)) {
        let any = false;
        const out = v.map((x) => { const y = swap(x); if (y !== x) any = true; return y; });
        return (any ? out : v) as T;
      }
      if (v && typeof v === "object") {
        let any = false;
        const out: Record<string, unknown> = {};
        for (const [k, x] of Object.entries(v)) { const y = swap(x); if (y !== x) any = true; out[k] = y; }
        return (any ? out : v) as T;
      }
      return v;
    };
    const project = swap(entry.project);
    const undo = entry.undo.map((t) => { const before = swap(t.before); return before === t.before ? t : { ...t, before }; });
    const redo = entry.redo.map((t) => { const before = swap(t.before); return before === t.before ? t : { ...t, before }; });
    if (!changed) return 0;
    await this.commit(id, entry, { project, undo, redo });
    this.emit("change", { type: "project", project, reason: "load" } satisfies StoreEvent);
    return changed;
  }

  async history(id: string): Promise<{ undo: TransactionInfo[]; redo: TransactionInfo[]; note?: string }> {
    const entry = await this.load(id);
    return { undo: entry.undo.map(info).reverse(), redo: entry.redo.map(info).reverse(), ...(entry.historyNote ? { note: entry.historyNote } : {}) };
  }

  /** Permanently remove (used to clean up half-created imports). User-facing deletes go to the Trash instead. */
  async remove(id: string): Promise<void> {
    this.loaded.delete(id);
    await rm(this.dir(id), { recursive: true, force: true });
  }

  /** Forget the in-memory copy (after the folder was moved away). */
  forget(id: string): void {
    this.loaded.delete(id);
  }

  /**
   * Let projects not used for `idleMs` leave memory (with their undo steps beyond what is on disk): not one being written,
   * nor one `keep` says is in use (a task running on it, a window showing it, a chat working in it). The next use reads
   * it back from disk as it was saved. Returns the ids let go.
   */
  releaseIdle(idleMs: number, keep: (id: string) => boolean): string[] {
    const now = Date.now();
    const gone: string[] = [];
    for (const [id, e] of this.loaded) {
      if (now - e.usedAt < idleMs || e.writing || e.waiting.length || keep(id)) continue;
      this.loaded.delete(id);
      gone.push(id);
    }
    return gone;
  }

  /** whether the project is in memory now */
  isLoaded(id: string): boolean {
    return this.loaded.has(id);
  }

  projectDir(id: string): string {
    return this.dir(id);
  }
}
