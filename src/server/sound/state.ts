import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { ONLINE_SOURCES, type OnlineSource } from "../../core/sound/online.ts";
import { DATA_ROOT } from "../config.ts";
import { writeAtomic } from "../base/json-file.ts";

/** The plugin's switch, kept in its own file. Off until a person turns it on in the app window. */

const STATE_FILE = join(DATA_ROOT, "online-sounds.json");

const State = z.object({
  enabled: z.boolean().default(false),
  /** when the person read the notice and switched it on */
  agreedAt: z.string().optional(),
  /** a source left out is on */
  sources: z.partialRecord(z.enum(ONLINE_SOURCES), z.boolean()).default({}),
});
export type OnlineState = z.infer<typeof State>;

export async function readOnlineState(): Promise<OnlineState> {
  if (!existsSync(STATE_FILE)) return State.parse({});
  try { return State.parse(JSON.parse(await readFile(STATE_FILE, "utf8"))); } catch { return State.parse({}); }
}

export async function writeOnlineState(patch: { enabled?: boolean; sources?: Partial<Record<OnlineSource, boolean>> }): Promise<OnlineState> {
  const now = await readOnlineState();
  const enabled = patch.enabled ?? now.enabled;
  const next: OnlineState = { ...now, enabled, sources: { ...now.sources, ...patch.sources }, ...(enabled && !now.enabled ? { agreedAt: new Date().toISOString() } : {}) };
  await mkdir(DATA_ROOT, { recursive: true });
  await writeAtomic(STATE_FILE, JSON.stringify(next, null, 2));
  return next;
}

/** A source is on unless the person switched it off. */
export const sourceOn = (s: OnlineState, source: OnlineSource): boolean => s.sources[source] !== false;
