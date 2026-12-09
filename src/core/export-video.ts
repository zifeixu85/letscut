/**
 * Export settings like 剪映's (分辨率 / 帧率 / 编码 / 清晰度 / 格式) and the arithmetic behind them, shared by the
 * server (src/server/encode.ts picks the encoder) and the export dialog (sizes and estimates).
 */

export type VideoCodec = "h264" | "hevc";
export type ExportQuality = "low" | "recommended" | "high";
export type ExportFormat = "mp4" | "mov";

/** What the user picks when exporting (剪映-style); unset fields follow the project. */
export interface ExportVideo {
  /** the short side in pixels: 480 / 720 / 1080 / 1440 (2K) / 2160 (4K) */
  resolution?: number;
  fps?: number;
  codec: VideoCodec;
  quality: ExportQuality;
  format: ExportFormat;
}

export const DEFAULT_EXPORT: ExportVideo = { codec: "h264", quality: "recommended", format: "mp4" };
export const RESOLUTIONS = [480, 720, 1080, 1440, 2160] as const;
export const FRAME_RATES = [24, 25, 30, 50, 60] as const;

/** H.264 at 30 fps, Mbps, by short side: 更低 / 推荐 / 更高 (close to 剪映's choices). */
const H264_MBPS: Array<[number, [number, number, number]]> = [
  [480, [1.5, 2.5, 4]],
  [720, [3, 5, 8]],
  [1080, [6, 10, 16]],
  [1440, [12, 18, 28]],
  [2160, [25, 40, 60]],
];

/** Target bitrate in bits/s: interpolated by pixel count, scaled for frame rate, about 30 % less for HEVC. */
export function bitrateFor(width: number, height: number, fps: number, quality: ExportQuality, codec: VideoCodec): number {
  const short = Math.min(width, height);
  const level = quality === "low" ? 0 : quality === "high" ? 2 : 1;
  let mbps = H264_MBPS[H264_MBPS.length - 1]![1][level];
  for (let i = 0; i < H264_MBPS.length; i++) {
    const [side, rates] = H264_MBPS[i]!;
    if (short <= side) {
      if (i === 0) { mbps = rates[level] * (short / side) ** 2; break; }
      const [prevSide, prev] = H264_MBPS[i - 1]!;
      const f = (short * short - prevSide * prevSide) / (side * side - prevSide * prevSide);
      mbps = prev[level] + (rates[level] - prev[level]) * f;
      break;
    }
  }
  const fpsScale = fps > 30 ? 1 + 0.5 * Math.min(1, (fps - 30) / 30) : 1;
  return Math.round(mbps * fpsScale * (codec === "hevc" ? 0.7 : 1) * 1e6);
}

/** Output size for a chosen short side, keeping the canvas shape (even numbers for the encoders). */
export function outputSize(canvas: { width: number; height: number }, resolution?: number): { width: number; height: number } {
  if (!resolution) return canvas;
  const k = resolution / Math.min(canvas.width, canvas.height);
  const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
  return { width: even(canvas.width * k), height: even(canvas.height * k) };
}

/** Rough file size of an export (video + 192 kbps audio), for the export dialog. */
export function estimateBytes(width: number, height: number, fps: number, quality: ExportQuality, codec: VideoCodec, seconds: number): number {
  return Math.round(((bitrateFor(width, height, fps, quality, codec) + 192_000) * seconds) / 8);
}
