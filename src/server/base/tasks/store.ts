import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { TaskView } from "./types.ts";
import { writeAtomicSync } from "../json-file.ts";

/** A task as kept on disk: what the page saw (without the result) and the input to run it again. */
export interface Persisted { view: TaskView; input?: unknown }

const File = z.object({
  topic: z.string(),
  // input may be absent: a task without input is written without the key (JSON drops undefined), and must read back
  tasks: z.array(z.object({ view: z.custom<TaskView>((v) => Boolean(v) && typeof v === "object" && typeof (v as TaskView).id === "string"), input: z.unknown().optional() })),
});
type File = z.infer<typeof File>;

/** tasks kept per topic on disk, newest first; open ones are never dropped */
const KEEP_ON_DISK = 100;
const VERSION = 1;

/**
 * One JSON file per topic under `dir` (`<data folder>/tasks/` in the app).
 *
 * Writes are synchronous (a temporary file and a rename, a few ms): when TaskRunner.start() returns, the task is on
 * disk, before its work — and any spending — begins (2026-11-13: a task started and the process ended at once was
 * lost). Being synchronous, two writes of a topic can never land out of order; each writes this process's whole copy
 * of the topic. Same format as jsonFile (`schemaVersion` beside the data); a file that cannot be read is kept as a
 * copy and the topic starts empty, as jsonFile does.
 */
export class TaskDisk {
  private readonly topics = new Map<string, Persisted[]>();

  constructor(readonly dir: string) {}

  private fileOf(topic: string): string {
    return join(this.dir, `${topic.replace(/[^\w.-]+/g, "_").slice(0, 60)}-${createHash("sha1").update(topic).digest("hex").slice(0, 8)}.json`);
  }

  private list(topic: string): Persisted[] {
    let l = this.topics.get(topic);
    if (!l) {
      l = read(this.fileOf(topic))?.tasks ?? [];
      this.topics.set(topic, l);
    }
    return l;
  }

  /** put one task in (or replace it), keeping the newest finished ones; throws when it cannot be written */
  save(p: Persisted): void {
    const topic = p.view.topic;
    const all = [p, ...this.list(topic).filter((t) => t.view.id !== p.view.id)].sort((a, b) => b.view.createdAt.localeCompare(a.view.createdAt));
    const open = all.filter((t) => !t.view.endedAt);
    const ended = all.filter((t) => t.view.endedAt).slice(0, Math.max(0, KEEP_ON_DISK - open.length));
    const next = [...open, ...ended];
    this.write(topic, next);
    this.topics.set(topic, next);
  }

  remove(topic: string, id: string): void {
    const next = this.list(topic).filter((t) => t.view.id !== id);
    this.write(topic, next);
    this.topics.set(topic, next);
  }

  /** every task of every topic, oldest first */
  readAll(): Persisted[] {
    if (!existsSync(this.dir)) return [];
    const out: Persisted[] = [];
    for (const name of readdirSync(this.dir)) {
      if (!/\.json$/.test(name)) continue;
      const f = read(join(this.dir, name));
      if (!f?.topic) continue;
      this.topics.set(f.topic, f.tasks);
      out.push(...f.tasks);
    }
    return out.sort((a, b) => a.view.createdAt.localeCompare(b.view.createdAt));
  }

  private write(topic: string, tasks: Persisted[]): void {
    mkdirSync(this.dir, { recursive: true });
    const path = this.fileOf(topic);
    writeAtomicSync(path, JSON.stringify({ schemaVersion: VERSION, topic, tasks }));
  }
}

/** a topic file, or null when there is none; one that cannot be read is kept beside as a copy */
function read(path: string): File | null {
  if (!existsSync(path)) return null;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const { schemaVersion: _v, ...rest } = raw;
    return File.parse(rest);
  } catch (e) {
    console.error(`任务记录读不了，留了副本：${path}`, e);
    try { copyFileSync(path, `${path}.unreadable-${Date.now()}`); } catch { /* the copy is a courtesy; the error is logged above */ }
    return null;
  }
}
