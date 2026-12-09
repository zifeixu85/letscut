import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { DATA_ROOT } from "./config.ts";
import { aiMode, isDevData } from "./dev-ai.ts";
import { writeAtomic } from "./base/json-file.ts";

/**
 * 开发缓存: in a dev data folder running real AI, a structured call answered once is answered again from
 * `<data folder>/ai-cache/` while everything it was asked is the same — agent, model, effort, web search, the words, the
 * schema and every picture's bytes — so running the same storyboard again costs nothing. Never in the installed app's
 * folder or any other (isDevData); off with AICUT_AI_CACHE=0, skipped for one call with `fresh`. Fake AI is not cached
 * (it is free, and its answers must never come back once real AI is on).
 */
export const devCacheOn = (fresh?: boolean): boolean => !fresh && process.env.AICUT_AI_CACHE !== "0" && isDevData() && aiMode() === "real";

export interface CacheAsk {
  agent: string;
  model?: string;
  effort?: string;
  web: boolean;
  prompt: string;
  schema: unknown;
  images: readonly Buffer[];
}

/** The key of a call: a hash of everything it asks. */
export function devCacheKey(ask: CacheAsk): string {
  const h = createHash("sha256");
  h.update(JSON.stringify([ask.agent, ask.model ?? "", ask.effort ?? "", ask.web, ask.prompt, ask.schema]));
  for (const picture of ask.images) h.update(createHash("sha256").update(picture).digest());
  return h.digest("hex");
}

const fileOf = (key: string) => join(DATA_ROOT, "ai-cache", `${key}.json`);

/** The answer kept for this key, if any. */
export async function devCacheGet(key: string): Promise<unknown> {
  try {
    return (JSON.parse(await readFile(fileOf(key), "utf8")) as { answer?: unknown }).answer;
  } catch {
    return undefined;
  }
}

/** Keep an answer that passed its schema. */
export async function devCachePut(key: string, entry: { agent: string; model?: string; label?: string; answer: unknown }): Promise<void> {
  const file = fileOf(key);
  await mkdir(join(DATA_ROOT, "ai-cache"), { recursive: true });
  await writeAtomic(file, JSON.stringify({ at: new Date().toISOString(), ...entry }));
}
