import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { nanoid } from "nanoid";
import type { CoverFill } from "../core/cover.ts";
import { clipGeometry } from "../core/visuals/layout.ts";
import type { Project } from "../core/model.ts";
import { CACHE_DIR } from "./config.ts";
import { FFMPEG, probe } from "./media.ts";
import { run } from "./process.ts";

/**
 * Where the subtitles burned into a video are, and how to cover them (S3 多语言台, 2026-11-12: the default the user then
 * adjusts). Burned-in subtitles are rows of short bright strokes that change every few seconds; titles and progress-bar
 * labels have strokes too but stay put, and pictures rarely have rows of short bright strokes. Read on a few frames of
 * the video, small.
 */

export interface Frames { width: number; height: number; frames: Buffer[] }
export interface Suggestion { cover: { x: number; y: number; w: number; h: number }; fill: CoverFill }

const SAMPLES = 16;
const SMALL_W = 360;

const lumaAt = (b: Buffer, i: number) => 0.299 * b[i]! + 0.587 * b[i + 1]! + 0.114 * b[i + 2]!;

/** Short bright runs in a row (pen strokes of light letters): bright, bounded by darker pixels, at most `maxRun` long. */
function strokesInRow(b: Buffer, width: number, y: number, maxRun: number): { count: number; mask: Uint8Array } {
  const mask = new Uint8Array(width);
  const l = new Float32Array(width);
  for (let x = 0; x < width; x++) l[x] = lumaAt(b, (y * width + x) * 3);
  let count = 0;
  let x = 0;
  while (x < width) {
    if (l[x]! < 190) { x++; continue; }
    let e = x;
    while (e < width && l[e]! >= 190) e++;
    const before = x > 0 ? l[x - 1]! : 255;
    const after = e < width ? l[e]! : 255;
    if (e - x <= maxRun && before < 140 && after < 140) {
      count++;
      for (let k = x; k < e; k++) mask[k] = 1;
    }
    x = e;
  }
  return { count, mask };
}

/** The rows (top, bottom, in frame pixels) of the burned-in subtitles, or null. */
export function subtitleBand(f: Frames): { top: number; bottom: number } | null {
  const { width, height, frames } = f;
  if (frames.length < 4) return null;
  const maxRun = Math.max(3, Math.round(width * 0.03));
  const present = new Float32Array(height);
  const change = new Float32Array(height);
  for (let y = 0; y < height; y++) {
    let seen = 0;
    let changed = 0;
    let pairs = 0;
    let prev: Uint8Array | null = null;
    for (const b of frames) {
      const s = strokesInRow(b, width, y, maxRun);
      const on = s.count >= 3;
      if (on) seen++;
      if (on && prev) {
        let inter = 0, uni = 0;
        for (let x = 0; x < width; x++) { if (s.mask[x] && prev[x]) inter++; if (s.mask[x] || prev[x]) uni++; }
        pairs++;
        if (uni && 1 - inter / uni > 0.35) changed++;
      }
      prev = on ? s.mask : null;
    }
    present[y] = seen / frames.length;
    change[y] = pairs ? changed / pairs : 0;
  }
  // a subtitle row: letters in many frames, and not the same letters every time
  const isText = (y: number) => present[y]! >= 0.35 && change[y]! >= 0.4;
  let best: { top: number; bottom: number; score: number } | null = null;
  const gap = Math.max(2, Math.round(height * 0.012));
  let y = 0;
  while (y < height) {
    if (!isText(y)) { y++; continue; }
    let end = y;
    let score = 0;
    let k = y;
    while (k < height && k - end <= gap) {
      if (isText(k)) { end = k; score += present[k]! * change[k]!; }
      k++;
    }
    const tall = end - y + 1;
    if (tall >= height * 0.008 && tall <= height * 0.16 && (!best || score > best.score)) best = { top: y, bottom: end, score };
    y = end + 1;
  }
  return best ? { top: best.top, bottom: best.bottom } : null;
}

interface StripStats { plain: number; colours: number[][] }

/** How plain a strip of rows is in each frame (luma spread) and its mean colour there. */
function strip(f: Frames, y0: number, y1: number): StripStats {
  let plain = 0;
  const colours: number[][] = [];
  for (const b of f.frames) {
    let n = 0, r = 0, g = 0, bl = 0, l = 0, l2 = 0;
    for (let y = y0; y < y1; y++) for (let x = 0; x < f.width; x++) {
      const i = (y * f.width + x) * 3;
      const v = lumaAt(b, i);
      r += b[i]!; g += b[i + 1]!; bl += b[i + 2]!; l += v; l2 += v * v; n++;
    }
    if (!n) continue;
    const sd = Math.sqrt(Math.max(0, l2 / n - (l / n) ** 2));
    if (sd < 14) plain++;
    colours.push([r / n, g / n, bl / n]);
  }
  return { plain: colours.length ? plain / colours.length : 0, colours };
}

const steady = (cs: number[][]) => {
  if (!cs.length) return false;
  const m = [0, 1, 2].map((i) => cs.reduce((n, c) => n + c[i]!, 0) / cs.length);
  return cs.every((c) => Math.hypot(c[0]! - m[0]!, c[1]! - m[1]!, c[2]! - m[2]!) < 18);
};
const meanHex = (cs: number[][]) => `#${[0, 1, 2].map((i) => Math.round(cs.reduce((n, c) => n + c[i]!, 0) / cs.length).toString(16).padStart(2, "0")).join("")}`.toUpperCase();

/** How to fill a cover over rows top..bottom: one colour when what is around it is one steady colour, else a side, else blur. */
export function suggestFill(f: Frames, top: number, bottom: number): CoverFill {
  const t = Math.max(2, Math.round(f.height * 0.004));
  const above = top - t >= 0 ? strip(f, top - t, top) : null;
  const below = bottom + 1 + t <= f.height ? strip(f, bottom + 1, bottom + 1 + t) : null;
  const sides = ([["top", above], ["bottom", below]] as const).filter(([, s]) => s && s.plain >= 0.9);
  const still = sides.filter(([, s]) => steady(s!.colours));
  if (still.length) {
    // one steady colour all round (or on the one clean side): fill with it
    return { mode: "solid", color: meanHex(still[0]![1]!.colours) };
  }
  if (sides.length) return { mode: "edge", side: sides[0]![0] };
  return { mode: "blur" };
}

/** A few frames of a video, small, as RGB (read where it is; nothing is written next to it). */
async function readFrames(path: string, duration: number): Promise<Frames | null> {
  const dir = join(CACHE_DIR, "cover-suggest");
  await mkdir(dir, { recursive: true });
  const frames: Buffer[] = [];
  let height = 0;
  for (let i = 0; i < SAMPLES; i++) {
    const at = duration * (0.03 + (0.94 * i) / (SAMPLES - 1));
    const out = join(dir, `${nanoid(8)}.rgb`);
    try {
      await run(FFMPEG, ["-y", "-v", "error", "-ss", at.toFixed(3), "-i", path, "-frames:v", "1", "-vf", `scale=${SMALL_W}:-2,format=rgb24`, "-f", "rawvideo", out]);
      const b = await readFile(out);
      if (b.length && b.length % (SMALL_W * 3) === 0) { frames.push(b); height = b.length / (SMALL_W * 3); }
    } catch { /* a frame that cannot be read is left out */ } finally {
      await rm(out, { force: true });
    }
  }
  return frames.length >= 4 ? { width: SMALL_W, height, frames } : null;
}

/** The suggestion for a video file: where to cover and how, as fractions of its frame; null when no subtitles are found. */
export async function suggestCoverForVideo(path: string): Promise<Suggestion | null> {
  const info = await probe(path);
  if (info.kind !== "video" || !info.duration) return null;
  const f = await readFrames(path, info.duration / 1e6);
  if (!f) return null;
  const band = subtitleBand(f);
  if (!band) return null;
  // a little room above and below the letters (descenders, outlines)
  const m = Math.max(2, Math.round(f.height * 0.012));
  const top = Math.max(0, band.top - m);
  const bottom = Math.min(f.height - 1, band.bottom + m);
  const round = (v: number) => Math.round(v * 10_000) / 10_000;
  return { cover: { x: 0, y: round(top / f.height), w: 1, h: round((bottom - top + 1) / f.height) }, fill: suggestFill(f, top, bottom) };
}

/** The suggestion for a project: read on its main picture's first clip, placed where that picture is on the canvas. */
export async function suggestCover(p: Project): Promise<Suggestion | null> {
  const main = p.tracks.find((t) => t.kind === "video" && t.clips.length);
  const clip = main?.clips.find((c) => c.assetId);
  const asset = clip ? p.assets.find((a) => a.id === clip.assetId) : undefined;
  if (!main || !clip || !asset || asset.kind !== "video") return null;
  const s = await suggestCoverForVideo(asset.path);
  if (!s) return null;
  const canvas = { width: p.settings.width, height: p.settings.height };
  const g = clipGeometry(canvas, main.kind, clip, asset);
  const y = Math.max(0, (g.box.y + s.cover.y * g.box.h) / canvas.height);
  const h = Math.min(1 - y, (s.cover.h * g.box.h) / canvas.height);
  const round = (v: number) => Math.round(v * 10_000) / 10_000;
  return { cover: { x: round(Math.max(0, g.box.x / canvas.width)), y: round(y), w: round(Math.min(1, g.box.w / canvas.width)), h: round(h) }, fill: s.fill };
}
