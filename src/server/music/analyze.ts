import { createHash } from "node:crypto";
import { spawnTracked } from "../process.ts";
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { barLines, type MusicGrid, type MusicShape } from "../../core/music/fit.ts";
import { analyzeBeats, fft } from "../../core/music/beats.ts";
import { CACHE_DIR } from "../config.ts";
import { FFMPEG } from "../media.ts";
import { writeAtomic } from "../base/json-file.ts";

/**
 * What a piece of music looks like to the fitter: its beat grid (the remix workbench's analyzeBeats, reused as is),
 * whether it really ends (a decay after its last hit) and one feature vector per bar (pitch classes + loudness) to
 * find bars that sound alike. Cached per file.
 */

export const RATE = 22_050;
const MAX_SECONDS = 900;
const VERSION = 1;

/** Mono float samples of a file at RATE (at most MAX_SECONDS). */
export function decodeMono(path: string, seconds = MAX_SECONDS): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const child = spawnTracked(FFMPEG, ["-v", "error", "-nostdin", "-t", String(seconds), "-i", path, "-vn", "-ac", "1", "-ar", String(RATE), "-f", "f32le", "pipe:1"], { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let err = "";
    child.stdout.on("data", (d: Buffer) => chunks.push(d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => { err += d; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`读不出音乐：${err.trim().slice(0, 200) || `ffmpeg ${code}`}`));
      const buf = Buffer.concat(chunks);
      resolve(new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4)));
    });
  });
}

const HOP = Math.round(RATE * 0.05);

/** RMS of each 50 ms frame. */
export function rmsFrames(x: Float32Array): Float32Array {
  const n = Math.floor(x.length / HOP);
  const out = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    let s = 0;
    for (let i = k * HOP; i < (k + 1) * HOP; i++) s += x[i]! * x[i]!;
    out[k] = Math.sqrt(s / HOP);
  }
  return out;
}

/**
 * The music's ending: the last frame still near its body level is its last hit; when a decay of at least a second
 * follows and the very end is quiet, it ends; when it is still loud at the end it just stops (no ending).
 */
export function detectEnding(rms: Float32Array): MusicShape["ending"] {
  const peak = rms.reduce((m, v) => Math.max(m, v), 0);
  if (peak <= 0) return undefined;
  const loud = [...rms].filter((v) => v > peak * 0.05).sort((a, b) => a - b);
  const body = loud[Math.floor(loud.length / 2)] ?? peak;
  let end = rms.length - 1;
  while (end > 0 && rms[end]! < body * 0.01) end--;
  // the last frame still at (about) the body level: where the final decay starts
  let hit = end;
  while (hit > 0 && rms[hit]! < body * 0.7) hit--;
  const frame = 1e6 * HOP / RATE;
  const tail = (end - hit) * frame;
  const last = rms.slice(Math.max(0, end - 10), end + 1);
  const lastLevel = last.reduce((s, v) => s + v, 0) / Math.max(1, last.length);
  if (tail < 1e6 || lastLevel > body * 0.25) return undefined;
  return { at: Math.round(hit * frame), tail: Math.round(tail) };
}

const FFT = 4096;

/** Per bar: 12 pitch-class strengths (65 Hz–4 kHz, unit length) and the bar's loudness. */
export function barFeatures(x: Float32Array, grid: MusicGrid): number[][] {
  const lines = barLines(grid);
  const win = Float64Array.from({ length: FFT }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT - 1)));
  const pitchOf = new Int8Array(FFT / 2).fill(-1);
  for (let b = 1; b < FFT / 2; b++) {
    const f = (b * RATE) / FFT;
    if (f >= 65 && f <= 4000) pitchOf[b] = ((Math.round(12 * Math.log2(f / 440)) % 12) + 12 + 9) % 12;
  }
  return lines.map((start, k) => {
    const s0 = Math.floor((start / 1e6) * RATE);
    const s1 = Math.min(x.length, Math.floor(((lines[k + 1] ?? grid.duration) / 1e6) * RATE));
    const chroma = new Array<number>(12).fill(0);
    let energy = 0, frames = 0;
    for (let at = s0; at + FFT <= s1; at += Math.max(FFT, Math.floor((s1 - s0) / 8))) {
      const re = new Float64Array(FFT), im = new Float64Array(FFT);
      for (let i = 0; i < FFT; i++) { re[i] = x[at + i]! * win[i]!; energy += x[at + i]! * x[at + i]!; }
      fft(re, im);
      for (let bin = 1; bin < FFT / 2; bin++) {
        const p = pitchOf[bin]!;
        if (p >= 0) chroma[p]! += Math.hypot(re[bin]!, im[bin]!);
      }
      frames++;
    }
    const norm = Math.hypot(...chroma) || 1;
    const level = frames ? Math.sqrt(energy / (frames * FFT)) : 0;
    return [...chroma.map((c) => c / norm), level * 4];
  });
}

/** Grid, ending and bar features of a music file (cached by path, size and modification time). */
export async function analyzeMusic(path: string): Promise<MusicShape> {
  const st = statSync(path);
  const key = createHash("sha1").update(`${VERSION}|${path}|${st.size}|${st.mtimeMs}`).digest("hex").slice(0, 16);
  const file = join(CACHE_DIR, "music", `${key}.json`);
  if (existsSync(file)) return JSON.parse(await readFile(file, "utf8")) as MusicShape;
  const x = await decodeMono(path);
  const duration = Math.round((x.length / RATE) * 1e6);
  const grid = analyzeBeats(x, RATE);
  const shape: MusicShape = { duration, grid, ending: detectEnding(rmsFrames(x)), barFeatures: barFeatures(x, grid) };
  await mkdir(join(CACHE_DIR, "music"), { recursive: true });
  await writeAtomic(file, JSON.stringify(shape));
  return shape;
}
