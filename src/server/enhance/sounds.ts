import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { CACHE_DIR } from "../config.ts";
import { vision, visionCapabilities } from "./vision.ts";
import { writeAtomic } from "../base/json-file.ts";

/**
 * What can be heard in a media file, from Apple's sound classifier (300+ classes, on this Mac): 1.5 s windows every
 * 0.75 s with the top three classes. Shared by the editor's AI (analyze_media, find_sounds), the clips workbench
 * (laughter / applause as highlight signals) and the remix workbench (speech vs music vs ambience per shot).
 * Cached per file (path + size + mtime); a 2-hour recording takes about half a minute the first time.
 */

export interface SoundWindow { t: number; d: number; top: Array<{ label: string; confidence: number }> }
export interface SoundEvent { label: string; name: string; start: number; end: number; confidence: number }

/** Chinese names for the classes worth showing; others keep their identifier. */
export const SOUND_NAMES: Record<string, string> = {
  speech: "说话", music: "音乐", singing: "唱歌", laughter: "笑声", applause: "掌声", cheering: "欢呼", crowd: "人群",
  clapping: "拍手", whistling: "口哨", crying_sobbing: "哭声", baby_crying: "婴儿哭", gasp: "惊呼", screaming: "尖叫",
  silence: "安静", wind: "风声", rain: "雨声", water: "水声", traffic_noise: "车流", car_horn: "汽车喇叭",
  dog_bark: "狗叫", cat_meow: "猫叫", bird: "鸟叫", typing: "打字", keyboard_typing: "键盘", door: "门", footsteps: "脚步",
  guitar: "吉他", piano: "钢琴", drum: "鼓", bell: "铃声", telephone: "电话", alarm: "警报", siren: "警笛", engine: "发动机",
};

/** Classes that usually mark a moment worth keeping (reactions) */
export const HIGHLIGHT_SOUNDS = ["laughter", "applause", "cheering", "clapping", "gasp", "screaming", "whistling"];

const inflight = new Map<string, Promise<SoundWindow[] | null>>();

/** Sound windows of a file (seconds from its start), or null when it has no audio or this Mac cannot classify. */
export async function soundWindows(path: string): Promise<SoundWindow[] | null> {
  if (!existsSync(path) || !(await visionCapabilities())?.classifyAudio) return null;
  const st = statSync(path);
  const key = createHash("sha1").update(`${path}|${st.size}|${st.mtimeMs}`).digest("hex").slice(0, 16);
  const file = join(CACHE_DIR, "sounds", `${key}.json`);
  if (existsSync(file)) return JSON.parse(await readFile(file, "utf8")) as SoundWindow[];
  let job = inflight.get(key);
  if (!job) {
    job = (async () => {
      const out = await vision<{ windows: SoundWindow[] }>(["classify-audio", "--in", path]).catch((e: unknown) => {
        // a file without an audio track is not an error for callers
        if (e instanceof Error && /audio|声音|track/i.test(e.message)) return null;
        throw e;
      });
      if (!out) return null;
      await mkdir(join(CACHE_DIR, "sounds"), { recursive: true });
      await writeAtomic(file, JSON.stringify(out.windows));
      return out.windows;
    })().finally(() => inflight.delete(key));
    inflight.set(key, job);
  }
  return job;
}

/**
 * Runs of the given classes (default: reactions) as events: windows where the class is among the top three with
 * at least `minConfidence`, merged when less than `gap` seconds apart, kept when at least `minLength` long.
 */
export function soundEvents(windows: SoundWindow[], opts: { labels?: string[]; minConfidence?: number; gap?: number; minLength?: number; from?: number; to?: number } = {}): SoundEvent[] {
  const labels = new Set(opts.labels ?? HIGHLIGHT_SOUNDS);
  const min = opts.minConfidence ?? 0.5;
  const gap = opts.gap ?? 1;
  const from = opts.from ?? 0, to = opts.to ?? Infinity;
  const open = new Map<string, SoundEvent>();
  const done: SoundEvent[] = [];
  for (const w of windows) {
    if (w.t + w.d <= from || w.t >= to) continue;
    for (const c of w.top) {
      if (!labels.has(c.label) || c.confidence < min) continue;
      const e = open.get(c.label);
      const start = Math.max(from, w.t), end = Math.min(to, w.t + w.d);
      if (e && start - e.end <= gap) { e.end = Math.max(e.end, end); e.confidence = Math.max(e.confidence, c.confidence); continue; }
      if (e) done.push(e);
      open.set(c.label, { label: c.label, name: SOUND_NAMES[c.label] ?? c.label, start, end, confidence: c.confidence });
    }
  }
  done.push(...open.values());
  const r = (n: number) => Math.round(n * 100) / 100;
  return done.filter((e) => e.end - e.start >= (opts.minLength ?? 0.5)).map((e) => ({ ...e, start: r(e.start), end: r(e.end), confidence: r(e.confidence) })).sort((a, b) => a.start - b.start);
}

/** Share of the windows in [from, to) whose top class is each label (e.g. { speech: 0.8, music: 0.15 }). */
export function soundMix(windows: SoundWindow[], from = 0, to = Infinity, minConfidence = 0.5): Record<string, number> {
  const inRange = windows.filter((w) => w.t + w.d > from && w.t < to);
  const count = new Map<string, number>();
  for (const w of inRange) {
    const top = w.top[0];
    if (top && top.confidence >= minConfidence) count.set(top.label, (count.get(top.label) ?? 0) + 1);
  }
  return Object.fromEntries([...count].sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, Math.round((n / Math.max(1, inRange.length)) * 100) / 100]));
}
