import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { FFMPEG, FFPROBE } from "../media.ts";
import { run } from "../process.ts";

/** Measurements of finished videos for the parity report: length, loudness, and frames side by side. */

export interface Range { from: number; to: number }

const cut = (r?: Range) => (r ? ["-ss", r.from.toFixed(3), "-t", (r.to - r.from).toFixed(3)] : []);

export async function videoFacts(path: string, range?: Range): Promise<{ duration: number; width: number; height: number; fps: string; lufs: number; truePeak: number }> {
  const probe = JSON.parse((await run(FFPROBE, ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", path])).stdout) as { format: { duration: string }; streams: Array<{ codec_type: string; width?: number; height?: number; avg_frame_rate?: string }> };
  const v = probe.streams.find((s) => s.codec_type === "video");
  const r = await run(FFMPEG, ["-v", "info", ...cut(range), "-i", path, "-af", "ebur128=peak=true", "-vn", "-f", "null", "-"], { check: false });
  const summary = r.stderr.split("Summary:").pop() ?? "";
  const full = Number(probe.format.duration);
  return {
    duration: range ? Math.min(range.to, full) - range.from : full,
    width: v?.width ?? 0, height: v?.height ?? 0, fps: v?.avg_frame_rate ?? "",
    lufs: Number(/I:\s+(-?[\d.]+) LUFS/.exec(summary)?.[1] ?? NaN),
    truePeak: Number(/Peak:\s+(-?[\d.]+) dBFS/.exec(summary)?.[1] ?? NaN),
  };
}

export interface FramePair { t: number; ssim: number; psnr: number; image: string }

/**
 * The two videos at the same moments (`t` on the timeline of each: plus its own range start): SSIM and PSNR
 * of each pair (on the size of the first) and an image with them side by side.
 */
export async function compareFrames(a: string, b: string, times: number[], outDir: string, offsets: { a?: number; b?: number } = {}): Promise<FramePair[]> {
  await mkdir(outDir, { recursive: true });
  const out: FramePair[] = [];
  for (const t of times) {
    const ta = t + (offsets.a ?? 0), tb = t + (offsets.b ?? 0);
    const fa = join(outDir, `a-${t.toFixed(2)}.png`), fb = join(outDir, `b-${t.toFixed(2)}.png`), side = join(outDir, `pair-${t.toFixed(2)}.jpg`);
    await run(FFMPEG, ["-y", "-v", "error", "-ss", ta.toFixed(3), "-i", a, "-frames:v", "1", fa]);
    await run(FFMPEG, ["-y", "-v", "error", "-ss", tb.toFixed(3), "-i", b, "-frames:v", "1", fb]);
    const m = await run(FFMPEG, ["-v", "info", "-i", fa, "-i", fb, "-lavfi", "[1:v][0:v]scale2ref[b][a];[a][b]ssim;[1:v][0:v]scale2ref[b2][a2];[a2][b2]psnr", "-f", "null", "-"], { check: false });
    const ssim = Number(/All:([\d.]+)/.exec(m.stderr)?.[1] ?? NaN);
    const psnrRaw = /average:([\d.inf]+)/.exec(m.stderr)?.[1] ?? "nan";
    await run(FFMPEG, ["-y", "-v", "error", "-i", fa, "-i", fb, "-filter_complex", "[0:v]scale=-2:540[l];[1:v]scale=-2:540[r];[l][r]hstack", "-frames:v", "1", "-q:v", "4", side]);
    out.push({ t, ssim, psnr: psnrRaw === "inf" ? Infinity : Number(psnrRaw), image: side });
  }
  return out;
}

/** Average PSNR (dB) of two whole stretches frame by frame (same size and rate). */
export async function streamPsnr(a: string, b: string, range: Range, offsets: { a?: number; b?: number } = {}): Promise<number> {
  const len = (range.to - range.from).toFixed(3);
  const r = await run(FFMPEG, ["-v", "info", "-ss", (range.from + (offsets.a ?? 0)).toFixed(3), "-t", len, "-i", a, "-ss", (range.from + (offsets.b ?? 0)).toFixed(3), "-t", len, "-i", b,
    "-lavfi", "[0:v]setpts=PTS-STARTPTS[x];[1:v]setpts=PTS-STARTPTS[y];[x][y]psnr", "-f", "null", "-"], { check: false, nice: true });
  const avg = /average:([\d.inf]+)/.exec(r.stderr.split("PSNR").pop() ?? "")?.[1] ?? "nan";
  return avg === "inf" ? Infinity : Number(avg);
}
