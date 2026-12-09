import { randomBytes } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { DATA_ROOT } from "../config.ts";
import { writeAtomic } from "../base/json-file.ts";

/**
 * Generations started with own keys: our task id ↔ the service's, kept on disk so a card still finds its result
 * after the app restarts. `client_ref` gives a resubmission the same task, as the platform does, so retrying a card
 * never starts (and pays for) a second generation. Kept for 7 days.
 */

const Rec = z.object({
  id: z.string(), vendor: z.string(), kind: z.enum(["image", "video", "music", "talking"]), vendorTask: z.string(),
  model: z.string(), units: z.number(), ref: z.string().optional(), at: z.number(),
});
export type KeyTask = z.infer<typeof Rec>;

const FILE = () => join(process.env.AICUT_HOME ?? DATA_ROOT, "keys", "tasks.json");
const WEEK = 7 * 24 * 3600_000;

let lock: Promise<unknown> = Promise.resolve();
const locked = <T>(fn: () => Promise<T>): Promise<T> => { const next = lock.then(fn); lock = next.catch(() => {}); return next; };

async function load(): Promise<KeyTask[]> {
  try { return z.array(Rec).parse(JSON.parse(await readFile(FILE(), "utf8"))); } catch { return []; }
}

async function save(all: KeyTask[]): Promise<void> {
  await mkdir(join(FILE(), ".."), { recursive: true });
  await writeAtomic(FILE(), JSON.stringify(all));
}

export const findByRef = (ref: string): Promise<KeyTask | undefined> => locked(async () => (await load()).find((t) => t.ref === ref));
export const findTask = (id: string): Promise<KeyTask | undefined> => locked(async () => (await load()).find((t) => t.id === id));

export function addTask(t: Omit<KeyTask, "id" | "at">): Promise<KeyTask> {
  return locked(async () => {
    const rec: KeyTask = { ...t, id: `kt_${randomBytes(9).toString("base64url")}`, at: Date.now() };
    const kept = (await load()).filter((x) => Date.now() - x.at < WEEK);
    await save([...kept, rec]);
    return rec;
  });
}
