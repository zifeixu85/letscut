import { bitrateFor, type ExportQuality, type VideoCodec } from "../core/export-video.ts";
import { FFMPEG } from "./media.ts";
import { run } from "./process.ts";

/**
 * How videos are encoded, in one place. The bundled FFmpeg is LGPL (scripts/build-ffmpeg-lgpl.sh): no x264 /
 * x265, so H.264 / HEVC go through the system encoders — VideoToolbox on a Mac (what 剪映 uses too), Media
 * Foundation / Quick Sync / NVENC / AMF on Windows — at a bitrate picked like 剪映's 更低 / 推荐 / 更高.
 * A development FFmpeg that still has libx264 keeps working as a fallback.
 */

export type { ExportFormat, ExportQuality, ExportVideo, VideoCodec } from "../core/export-video.ts";
export { bitrateFor, DEFAULT_EXPORT, estimateBytes, FRAME_RATES, outputSize, RESOLUTIONS } from "../core/export-video.ts";

let encoderList: Promise<Set<string>> | null = null;
/** The video encoders this FFmpeg has (asked once). */
export function encoders(ffmpeg = FFMPEG): Promise<Set<string>> {
  encoderList ??= run(ffmpeg, ["-hide_banner", "-encoders"], { check: false })
    .then((r) => new Set([...r.stdout.matchAll(/^\s*V\S*\s+(\S+)/gm)].map((m) => m[1]!)))
    .catch(() => new Set<string>());
  return encoderList;
}

const HW: Record<VideoCodec, string[]> = {
  h264: ["h264_videotoolbox", "h264_mf", "h264_qsv", "h264_nvenc", "h264_amf"],
  hevc: ["hevc_videotoolbox", "hevc_mf", "hevc_qsv", "hevc_nvenc", "hevc_amf"],
};

/** The encoder to use for `codec`: a system / hardware one first, then x264 / x265 when present. */
export function pickEncoder(available: Set<string>, codec: VideoCodec): string | null {
  return HW[codec].find((e) => available.has(e)) ?? (codec === "h264" ? (available.has("libx264") ? "libx264" : null) : (available.has("libx265") ? "libx265" : null));
}

/**
 * FFmpeg output arguments for one video stream (no audio, no output file). `draft` = a quick working copy (AI
 * samples, previews): lower bitrate, speed first.
 */
export function videoArgs(encoder: string, o: { codec: VideoCodec; bitrate: number; draft?: boolean }): string[] {
  const b = o.draft ? Math.round(o.bitrate * 0.5) : o.bitrate;
  const rate = ["-b:v", String(b), "-maxrate", String(Math.round(b * 1.5)), "-bufsize", String(b * 2)];
  const tag = o.codec === "hevc" ? ["-tag:v", "hvc1"] : [];
  if (encoder === "libx264") return ["-c:v", "libx264", "-preset", o.draft ? "veryfast" : "medium", "-crf", o.draft ? "26" : "18", "-pix_fmt", "yuv420p"];
  if (encoder === "libx265") return ["-c:v", "libx265", "-preset", o.draft ? "veryfast" : "medium", "-crf", o.draft ? "30" : "22", "-pix_fmt", "yuv420p", ...tag];
  if (encoder.endsWith("_videotoolbox")) {
    // options every FFmpeg from 4.4 on understands (prio_speed and q:v are newer)
    return ["-c:v", encoder, ...rate, "-profile:v", o.codec === "hevc" ? "main" : "high", "-allow_sw", "1", "-pix_fmt", "yuv420p", ...tag];
  }
  return ["-c:v", encoder, ...rate, "-pix_fmt", "yuv420p", ...tag];
}

/** Everything a render needs for its video stream: the encoder arguments for this FFmpeg. */
export async function encodeArgs(o: { codec?: VideoCodec; quality?: ExportQuality; width: number; height: number; fps: number; draft?: boolean }): Promise<string[]> {
  const codec = o.codec ?? "h264";
  const available = await encoders();
  const encoder = pickEncoder(available, codec) ?? (codec === "hevc" ? pickEncoder(available, "h264") : null);
  if (!encoder) throw new Error("这台电脑上的 FFmpeg 没有可用的 H.264 编码器");
  const used: VideoCodec = encoder.includes("264") ? "h264" : codec;
  return videoArgs(encoder, { codec: used, bitrate: bitrateFor(o.width, o.height, o.fps, o.quality ?? "recommended", used), draft: o.draft });
}
