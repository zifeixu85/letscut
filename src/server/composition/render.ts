import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { nanoid } from "nanoid";
import { US, type Asset, type Clip, type Project } from "../../core/model.ts";
import { COMPOSITION_TEMPLATE, CompositionSource, bundleComposition } from "../../core/composition/bundle.ts";
import { CACHE_DIR } from "../config.ts";
import { rendererCommand } from "../graphics.ts";
import { FFMPEG } from "../media.ts";
import { bitrateFor, encoders, pickEncoder, videoArgs } from "../encode.ts";
import { run } from "../process.ts";
import { RENDER_WORKERS } from "../fieldnotes/graphics.ts";

/**
 * Export of code compositions: the part of a composition a clip shows is rendered in pieces of PIECE seconds by
 * several renderer processes at once, each piece cached by its page (source, data and time offset), then joined
 * without re-encoding. An opaque composition is encoded as near-lossless H.264 (it is encoded once more by the
 * final export), a transparent one as VP9 with alpha.
 */

const DIR = join(CACHE_DIR, "composition");
/** seconds per piece: 300 frames, a few hundred MB of PNG frames while it renders */
export const PIECE = 10;
/** how pieces are encoded (part of their cache key: change it when the encoding changes) */
const ENCODE = "x264-crf10-bt709 / vp9-crf18";

const sha = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 16);

interface Piece { offset: number; seconds: number; file: string; html: string }

/** The pieces covering [from, to) seconds of a composition asset, with their cache files. */
export function compositionPieces(a: Asset, from: number, to: number): Piece[] {
  if (a.visual?.template !== COMPOSITION_TEMPLATE) throw new Error(`不是代码合成：${a.name}`);
  const src = CompositionSource.parse(a.visual.params);
  const size = { width: a.width ?? src.design.width, height: a.height ?? src.design.height };
  const fps = a.fps ?? 30;
  const total = a.duration / US;
  const out: Piece[] = [];
  // pieces start at the clip's in-point: joining copies whole frames, so a piece cannot be entered half way
  for (let k = 0; from + k * PIECE < to - 1e-6; k++) {
    const offset = from + k * PIECE;
    const seconds = Math.min(PIECE, total - offset, to - offset);
    if (seconds <= 0) break;
    const html = bundleComposition(src, size, total, { offset, fps });
    const ext = src.opaque ? "mp4" : "webm";
    out.push({ offset, seconds, html, file: join(DIR, `p_${sha(`${ENCODE}|${size.width}x${size.height}@${fps}|${seconds.toFixed(3)}|${ext}|${html}`)}.${ext}`) });
  }
  return out;
}

/** H.264 for opaque pieces with the system encoder (the bundled LGPL FFmpeg has no x264), at twice the 高 bitrate. */
async function pieceEncoder(width: number, height: number, fps: number): Promise<string[]> {
  const encoder = pickEncoder(await encoders(), "h264");
  if (!encoder) throw new Error("这台电脑上的 FFmpeg 没有可用的 H.264 编码器");
  if (encoder === "libx264") return ["-c:v", "libx264", "-preset", "veryfast", "-crf", "10"];
  return videoArgs(encoder, { codec: "h264", bitrate: 2 * bitrateFor(width, height, fps, "high", "h264") });
}

async function renderPiece(p: Piece, a: Asset, opaque: boolean, signal?: AbortSignal): Promise<void> {
  if (existsSync(p.file)) return;
  const fps = a.fps ?? 30;
  const dir = `${p.file}.${nanoid(5)}.tmp`;
  try {
    await mkdir(join(dir, "frames"), { recursive: true });
    const job = join(dir, "job.json");
    await writeFile(job, JSON.stringify({ html: p.html, width: a.width, height: a.height, fps, duration: p.seconds, outDir: join(dir, "frames") }));
    const r = rendererCommand();
    await run(r.cmd, r.args(job), { env: r.env, signal: AbortSignal.any([AbortSignal.timeout(20 * 60_000), ...(signal ? [signal] : [])]), nice: true, pool: "electron" });
    if (!(await readdir(join(dir, "frames"))).some((f) => f.endsWith(".png"))) throw new Error("合成没有渲染出画面");
    const input = ["-framerate", String(fps), "-i", join(dir, "frames", "f%05d.png")];
    const tmp = join(dir, opaque ? "piece.mp4" : "piece.webm");
    const codec = opaque
      // the frames are RGB: convert with the BT.709 matrix the file is tagged with (ffmpeg's default is BT.601,
      // which shifts every colour a few levels once the export reads the tag). Near-lossless (twice the 高
      // bitrate, the export encodes again) and without B-frames, so pieces join exactly
      ? ["-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", ...(await pieceEncoder(a.width ?? 1920, a.height ?? 1080, fps)), "-bf", "0", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv"]
      : ["-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "18", "-auto-alt-ref", "0", "-row-mt", "1", "-deadline", "realtime", "-cpu-used", "8"];
    await run(FFMPEG, ["-y", "-v", "error", ...input, ...codec, tmp], { nice: true, signal, pool: "ffmpeg" });
    await rename(tmp, p.file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const quote = (p: string) => `'${p.replace(/'/g, "'\\''")}'`;

/**
 * Render (or reuse) the part [from, to) seconds of a composition asset and return one file of exactly that
 * part. `onProgress(done, total)` counts pieces.
 */
export async function bakeComposition(a: Asset, from: number, to: number, onProgress?: (done: number, total: number) => void, signal?: AbortSignal): Promise<string> {
  const src = CompositionSource.parse(a.visual!.params);
  const pieces = compositionPieces(a, from, to);
  let next = 0;
  let done = pieces.filter((p) => existsSync(p.file)).length;
  onProgress?.(done, pieces.length);
  const todo = pieces.filter((p) => !existsSync(p.file));
  let failed = false;
  const worker = async () => {
    while (next < todo.length && !failed) {
      const p = todo[next++]!;
      await renderPiece(p, a, src.opaque, signal);
      onProgress?.(++done, pieces.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(RENDER_WORKERS, todo.length) }, () => worker().catch((e: unknown) => { failed = true; throw e; })));
  // one file of exactly [from, to): each piece cut at its length, so the next starts on time
  const lines = ["ffconcat version 1.0"];
  for (const p of pieces) lines.push(`file ${quote(p.file)}`, `outpoint ${p.seconds.toFixed(6)}`, `duration ${p.seconds.toFixed(6)}`);
  const list = `${lines.join("\n")}\n`;
  const ext = src.opaque ? "mp4" : "webm";
  const out = join(DIR, `c_${sha(list)}.${ext}`);
  if (!existsSync(out)) {
    const listFile = `${out}.${nanoid(5)}.ffconcat`;
    const tmp = `${out}.${nanoid(5)}.${ext}`;
    try {
      await writeFile(listFile, list);
      await run(FFMPEG, ["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", tmp], { nice: true, signal, pool: "ffmpeg" });
      await rename(tmp, out);
    } finally {
      await rm(listFile, { force: true });
      await rm(tmp, { force: true });
    }
  }
  return out;
}

/**
 * The project with every composition clip replaced by its rendered part (for render.ts, which reads files).
 * The stored project is not changed.
 */
export async function bakeCompositions(p: Project, onProgress?: (done: number, total: number) => void, signal?: AbortSignal): Promise<Project> {
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const extra: Asset[] = [];
  const work: Array<{ c: Clip; a: Asset }> = [];
  for (const t of p.tracks) {
    if ((t.kind !== "video" && t.kind !== "overlay") || t.hidden) continue;
    for (const c of t.clips) {
      const a = c.assetId ? assets.get(c.assetId) : undefined;
      if (a?.visual?.template === COMPOSITION_TEMPLATE) work.push({ c, a });
    }
  }
  if (!work.length) return p;
  const total = work.reduce((n, w) => n + compositionPieces(w.a, w.c.in / US, (w.c.in + w.c.duration * w.c.speed) / US).length, 0);
  let base = 0;
  const replaced = new Map<string, Clip>();
  for (const { c, a } of work) {
    const from = c.in / US, to = (c.in + c.duration * c.speed) / US;
    const n = compositionPieces(a, from, to).length;
    const file = await bakeComposition(a, from, to, (d) => onProgress?.(base + d, total), signal);
    base += n;
    // an opaque composition goes in as plain footage: render.ts converts graphics to RGBA and back with the BT.601
    // matrix, which would shift its colours (S2 #1)
    const opaque = CompositionSource.parse(a.visual!.params).opaque;
    const baked: Asset = { ...a, id: `${a.id}_${sha(file)}`, path: file, duration: Math.round((to - from) * US), html: undefined, visual: undefined, role: opaque ? "footage" : "graphic", tags: [] };
    extra.push(baked);
    replaced.set(c.id, { ...c, assetId: baked.id, in: 0 });
  }
  return { ...p, assets: [...p.assets, ...extra], tracks: p.tracks.map((t) => ({ ...t, clips: t.clips.map((c) => replaced.get(c.id) ?? c) })) };
}

