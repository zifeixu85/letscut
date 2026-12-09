import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { nanoid } from "nanoid";
import type { Asset } from "../core/model.ts";
import { BUNDLED_FFMPEG, BUNDLED_FFPROBE, CACHE_DIR, REPO_ROOT } from "./config.ts";
import { findMediaTool, MEDIA_TOOL_HELP, type MediaTool } from "./media-tools.ts";
import { run } from "./process.ts";
import { audioRoleByName } from "./audio-role.ts";
import { AppError } from "./base/app-error.ts";

/**
 * The LGPL FFmpeg the app ships (libass / freetype for captions, VideoToolbox for H.264 / HEVC); then the one
 * scripts/build-ffmpeg-lgpl.sh made; then a system one (media-tools.ts says the order and why no npm FFmpeg).
 */
const tool = (name: MediaTool, env: string | undefined, bundled: string | undefined) =>
  findMediaTool(name, { env, bundled, devBuild: process.env.AICUT_FFMPEG_LGPL ?? join(REPO_ROOT, ".aicut-dev", "ffmpeg-lgpl"), path: process.env.PATH, exists: existsSync });
const ffmpeg = tool("ffmpeg", process.env.AICUT_FFMPEG, BUNDLED_FFMPEG);
const ffprobe = tool("ffprobe", process.env.AICUT_FFPROBE, BUNDLED_FFPROBE);
if (ffmpeg.from === "missing" || ffprobe.from === "missing") console.error(MEDIA_TOOL_HELP);
export const FFMPEG = ffmpeg.path;
export const FFPROBE = ffprobe.path;

const VIDEO = new Set([".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi"]);
const AUDIO = new Set([".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".aiff"]);
const IMAGE = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic"]);

export function mediaKind(path: string): Asset["kind"] | null {
  const ext = extname(path).toLowerCase();
  if (VIDEO.has(ext)) return "video";
  if (AUDIO.has(ext)) return "audio";
  if (IMAGE.has(ext)) return "image";
  return null;
}

/** Recursively list media files (skips hidden folders). Source folders are never written. */
export async function scanMedia(paths: string[], limit = 500): Promise<string[]> {
  const out: string[] = [];
  const walk = async (p: string, depth: number) => {
    if (out.length >= limit || depth > 6) return;
    const s = await stat(p).catch(() => null);
    if (!s) return;
    if (s.isFile()) {
      if (mediaKind(p)) out.push(p);
      return;
    }
    if (!s.isDirectory()) return;
    const entries = await readdir(p, { withFileTypes: true });
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name, "zh"))) {
      if (e.name.startsWith(".")) continue;
      await walk(join(p, e.name), depth + 1);
    }
  };
  for (const p of paths) await walk(p, 0);
  return out;
}

interface ProbeStream { codec_type?: string; width?: number; height?: number; avg_frame_rate?: string; duration?: string; tags?: { rotate?: string }; side_data_list?: Array<{ rotation?: number }> }
interface ProbeJson { streams?: ProbeStream[]; format?: { duration?: string } }

function parseRate(r?: string): number | undefined {
  if (!r) return undefined;
  const [n, d] = r.split("/").map(Number);
  if (!n || !d) return undefined;
  return Math.round((n / d) * 1000) / 1000;
}

export async function probe(path: string, role?: Asset["role"]): Promise<Asset> {
  const kind = mediaKind(path);
  if (!kind) throw new AppError("errors.unsupportedFile", { name: basename(path) });
  const { stdout } = await run(FFPROBE, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", path]);
  const info = JSON.parse(stdout) as ProbeJson;
  const v = info.streams?.find((s) => s.codec_type === "video");
  const a = info.streams?.find((s) => s.codec_type === "audio");
  const seconds = Number(info.format?.duration ?? v?.duration ?? a?.duration ?? 0);
  const rotation = Math.abs(Number(v?.tags?.rotate ?? v?.side_data_list?.find((x) => x.rotation !== undefined)?.rotation ?? 0));
  const swap = rotation === 90 || rotation === 270;
  // audio: the caller's word, else a clear hint in the name, else the length (6–45 s with no hint is music until
  // importMedia listens to it: src/server/audio-role.ts)
  const guessedRole: Asset["role"] =
    role ?? (kind === "image" ? "image" : kind === "video" ? "footage" : audioRoleByName(path, seconds).role);
  return {
    id: `ast_${createHash("sha1").update(path).digest("hex").slice(0, 10)}_${nanoid(4)}`,
    kind,
    name: basename(path),
    path,
    duration: kind === "image" ? 5_000_000 : Math.round(seconds * 1e6),
    width: v ? (swap ? v.height : v.width) : undefined,
    height: v ? (swap ? v.width : v.height) : undefined,
    fps: kind === "video" ? parseRate(v?.avg_frame_rate) : undefined,
    hasAudio: Boolean(a),
    role: guessedRole,
    tags: [],
  };
}

/** Cache key includes size + mtime so an edited source file gets fresh thumbnails/peaks/transcripts. */
async function cacheKey(path: string): Promise<string> {
  const s = await stat(path);
  return createHash("sha1").update(`${path}|${s.size}|${s.mtimeMs}`).digest("hex").slice(0, 16);
}

const inflight = new Map<string, Promise<string>>();

/**
 * Build a derived file once: concurrent callers share the work (keyed by the cache path, so several assets of one
 * file make it once), and partial output is never served. A failed build is not kept: the next call tries again.
 */
async function cached(path: string, name: string, make: (out: string) => Promise<void>): Promise<string> {
  const dir = join(CACHE_DIR, await cacheKey(path));
  const out = join(dir, name);
  if (existsSync(out)) return out;
  let job = inflight.get(out);
  if (!job) {
    job = (async () => {
      await mkdir(dir, { recursive: true });
      const ext = name.slice(name.lastIndexOf("."));
      const tmp = join(dir, `.${nanoid(6)}${ext}`);
      try {
        await make(tmp);
        // FFmpeg can exit 0 having written nothing (no frame decoded): say so, not "rename failed"
        if (!existsSync(tmp)) throw new AppError("errors.notMade", { what: name, file: basename(path) }, { status: 500 });
        await rename(tmp, out);
      } finally {
        await rm(tmp, { force: true });
      }
      return out;
    })().finally(() => inflight.delete(out));
    inflight.set(out, job);
  }
  return job;
}

const STRIP_FRAMES = 24;

/** Horizontal filmstrip sprite of STRIP_FRAMES frames (90px tall), built from fast keyframe seeks. */
export function filmstrip(asset: Asset): Promise<string> {
  return cached(asset.path, "strip.jpg", async (out) => {
    if (asset.kind === "image") {
      await run(FFMPEG, ["-y", "-v", "error", "-i", asset.path, "-vf", "scale=-2:90", "-frames:v", "1", out]);
      return;
    }
    const seconds = Math.max(asset.duration / 1e6, 0.1);
    const dir = `${out}.frames`;
    await mkdir(dir, { recursive: true });
    try {
      const times = Array.from({ length: STRIP_FRAMES }, (_, i) => ((i + 0.5) * seconds) / STRIP_FRAMES);
      // a few seeks at a time: input seeking jumps to keyframes instead of decoding the whole file
      for (let i = 0; i < times.length; i += 6) {
        await Promise.all(times.slice(i, i + 6).map((t, k) => run(FFMPEG, ["-y", "-v", "error", "-ss", t.toFixed(3), "-i", asset.path, "-frames:v", "1", "-vf", "scale=-2:90", "-q:v", "5", join(dir, `f${String(i + k).padStart(2, "0")}.jpg`)], { check: false })));
      }
      const frames = (await readdir(dir)).filter((f) => f.endsWith(".jpg")).sort();
      if (!frames.length) throw new AppError("errors.stripFailed", { status: 500 });
      await run(FFMPEG, ["-y", "-v", "error", "-pattern_type", "glob", "-i", join(dir, "f*.jpg"), "-vf", `tile=${frames.length}x1`, "-frames:v", "1", "-q:v", "5", out]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}

export function poster(asset: Asset): Promise<string> {
  return cached(asset.path, "poster.jpg", async (out) => {
    // a video: a frame a little in. A picture: no seeking at all, `-ss 0` on a jpg decodes no frame (every
    // jpg card on the canvas was missing its picture, FFmpeg exiting 0 without a file)
    const seek = asset.kind === "video" ? ["-ss", String(Math.min(1, asset.duration / 2e6))] : [];
    await run(FFMPEG, ["-y", "-v", "error", ...seek, "-i", asset.path, "-vf", "scale=-2:360", "-frames:v", "1", "-q:v", "4", out]);
  });
}

/** Peak envelope: 100 values per second, 0..255. */
export function peaks(asset: Asset): Promise<string> {
  return cached(asset.path, "peaks.json", async (out) => {
    const raw = `${out}.pcm`;
    await run(FFMPEG, ["-y", "-v", "error", "-i", asset.path, "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", raw]);
    const buf = await readFile(raw);
    const samples = new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 2));
    const per = 80;
    await rm(raw, { force: true });
    const values: number[] = [];
    for (let i = 0; i < samples.length; i += per) {
      let m = 0;
      for (let j = i; j < Math.min(i + per, samples.length); j++) m = Math.max(m, Math.abs(samples[j]!));
      values.push(Math.min(255, Math.round(Math.sqrt(m / 32768) * 255)));
    }
    await writeFile(out, JSON.stringify({ rate: 100, values }));
  });
}

/** 16 kHz mono wav for ASR. */
export function speechWav(asset: Asset): Promise<string> {
  return cached(asset.path, "speech16k.wav", async (out) => {
    await run(FFMPEG, ["-y", "-v", "error", "-i", asset.path, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", out]);
  });
}
