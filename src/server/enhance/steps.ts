import { existsSync } from "node:fs";
import { readdir, rename, rm, stat } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { inside } from "../base/paths.ts";
import { z } from "zod";
import { jsonFile } from "../base/json-file.ts";
import { nanoid } from "nanoid";
import { CACHE_DIR } from "../config.ts";

/**
 * A cached helper step of 画面声音增强 (stabilized frames, masks, interpolated frames): a file and its result next to it
 * (`<file>.json`). Reused only when both are there. The result is written first and the file renamed into place last,
 * so a step cut off between the two (the app stopped) is made again — before 2026-11-13 the file came first and such a
 * step was read back with a null result: a stabilized clip then counted as not zoomed, and a tracked mosaic box landed
 * off what it should hide, without an error.
 */
export async function cachedStep<T>(file: string, make: (tmp: string) => Promise<T>): Promise<{ result: T; cached: boolean }> {
  // the step's answer as the tool gave it (any JSON): written whole, a damaged one counts as missing
  const answer = jsonFile<unknown>({ path: `${file}.json`, schema: z.unknown(), fallback: () => undefined });
  if (existsSync(file) && existsSync(answer.path)) {
    const kept = await answer.inspect();
    if (!kept.damaged) return { result: kept.value as T, cached: true };
  }
  const tmp = tempIn(dirname(file), extname(file));
  try {
    const result = await make(tmp);
    await answer.write(result ?? null);
    await rename(tmp, file);
    return { result, cached: false };
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** where 画面声音增强 keeps what it made: the only folder its clean-up looks in */
export const ENHANCED_DIR = join(CACHE_DIR, "enhanced");

/**
 * A temporary name in `dir` for something being written, renamed into place when done: hidden, with this process's id
 * (".part-<pid>-<random>.mp4" for a result, ".<pid>-<random>.mp4" for a helper step), so what a stopped app left can be
 * told from what this one is writing.
 */
export function tempIn(dir: string, ext: string, kind: "step" | "part" = "step"): string {
  return join(dir, `.${kind === "part" ? "part-" : ""}${process.pid}-${nanoid(6)}${ext}`);
}

const WITH_PID = /^\.(?:part-)?(\d+)-[\w-]{6}\.\w+$/;
/** names written before the process id was in them (2026-11-13): judged by age */
const OLD = /^\.(?:part-)?[\w-]{6}\.\w+$/;
/** an old-style temporary file older than this was left by an app that stopped: nothing takes that long to write */
export const OLD_TEMP_MS = 6 * 3600_000;

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}

/**
 * Remove the temporary files an app that stopped left in `dir` (inside ENHANCED_DIR only; nothing else is looked at):
 * named with a process that is gone, or old-style and older than OLD_TEMP_MS. This process's own are left alone.
 */
export async function dropStaleTemps(dir: string, now = Date.now()): Promise<string[]> {
  if (!inside(ENHANCED_DIR, dir) && resolve(dir) !== resolve(ENHANCED_DIR)) return [];
  const dropped: string[] = [];
  // a folder that is not there has nothing to clean
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const pid = Number(WITH_PID.exec(name)?.[1]);
    let stale = false;
    if (pid) stale = pid !== process.pid && !alive(pid);
    else if (OLD.test(name)) {
      // gone meanwhile (another clean-up, the step that wrote it): nothing to remove
      const info = await stat(join(dir, name)).catch(() => null);
      stale = Boolean(info) && now - info!.mtimeMs > OLD_TEMP_MS;
    }
    if (!stale) continue;
    await rm(join(dir, name), { force: true }).then(() => dropped.push(name), (e: unknown) => console.error("没能删掉上次没做完留下的临时文件", name, e));
  }
  return dropped;
}

let swept = false;
/** Once per run: every folder under ENHANCED_DIR (results and helper steps); then each run cleans its own two folders. */
export async function sweepStaleTemps(): Promise<void> {
  if (swept) return;
  swept = true;
  // no cache/enhanced yet: nothing was ever made, nothing to clean
  const subs = await readdir(ENHANCED_DIR, { withFileTypes: true }).catch(() => []);
  for (const d of subs) if (d.isDirectory()) await dropStaleTemps(join(ENHANCED_DIR, d.name));
}
