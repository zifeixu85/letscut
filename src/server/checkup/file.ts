import { existsSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { paletteOf } from "../../core/brand/color.ts";
import type { CaptionLook, FrameColors } from "../../core/checkup/colors.ts";
import type { FileMeasure } from "../../core/checkup/file.ts";
import type { TextSample } from "../../core/checkup/model.ts";
import type { Project } from "../../core/model.ts";
import { loudness } from "../brand/reference.ts";
import { FFMPEG, FFPROBE } from "../media.ts";
import { run } from "../process.ts";
import { fileFrame } from "./frames.ts";

/** Measuring the finished file: stream lengths, peaks, loudness, colours; and where each sound effect really starts. */

export async function measureFile(file: string, signal?: AbortSignal): Promise<FileMeasure> {
  const probe = JSON.parse((await run(FFPROBE, ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", file], { signal })).stdout) as {
    format: { duration?: string }; streams: Array<{ codec_type: string; duration?: string; tags?: { DURATION?: string } }>;
  };
  // mp4 gives each stream its length; matroska keeps it in a tag (hh:mm:ss.frac)
  const tagged = (v?: string) => {
    const m = v ? /^(\d+):(\d+):([\d.]+)$/.exec(v) : null;
    return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : undefined;
  };
  const len = (kind: string) => {
    const s = probe.streams.find((x) => x.codec_type === kind);
    return s ? Number(s.duration ?? tagged(s.tags?.DURATION) ?? probe.format.duration ?? 0) : undefined;
  };
  const video = len("video") ?? 0;
  const audio = len("audio");
  if (audio === undefined) return { video };
  const stats = await run(FFMPEG, ["-hide_banner", "-v", "info", "-i", file, "-vn", "-af", "astats=measure_perchannel=none:measure_overall=Peak_level+Peak_count", "-f", "null", "-"], { signal, nice: true, check: false });
  const overall = stats.stderr.split("Overall").pop() ?? "";
  const peak = /Peak level dB:\s*(-?[\d.]+|-inf)/.exec(overall);
  const count = /Peak count:\s*(\d+)/.exec(overall);
  const level = await loudness(file, signal);
  return {
    video, audio,
    ...(peak && peak[1] !== "-inf" ? { peak: Number(peak[1]) } : {}),
    ...(count ? { peakCount: Number(count[1]) } : {}),
    ...level,
  };
}

const FRAME_LOOKS = 40;
const LOOK_W = 160;
const CAPTION_LOOKS = 12;

/** Colours of frames spread over the file (FRAME_LOOKS of them), and of the caption letters where captions were measured. */
export async function measureColors(p: Project, file: string, samples: readonly TextSample[], seconds: number, signal?: AbortSignal): Promise<{ frames: FrameColors[]; captions: CaptionLook[] }> {
  const dir = await mkdtemp(join(tmpdir(), "aicut-colors-"));
  try {
    const fps = Math.min(2, FRAME_LOOKS / Math.max(1, seconds));
    const h = Math.max(2, Math.round((LOOK_W * p.settings.height) / p.settings.width / 2) * 2);
    const raw = join(dir, "frames.rgb");
    await run(FFMPEG, ["-y", "-v", "error", "-i", file, "-an", "-vf", `fps=${fps},scale=${LOOK_W}:${h}:flags=area,format=rgb24`, "-f", "rawvideo", raw], { signal, nice: true });
    const buf = await readFile(raw);
    const size = LOOK_W * h * 3;
    const frames = Array.from({ length: Math.floor(buf.length / size) }, (_, i) => ({
      t: Math.round((i / fps) * 100) / 100,
      swatches: paletteOf(new Uint8Array(buf.buffer, buf.byteOffset + i * size, size), { max: 10, merge: 4, minShare: 0.005 }),
    }));
    const caps = samples.filter((s) => s.from === "caption" && s.rect[2] - s.rect[0] > 8 && s.rect[3] - s.rect[1] > 8);
    const picked = caps.length <= CAPTION_LOOKS ? caps : Array.from({ length: CAPTION_LOOKS }, (_, k) => caps[Math.floor(((k + 0.5) * caps.length) / CAPTION_LOOKS)]!);
    const k = await fileScale(file, p);
    const captions: CaptionLook[] = [];
    for (const s of picked) {
      const [l, t, r, b] = s.rect;
      const crop = { x: Math.max(0, l * k), y: Math.max(0, t * k), w: (r - l) * k, h: (b - t) * k };
      const px = await fileFrame(file, s.t + 0.05, Math.max(8, Math.round(crop.w / 2) * 2), Math.max(8, Math.round(crop.h / 2) * 2), crop, signal);
      captions.push({ t: s.t, text: s.text, swatches: paletteOf(px, { max: 6, merge: 8, minShare: 0.04 }) });
    }
    return { frames, captions };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** File px per canvas px (the export may be another size than the canvas). */
async function fileScale(file: string, p: Project): Promise<number> {
  const r = await run(FFPROBE, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width", "-of", "csv=p=0", file]);
  const w = Number(r.stdout.trim());
  return w > 0 ? w / p.settings.width : 1;
}

const onsetCache = new Map<string, number>();
const RATE = 8000;
/** 4 ms windows */
const WIN = 32;

/** Seconds into a sound file before it is really heard: the first moment at a tenth of its loudest in the first 3 s. */
export async function soundOnset(path: string, signal?: AbortSignal): Promise<number> {
  const st = statSync(path);
  const key = `${path}|${st.size}|${st.mtimeMs}`;
  const known = onsetCache.get(key);
  if (known !== undefined) return known;
  const dir = await mkdtemp(join(tmpdir(), "aicut-onset-"));
  try {
    const raw = join(dir, "s.f32");
    await run(FFMPEG, ["-y", "-v", "error", "-t", "3", "-i", path, "-vn", "-ac", "1", "-ar", String(RATE), "-f", "f32le", raw], { signal, nice: true });
    const b = await readFile(raw);
    const x = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.length & ~3)));
    const rms = Array.from({ length: Math.floor(x.length / WIN) }, (_, i) => {
      let s = 0;
      for (let k = i * WIN; k < (i + 1) * WIN; k++) s += x[k]! * x[k]!;
      return Math.sqrt(s / WIN);
    });
    const top = Math.max(0, ...rms);
    const i = top > 0 ? rms.findIndex((v) => v >= top * 0.1) : 0;
    const at = Math.round(((Math.max(0, i) * WIN) / RATE) * 1000) / 1000;
    onsetCache.set(key, at);
    return at;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Where each sound effect used in the project starts being heard, by asset id. */
export async function soundOnsets(p: Project, signal?: AbortSignal): Promise<Map<string, number>> {
  const used = new Set(p.tracks.filter((t) => t.kind === "sfx").flatMap((t) => t.clips.map((c) => c.assetId)));
  const out = new Map<string, number>();
  for (const a of p.assets) {
    if (!used.has(a.id) || !existsSync(a.path)) continue;
    out.set(a.id, await soundOnset(a.path, signal).catch(() => 0));
  }
  return out;
}
