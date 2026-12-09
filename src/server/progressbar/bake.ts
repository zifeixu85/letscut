import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { nanoid } from "nanoid";
import type { Asset, Clip, Project } from "../../core/model.ts";
import { stripGraph } from "../../core/progressbar/graph.ts";
import { barRect } from "../../core/progressbar/layout.ts";
import { BAR_TRACK, BAR_TRACK_NAME } from "../../core/progressbar/model.ts";
import { barLayerPage, barScene, type BarScene } from "../../core/progressbar/scene.ts";
import { barTimeline } from "../../core/progressbar/timeline.ts";
import { DATA_ROOT } from "../config.ts";
import { rendererCommand } from "../graphics.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";

/**
 * The bar for export: a transparent strip made from the timeline as it is now. Only the layers go through the page
 * renderer (one picture each); FFmpeg moves them, so a 16-minute bar takes seconds. Size versions and 剪映 drafts get the
 * strip the same way, each for its own size. Strips live with the other graphics, in the same `h_` folders and under the
 * same file names: a 剪映 draft points straight at the ProRes copy, and 清理空间 (server/storage.ts) knows those.
 */

const GRAPHICS_DIR = join(DATA_ROOT, "graphics");
const LAYERS_TIMEOUT = 2 * 60_000;

/** Grey PNG of one row repeated: white, a soft edge, black at the right end. */
export function maskPng(width: number, height: number, soft: number): Buffer {
  const row = Buffer.alloc(width + 1);
  const solid = width - soft;
  for (let x = 0; x < width; x++) row[x + 1] = x < solid ? 255 : Math.round((255 * (width - x)) / Math.max(1, soft));
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", Buffer.concat([uint32(width), uint32(height), Buffer.from([8, 0, 0, 0, 0])])),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const uint32 = (v: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); return b; };

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  return Buffer.concat([uint32(data.length), body, uint32(crc32(body))]);
}

/** Each layer as a transparent PNG, drawn by the same renderer as the motion graphics. */
async function drawLayers(s: BarScene, dir: string): Promise<Map<string, string>> {
  const { page, names } = barLayerPage(s);
  const frames = join(dir, "frames");
  await mkdir(frames, { recursive: true });
  const job = join(dir, "job.json");
  await writeFile(job, JSON.stringify({ html: page, width: s.width, height: s.height, fps: 1, duration: names.length, outDir: frames }));
  const r = rendererCommand();
  await run(r.cmd, r.args(job), { env: r.env, signal: AbortSignal.timeout(LAYERS_TIMEOUT), nice: true });
  const drawn = (await readdir(frames)).filter((f) => f.endsWith(".png")).sort();
  if (drawn.length !== names.length) throw new Error(`进度条只画出了 ${drawn.length} / ${names.length} 层`);
  return new Map(names.map((name, i) => [name, join(frames, drawn[i]!)]));
}

const STRIP_ENCODE = ["-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "20", "-auto-alt-ref", "0", "-row-mt", "1", "-deadline", "realtime", "-cpu-used", "8"];

const inflight = new Map<string, Promise<{ webm: string; mov: string }>>();

interface StripJob { scene: BarScene; fps: number; canvasWidth: number; x: number }

async function makeStrip(j: StripJob, dir: string): Promise<void> {
  const { scene } = j;
  const layers = await drawLayers(scene, dir);
  const mask = join(dir, "mask.png");
  await writeFile(mask, maskPng(scene.width + scene.soft, scene.height, scene.soft));
  const files = { under: layers.get("under")!, wipe: layers.get("wipe")!, head: layers.get("head"), timed: scene.timed.map((_, i) => layers.get(`t${i}`)!), mask };
  const g = stripGraph(scene, files, { fps: j.fps, canvasWidth: j.canvasWidth, x: j.x });
  await run(FFMPEG, ["-y", "-v", "error", ...g.inputs, "-filter_complex", g.filter, "-map", g.out, "-r", String(j.fps), ...STRIP_ENCODE, join(dir, "graphic.webm")], { nice: true });
  await rm(join(dir, "frames"), { recursive: true, force: true });
}

/** Rejects when the signal fires; the work it races keeps going. */
const whenAborted = (signal: AbortSignal) => new Promise<never>((_, reject) => {
  const stop = () => reject(signal.reason instanceof Error ? signal.reason : new Error("已取消"));
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });
});

/**
 * The strip for a bar, from the cache when the same one was made before. Two exports can wait on the same strip, so
 * cancelling one only stops that one waiting: the strip is finished (it takes seconds) and kept for next time.
 */
function stripFor(j: StripJob, signal?: AbortSignal): Promise<{ webm: string; mov: string }> {
  const key = createHash("sha1").update(`progressbar|${JSON.stringify(j)}`).digest("hex").slice(0, 16);
  const dir = join(GRAPHICS_DIR, `h_${key}`);
  const done = { webm: join(dir, "graphic.webm"), mov: join(dir, "graphic.mov") };
  if (existsSync(done.webm)) return Promise.resolve(done);
  let job = inflight.get(key);
  if (!job) {
    job = (async () => {
      const tmp = `${dir}.${nanoid(5)}.tmp`;
      try {
        await mkdir(tmp, { recursive: true });
        await makeStrip(j, tmp);
        await rm(dir, { recursive: true, force: true });
        await rename(tmp, dir);
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
      return done;
    })().finally(() => inflight.delete(key));
    inflight.set(key, job);
  }
  return signal ? Promise.race([job, whenAborted(signal)]) : job;
}

const even = (v: number) => Math.round(v / 2) * 2;

/**
 * The project ready to be drawn: the bar's segments replaced by one picture clip on the same track. Without a bar it
 * comes back as it is. The result only exists for the export; nothing of it is saved.
 */
export async function bakeProgressBar(p: Project, signal?: AbortSignal): Promise<Project> {
  const scene = barScene(p);
  const t = barTimeline(p);
  if (!scene || !t) return p;
  const r = barRect(p);
  const { width, height } = p.settings;
  const fps = Math.min(30, p.settings.fps);
  const strip = await stripFor({ scene, fps, canvasWidth: even(width), x: Math.max(0, Math.min(r.x, even(width) - scene.width)) }, signal);
  const asset: Asset = {
    id: "ast_progressbar", kind: "video", name: `${BAR_TRACK_NAME}.webm`, path: strip.webm, altPath: strip.mov, duration: t.duration, width: even(width), height: scene.height, fps, hasAudio: false, role: "graphic", tags: [],
  };
  const clip: Clip = {
    id: "clp_progressbar", assetId: asset.id, start: t.start, duration: t.duration, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, label: BAR_TRACK_NAME,
    // a graphic is fitted to the canvas width, which the strip already has: only its height on the canvas is left to set
    transform: { x: 0, y: (r.y + scene.height / 2 - height / 2) / height, scale: 1, rotation: 0, opacity: 1 },
  };
  return { ...p, assets: [...p.assets, asset], tracks: p.tracks.map((tr) => (tr.id === BAR_TRACK ? { ...tr, clips: [clip] } : tr)) };
}
