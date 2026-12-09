import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { readAnchors, type ProjectAnchor } from "../../core/canvas/anchors.ts";
import type { OpInput } from "../../core/ops.ts";
import { boardFromProject, boardToProject, Storyboard, type Anchor } from "../../core/storyboard/model.ts";
import type { Author, ProjectStore } from "../store.ts";
import { workbenchDir } from "../workbenches.ts";
import { anchorOps } from "./anchors.ts";

/**
 * 分镜存在项目里（project.storyboard，2026-11-11 起，一个项目一份）：每次写入都是项目的一次编辑（setStoryboard），
 * 和时间线共用一份撤销；要和时间线一起变的（放成片）在同一次编辑里，一步撤销。
 * 同一个项目的分镜写入排队进行（读 → 改 → 写不会互相覆盖），每次写入 rev 加一。
 *
 * 11-11 以前的分镜一个一个文件存在 workbenchDir("storyboard")/<id>.json：第一次读到那个项目时搬进项目
 * （ProjectStore.backfill：像一直在项目里一样，不占撤销），旧文件挪到 moved/ 留底。后台任务（画画面、做小样、出片）
 * 整段在 ProjectStore.step 里跑，它写的一切算一步撤销。小样截图等派生文件仍放 workbenchDir("storyboard")/<id>/。
 *
 * 分镜的锚点就是本片资产 project.anchors（和画布共用一份，见 ./anchors.ts）：读出来的分镜里 anchors 是项目的资产，
 * 写的时候分镜改了哪些资产就在同一次编辑里改 project.anchors，分镜自己不再存 anchors。
 *
 * 分镜是剪辑台自己的（不可装卸），所以它的存储放在服务端这边：画布、体检从这里读，不引 src/workbenches/
 * 。分镜台的流程、路由、工具还在 src/workbenches/storyboard/。
 */

const ID = /^sb_[a-z0-9]{8}$/;

export interface WriteMeta {
  /** 撤销记录里写的，比如「分镜：选方向」 */
  label?: string;
  author?: Author;
  /** 对话里 AI 的一轮（撤销整轮时一起撤） */
  turnId?: string;
  /** 和这次分镜改动一起做的时间线操作（同一次编辑，一步撤销） */
  ops?: OpInput[];
  /** 这次改动是从哪一版资产改起的（AI 在旧分镜上做了很久）：只写它自己改的资产，期间画布上的改动不被改回去 */
  anchorsFrom?: readonly Anchor[];
  /** 用户删掉的资产（分镜写资产只加、只改，删要点名） */
  dropAnchors?: readonly string[];
}

interface OldFile { id: string; file: string; updatedAt: string }

export class BoardStore {
  private projects?: ProjectStore;
  /** 分镜 id → 所在的项目（写过、读过的记着；没见过的去项目和旧文件里找） */
  private where = new Map<string, string>();
  /** 旧存储里还没搬进项目的分镜：项目 id → 文件（同一个项目有几份时取最新的） */
  private legacy?: Promise<Map<string, OldFile>>;
  private moving = new Map<string, Promise<Storyboard | undefined>>();
  private queue = new Map<string, Promise<unknown>>();

  constructor(private readonly root = workbenchDir("storyboard")) {}

  /** 接上服务的项目存储（服务启动时；测试里自己接） */
  bind(store: ProjectStore): this {
    if (this.projects !== store) {
      this.projects = store;
      this.where.clear();
      this.legacy = undefined;
    }
    return this;
  }

  private store(): ProjectStore {
    if (!this.projects) throw new Error("分镜还没接上项目存储");
    return this.projects;
  }

  /** 这个分镜的派生文件目录（小样截图） */
  async filesDir(id: string): Promise<string> {
    if (!ID.test(id)) throw new Error("无效的分镜 id");
    const dir = join(this.root, id);
    await mkdir(dir, { recursive: true });
    return dir;
  }

  /** 项目里的分镜；没有就是 undefined（旧存储里有的先搬进来） */
  async byProject(projectId: string): Promise<Storyboard | undefined> {
    const p = await this.store().get(projectId);
    if (p.storyboard) {
      const b = boardFromProject(projectId, { ...p.storyboard, anchors: readAnchors(p) });
      this.where.set(b.id, projectId);
      return b;
    }
    return this.moveIn(projectId);
  }

  async get(id: string): Promise<Storyboard> {
    if (!ID.test(id)) throw new Error("无效的分镜 id");
    const pid = await this.locate(id);
    // a project gone (to the Trash) means the storyboard is gone; any other error (a broken file, a failed move) says what it is
    const b = pid ? await this.byProject(pid).catch((e: unknown) => { if (e instanceof Error && e.message.startsWith("项目不存在")) return undefined; throw e; }) : undefined;
    if (!b || b.id !== id) throw new Error("这个分镜不存在或已删除");
    return b;
  }

  /** 所有项目里的分镜（没搬进项目的旧分镜也算），最近改的在前；读不了的跳过 */
  async list(): Promise<Storyboard[]> {
    const old = await this.legacyIndex();
    const out: Storyboard[] = [];
    for (const { id: pid } of await this.store().list()) {
      try {
        const raw = await this.peek(pid);
        if (raw?.storyboard) out.push(boardFromProject(pid, { ...raw.storyboard, anchors: readAnchors(raw) }));
        else if (old.has(pid)) out.push(Storyboard.parse({ ...JSON.parse(await readFile(old.get(pid)!.file, "utf8")), projectId: pid }));
      } catch {
        // one unreadable storyboard does not break the list
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /** 在项目里开一份分镜（项目里已经有了就不行） */
  create(b: Storyboard, meta: WriteMeta = {}): Promise<Storyboard> {
    if (!ID.test(b.id)) return Promise.reject(new Error("无效的分镜 id"));
    return this.serial(b.projectId, async () => {
      if (await this.byProject(b.projectId)) throw new Error("这个项目已经有分镜了");
      return this.write(b.projectId, undefined, b, { label: `分镜：开始「${b.name}」`, ...meta });
    });
  }

  /**
   * 读 → 改 → 写，同一个项目一次只跑一个；fn 返回新的分镜（不要原地改），原样返回就不写（不多一步撤销）。
   * 分镜在中途被删掉或撤销掉了，写入失败。fn 要快（同步最好）：它跑的时候用户的撤销不排这个队，慢的 fn 会把撤销盖掉。
   */
  async update(id: string, fn: (b: Storyboard) => Storyboard | Promise<Storyboard>, meta: WriteMeta = {}): Promise<Storyboard> {
    const pid = await this.locate(id);
    if (!pid) throw new Error("这个分镜不存在或已删除");
    return this.serial(pid, async () => {
      const cur = await this.get(id);
      const next = await fn(cur);
      if (next === cur && !meta.ops?.length) return cur;
      return this.write(pid, cur, next, meta);
    });
  }

  /** 从项目里拿掉分镜（一步撤销，能撤回来；派生文件留着） */
  async remove(id: string, meta: WriteMeta = {}): Promise<void> {
    const pid = await this.locate(id);
    if (!pid) return;
    await this.serial(pid, async () => {
      const cur = await this.byProject(pid);
      if (cur?.id !== id) return;
      // the assets stay in the project (an old project's, kept in the storyboard until now, move up first)
      const keep = anchorOps(await this.store().get(pid), [], []).ops;
      await this.store().edit(pid, [...(meta.ops ?? []), ...keep, { type: "setStoryboard", storyboard: null }], { author: meta.author ?? "system", label: meta.label ?? "分镜：拿掉", ...(meta.turnId ? { turnId: meta.turnId } : {}) });
    });
  }

  private async write(pid: string, cur: Storyboard | undefined, next: Storyboard, meta: WriteMeta): Promise<Storyboard> {
    // read just before the edit: what the canvas changed meanwhile is kept
    const assets = anchorOps(await this.store().get(pid), meta.anchorsFrom ?? cur?.anchors ?? [], next.anchors, meta.dropAnchors);
    const b = Storyboard.parse({ ...next, projectId: pid, anchors: assets.list, rev: Math.max(cur?.rev ?? 0, next.rev) + 1, updatedAt: new Date().toISOString() });
    await this.store().edit(pid, [...(meta.ops ?? []), ...assets.ops, { type: "setStoryboard", storyboard: boardToProject(b) }], { author: meta.author ?? "system", label: meta.label ?? "分镜：更新", ...(meta.turnId ? { turnId: meta.turnId } : {}) });
    this.where.set(b.id, pid);
    return b;
  }

  private serial<T>(pid: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queue.get(pid) ?? Promise.resolve();
    // the write before failed: its own caller got that error; this write goes ahead all the same
    const run = prev.catch(() => undefined).then(fn);
    // the tail only keeps the next write in line: this write's failure reaches its own caller through run
    const tail = run.catch(() => undefined);
    this.queue.set(pid, tail);
    void tail.then(() => { if (this.queue.get(pid) === tail) this.queue.delete(pid); });
    return run;
  }

  /** 分镜在哪个项目：记着的；没有就翻旧文件，再翻每个项目 */
  private async locate(id: string): Promise<string | undefined> {
    const hit = this.where.get(id);
    if (hit) return hit;
    for (const [pid, old] of await this.legacyIndex()) if (old.id === id) return pid;
    for (const { id: pid } of await this.store().list()) {
      // a project that cannot be read now does not hold this board: look in the next one
      const raw = await this.peek(pid).catch(() => undefined);
      if (raw?.storyboard?.id === id) {
        this.where.set(id, pid);
        return pid;
      }
    }
    return undefined;
  }

  /** 直接读项目文件里的分镜和资产（不把每个项目都载进内存；写入是原子的，读到的是完整的一版） */
  private async peek(pid: string): Promise<{ storyboard?: Record<string, unknown>; anchors?: unknown } | undefined> {
    const file = join(this.store().projectDir(pid), "project.json");
    if (!existsSync(file)) return undefined;
    return JSON.parse(await readFile(file, "utf8")) as { storyboard?: Record<string, unknown>; anchors?: unknown };
  }

  // ---------- 11-11 以前的分镜：搬进项目 ----------

  private legacyIndex(): Promise<Map<string, OldFile>> {
    this.legacy ??= (async () => {
      const out = new Map<string, OldFile>();
      const names = existsSync(this.root) ? await readdir(this.root) : [];
      for (const n of names) {
        if (!n.endsWith(".json") || !ID.test(n.slice(0, -5))) continue;
        const file = join(this.root, n);
        try {
          const raw = JSON.parse(await readFile(file, "utf8")) as { id?: string; projectId?: string; updatedAt?: string };
          if (!raw.projectId || raw.id !== n.slice(0, -5)) continue;
          const seen = out.get(raw.projectId);
          if (!seen || seen.updatedAt < (raw.updatedAt ?? "")) out.set(raw.projectId, { id: raw.id, file, updatedAt: raw.updatedAt ?? "" });
        } catch {
          // a broken old file is left where it is
        }
      }
      return out;
    })();
    return this.legacy;
  }

  /** 同一个项目同时只搬一次 */
  private moveIn(pid: string): Promise<Storyboard | undefined> {
    let m = this.moving.get(pid);
    if (!m) {
      m = this.migrate(pid).finally(() => this.moving.delete(pid));
      this.moving.set(pid, m);
    }
    return m;
  }

  private async migrate(pid: string): Promise<Storyboard | undefined> {
    const index = await this.legacyIndex();
    const old = index.get(pid);
    if (!old) return undefined;
    const p = await this.store().get(pid);
    if (p.storyboard) return boardFromProject(pid, { ...p.storyboard, anchors: readAnchors(p) });
    const parsed = Storyboard.parse({ ...JSON.parse(await readFile(old.file, "utf8")), projectId: pid });
    // its anchors join the project's assets (the canvas may have some already: those stay as they are)
    const have = readAnchors(p);
    const anchors: ProjectAnchor[] = [...have, ...parsed.anchors.filter((a) => !have.some((x) => x.id === a.id)).map((a) => ({ ...a, rev: 1 }))];
    const b = Storyboard.parse({ ...parsed, anchors });
    // as if it had always been in the project: no undo step, no undo takes it away
    await this.store().backfill(pid, [...(parsed.anchors.length ? [{ type: "setAnchors" as const, anchors: anchors as unknown as Record<string, unknown>[] }] : []), { type: "setStoryboard", storyboard: boardToProject(b) }]);
    index.delete(pid);
    this.where.set(b.id, pid);
    await mkdir(join(this.root, "moved"), { recursive: true });
    await rename(old.file, join(this.root, "moved", `${b.id}.json`)).catch((e: unknown) => console.warn(`storyboard: ${old.file} moved into the project but the old file stayed`, e));
    return b;
  }
}

let shared: BoardStore | undefined;
/** 服务里唯一的一份（路由和 AI 工具共用）；服务启动时 bind 上项目存储 */
export const boards = (): BoardStore => (shared ??= new BoardStore());
