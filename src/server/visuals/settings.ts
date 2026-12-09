import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { DATA_ROOT } from "../config.ts";
import { writeAtomic } from "../base/json-file.ts";

/**
 * Settings of the visual tools: footage folders the AI may pick B-roll from, and optional API keys for
 * online stock libraries (Pexels, Pixabay). Kept in their own file so the app settings stay untouched.
 * Keys never leave this machine except in requests to that provider's own API. (Lip-sync for a talking photo
 * goes through 平台, which holds those services' accounts.)
 */

export const VisualSettings = z.object({
  /** folders of the user's own footage library (read-only) */
  brollFolders: z.array(z.string()).default([]),
  pexelsKey: z.string().trim().max(200).optional(),
  pixabayKey: z.string().trim().max(200).optional(),
});
export type VisualSettings = z.infer<typeof VisualSettings>;

const FILE = join(DATA_ROOT, "visuals.json");

export async function readVisualSettings(): Promise<VisualSettings> {
  if (!existsSync(FILE)) return VisualSettings.parse({});
  try { return VisualSettings.parse(JSON.parse(await readFile(FILE, "utf8"))); } catch { return VisualSettings.parse({}); }
}

export async function writeVisualSettings(patch: Partial<VisualSettings>): Promise<VisualSettings> {
  const next = VisualSettings.parse({ ...(await readVisualSettings()), ...patch });
  await mkdir(DATA_ROOT, { recursive: true });
  await writeAtomic(FILE, JSON.stringify(next, null, 2), 0o600);
  return next;
}

/** What the UI may see: keys are reported as set / not set, never echoed back. */
export function publicVisualSettings(s: VisualSettings) {
  return { brollFolders: s.brollFolders, pexels: Boolean(s.pexelsKey), pixabay: Boolean(s.pixabayKey) };
}
