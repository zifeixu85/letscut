import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_ROOT } from "../config.ts";
import { Voices } from "./hub.ts";

/**
 * The app's one voice hub, in <data>/voices. 我的录音, cloned voices and lines already read used to live in 多语言台's
 * folder: the first start copies them over (the originals stay, so an older app version still finds them).
 */

const MARK = "copied-from-localize.json";
/** what 多语言台 kept, and where it goes in the hub */
const LEGACY: Array<[from: string, to: string]> = [["recordings", "recordings"], ["cloned-voices.json", "cloned-voices.json"], ["dub-cache", "lines"]];

/**
 * Copy 多语言台's voice data into the hub folder, once. Each part is copied under a temporary name first, so a copy
 * cut short is done again on the next start instead of passing for a finished one.
 */
export function adoptLocalizeVoices(from: string, to: string): string[] {
  mkdirSync(to, { recursive: true });
  if (existsSync(join(to, MARK))) return [];
  const copied: string[] = [];
  for (const [a, b] of LEGACY) {
    const src = join(from, a);
    const dst = join(to, b);
    if (!existsSync(src) || existsSync(dst)) continue;
    rmSync(`${dst}.part`, { recursive: true, force: true });
    cpSync(src, `${dst}.part`, { recursive: true });
    renameSync(`${dst}.part`, dst);
    copied.push(a);
  }
  writeFileSync(join(to, MARK), JSON.stringify({ from, at: new Date().toISOString(), copied }, null, 1));
  return copied;
}

let shared: Voices | null = null;

export function sharedVoices(): Voices {
  if (!shared) {
    const dir = join(DATA_ROOT, "voices");
    try {
      adoptLocalizeVoices(join(DATA_ROOT, "workbenches", "localize"), dir);
    } catch (e) {
      // nothing is lost (the originals stay): it is tried again on the next start
      process.stderr.write(`[voices] 没能搬过多语言台的录音和复刻声音：${e instanceof Error ? e.message : String(e)}\n`);
    }
    shared = new Voices(dir, {}, DATA_ROOT);
  }
  return shared;
}

/** For tests: use this hub instead (services with a mocked platform). */
export function useSharedVoices(v: Voices | null): void {
  shared = v;
}

export { Voices } from "./hub.ts";
