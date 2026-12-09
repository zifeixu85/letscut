import { join } from "node:path";
import { nanoid } from "nanoid";
import { z } from "zod";
import { jsonFile } from "../base/json-file.ts";
import type { Services } from "../services.ts";
import { readUsage, recordUsage, type UsageEntry } from "../usage.ts";
import { UNSURE_SUFFIX } from "./lines.ts";

/**
 * Paid reads under way (task-runner.md 十 V1). The voice services take no idempotency key (百炼's speech synthesis has
 * none), so a read the server was stopped in the middle of may have been paid with nothing in the ledger: after the
 * restart the line is read again from the voice's cache for nothing, or paid again. Before a paid read is sent a note
 * goes in the project (voice-reading.json); it goes when the read is in the ledger, or ended without being paid. Notes
 * an earlier run of the server left are written in the ledger when it starts again: as 可能已扣费, unless the line's asset
 * is in the project — then it was read and placed, so paid for sure, and goes in as an ordinary line (账本里
 * 「可能」和「确定」要分得开).
 */

type Entry = Omit<UsageEntry, "at">;
const Note = z.object({ run: z.string(), asset: z.string(), entry: z.record(z.string(), z.unknown()) });
type Notes = Record<string, z.infer<typeof Note>>;
const notesOf = (projectDir: string) => jsonFile<Notes>({ path: join(projectDir, "voice-reading.json"), schema: z.record(z.string(), Note), fallback: () => ({}) });

/** this run of the server: one per Services (a test's restart is a new one) */
const runs = new WeakMap<Services, string>();
function runOf(services: Services): string {
  const known = runs.get(services);
  if (known) return known;
  const run = nanoid(8);
  runs.set(services, run);
  return run;
}

/**
 * Note a paid read of the line that becomes `assetId`, with what it may have cost (marked 可能已扣费). The note has a
 * ref of its own, so a read paid twice (cut off, then read again) shows both. Returns what ends it.
 */
export async function notePaidRead(services: Services, projectId: string, assetId: string, entry: Entry): Promise<() => Promise<void>> {
  const file = notesOf(services.store.projectDir(projectId));
  const id = nanoid(8);
  await file.update((n) => ({ ...n, [id]: { run: runOf(services), asset: `asset:${assetId}`, entry: { ...entry, ref: `reading:${assetId}:${id}` } } }));
  return async () => { await file.update((n) => Object.fromEntries(Object.entries(n).filter(([k]) => k !== id))); };
}

/**
 * When the server starts again: every note an earlier run left goes in the ledger, unless the line is in it already
 * (read and recorded, only the note was left): an ordinary line when its asset is in the project (read, placed, paid),
 * else as 可能已扣费. Says how many.
 */
export async function settleInterruptedReads(services: Services, projectId: string): Promise<number> {
  const dir = services.store.projectDir(projectId);
  const file = notesOf(dir);
  const run = runOf(services);
  const left = Object.entries(await file.read()).filter(([, n]) => n.run !== run);
  if (!left.length) return 0;
  const recorded = new Set((await readUsage(dir)).map((e) => e.ref));
  const project = await services.store.get(projectId).catch((e: unknown) => {
    // the project cannot be read: no line is taken as placed, so each stays 可能已扣费
    console.warn(`配音：读不到项目 ${projectId}，中断的配音都记成可能已扣费`, e);
    return null;
  });
  const placed = new Set(project?.assets.map((a) => `asset:${a.id}`) ?? []);
  let n = 0;
  for (const [, note] of left) {
    if (recorded.has(note.asset) || recorded.has(String(note.entry.ref))) continue;
    const entry = note.entry as Entry;
    // read and placed: the line create_voiceover would have written, at what the read was priced
    await recordUsage(dir, placed.has(note.asset) ? { ...entry, ref: note.asset, ...(entry.label ? { label: entry.label.replace(UNSURE_SUFFIX, "") } : {}) } : entry);
    n++;
  }
  const done = new Set(left.map(([id]) => id));
  await file.update((cur) => Object.fromEntries(Object.entries(cur).filter(([id]) => !done.has(id))));
  return n;
}
