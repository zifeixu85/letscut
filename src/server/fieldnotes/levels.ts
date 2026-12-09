import { createHash } from "node:crypto";
import { spawnTracked } from "../process.ts";
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { US, clipEnd, type Asset, type Project } from "../../core/model.ts";
import type { LevelFn } from "../../core/fieldnotes/sync.ts";
import { CACHE_DIR } from "../config.ts";
import { FFMPEG } from "../media.ts";
import { writeAtomic } from "../base/json-file.ts";

/**
 * Voice loudness per video frame for the voiceprint orb, like build-data.mjs of the 16:9 engine: RMS of each
 * 1/30 s of the voice (mono, 16 kHz), scaled so 70 % of the loudest frame is full. Each voice file is
 * measured once (cached by file and modification time); the timeline level is read through the voice clips,
 * so it follows cuts. The scale comes from the voice files, not the timeline, so cutting a sentence does
 * not change the level anywhere else.
 */

const FPS = 30;
const RATE = 16_000;
const DIR = join(CACHE_DIR, "fieldnotes", "levels");
const memory = new Map<string, Float32Array>();
/** measured files by path (with the size and time they had), for the synchronous read used inside an edit */
const byPath = new Map<string, { stamp: string; rms: Float32Array }>();
const stampOf = (path: string) => { const st = statSync(path); return `${st.size}|${st.mtimeMs}`; };
/** the measurement of a file if it is still the file that was measured */
const measured = (path: string) => { const hit = byPath.get(path); return hit && existsSync(path) && hit.stamp === stampOf(path) ? hit.rms : undefined; };

/** The file as 32-bit float mono samples at RATE. */
function decodeMono(path: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawnTracked(FFMPEG, ["-v", "error", "-i", path, "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-"], { stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.setEncoding("utf8").on("data", (s: string) => { err = (err + s).slice(-2000); });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`读取人声失败：${err.trim() || `退出码 ${code}`}`))));
  });
}

async function fileRms(path: string): Promise<Float32Array> {
  const st = await stat(path);
  const key = createHash("sha1").update(`${path}|${st.size}|${st.mtimeMs}`).digest("hex").slice(0, 16);
  const hit = memory.get(key);
  if (hit) { byPath.set(path, { stamp: `${st.size}|${st.mtimeMs}`, rms: hit }); return hit; }
  const cached = join(DIR, `${key}.f32`);
  if (existsSync(cached)) {
    const buf = await readFile(cached);
    const arr = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    memory.set(key, arr);
    byPath.set(path, { stamp: `${st.size}|${st.mtimeMs}`, rms: arr });
    return arr;
  }
  const pcm = await decodeMono(path);
  const f32 = new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength));
  const per = RATE / FPS;
  const frames = Math.ceil(f32.length / per);
  const rms = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const a = Math.floor(f * per), z = Math.min(f32.length, Math.floor((f + 1) * per));
    let sum = 0;
    for (let i = a; i < z; i++) sum += f32[i]! * f32[i]!;
    rms[f] = z > a ? Math.sqrt(sum / (z - a)) : 0;
  }
  await mkdir(DIR, { recursive: true });
  await writeAtomic(cached, Buffer.from(rms.buffer));
  memory.set(key, rms);
  byPath.set(path, { stamp: `${st.size}|${st.mtimeMs}`, rms });
  return rms;
}

const voiceOf = (p: Project) => {
  const voice = p.tracks.filter((t) => t.kind === "voice" && !t.muted);
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const used = [...new Set(voice.flatMap((t) => t.clips.map((c) => c.assetId)).filter((x): x is string => Boolean(x)))].map((id) => assets.get(id)).filter((a): a is Asset => Boolean(a) && a!.kind !== "image");
  return { clips: voice.flatMap((t) => t.clips).filter((c) => c.volume > 0), used };
};

/** Measure the voice files of `p` that have not been measured yet. */
export async function warmLevels(p: Project): Promise<void> {
  const todo = [...new Set(voiceOf(p).used.filter((a) => existsSync(a.path) && !measured(a.path)).map((a) => a.path))];
  // a few decoders at a time: a storyboard has a file per sentence
  for (let i = 0; i < todo.length; i += 6) await Promise.all(todo.slice(i, i + 6).map((f) => fileRms(f)));
}

/**
 * Level function from the voice files measured so far (synchronous, for use inside an edit); files not measured
 * yet count as silent and are listed in `missing`. Levels are read at exact times (`from` + k / 30 s) through
 * the voice clips, so the same stretch of voice gives the same numbers wherever it sits on the timeline.
 */
export function cachedLevels(p: Project): { level: LevelFn; missing: string[] } {
  const { clips, used } = voiceOf(p);
  const rms = new Map<string, Float32Array>();
  const missing: string[] = [];
  for (const a of used) {
    const r = measured(a.path);
    if (r) rms.set(a.id, r); else missing.push(a.path);
  }
  let peak = 0;
  for (const r of rms.values()) for (const x of r) if (x > peak) peak = x;
  const ref = peak * 0.7 || 1;
  const heard = clips.filter((c) => c.assetId && rms.has(c.assetId)).sort((x, y) => x.start - y.start);
  const at = (t: number): number => {
    const us = t * US;
    let energy = 0;
    for (const c of heard) {
      if (c.start > us) break;
      if (us >= clipEnd(c)) continue;
      // the bias keeps exact half frames from rounding either way with float noise (same voice → same numbers)
      const src = Math.round(((c.in + (us - c.start) * c.speed) / US) * FPS + 1e-6);
      const v = (rms.get(c.assetId!)![src] ?? 0) * c.volume;
      energy += v * v;
    }
    return Math.round(Math.min(1, Math.sqrt(energy) / ref) * 100);
  };
  return { level: (from, count) => Array.from({ length: Math.max(0, count) }, (_, k) => (from + k / FPS < 0 ? 0 : at(from + k / FPS))), missing };
}

/** Level function over the timeline of `p` (voice tracks only), measuring files as needed. */
export async function timelineLevels(p: Project): Promise<LevelFn> {
  await warmLevels(p);
  return cachedLevels(p).level;
}
