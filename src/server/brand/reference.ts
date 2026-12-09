import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { nanoid } from "nanoid";
import { paletteOf } from "../../core/brand/color.ts";
import {
  bandSig, captionColors, confirmedHits, captionPlace, cutStats, isFadingIn, meanLuma, onsets, RuleCard, rowProfile, textBands, toGray, type FrameText,
} from "../../core/brand/rulecard.ts";
import { soundWindows } from "../enhance/sounds.ts";
import { FFMPEG, FFPROBE } from "../media.ts";
import { run } from "../process.ts";
import { BRAND_DIR } from "./store.ts";
import { writeAtomic } from "../base/json-file.ts";

/**
 * Measure a reference video into a rule card (core/brand/rulecard.ts), with ffmpeg on this Mac: cuts (scene change),
 * colours and text bands (frames sampled twice a second, at most MAX_FRAMES), sound hits (the high-pitched part's
 * level), loudness (EBU R128), the first frame. The video itself is only read.
 */

export const CARDS_DIR = join(BRAND_DIR, "cards");
const MAX_FRAMES = 240;
/** sampled frames are this wide (px); text bands are found on them */
const LOOK_W = 180;
/** level step for sound hits (ms) */
const STEP_MS = 10;
const SCENE_THRESHOLD = 10;

interface Probe { seconds: number; width: number; height: number; audio: boolean }

async function probeVideo(file: string): Promise<Probe> {
  const r = await run(FFPROBE, ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", file]);
  const j = JSON.parse(r.stdout) as { format: { duration?: string }; streams: Array<{ codec_type: string; width?: number; height?: number; side_data_list?: Array<{ rotation?: number }>; tags?: { rotate?: string } }> };
  const v = j.streams.find((s) => s.codec_type === "video");
  if (!v?.width || !v.height) throw new Error("这个文件没有画面");
  const rot = Math.abs(Number(v.tags?.rotate ?? v.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0)) % 180 === 90;
  return { seconds: Number(j.format.duration ?? 0), width: rot ? v.height : v.width, height: rot ? v.width : v.height, audio: j.streams.some((s) => s.codec_type === "audio") };
}

/** Cut times (seconds) by scene change. */
export async function sceneCuts(file: string, signal?: AbortSignal): Promise<number[]> {
  const r = await run(FFMPEG, ["-hide_banner", "-v", "info", "-i", file, "-an", "-vf", `scale=320:-2,scdet=threshold=${SCENE_THRESHOLD}`, "-f", "null", "-"], { signal, nice: true, check: false });
  return [...`${r.stdout}\n${r.stderr}`.matchAll(/lavfi\.scd\.time:\s*([\d.]+)/g)].map((m) => Number(m[1]));
}

/** Frames as rgb24, LOOK_W wide, `fps` a second. */
async function sampleFrames(file: string, fps: number, height: number, dir: string, signal?: AbortSignal): Promise<Uint8Array[]> {
  const raw = join(dir, "frames.rgb");
  await run(FFMPEG, ["-y", "-v", "error", "-i", file, "-an", "-vf", `fps=${fps},scale=${LOOK_W}:${height}:flags=area,format=rgb24`, "-f", "rawvideo", raw], { signal, nice: true });
  const buf = await readFile(raw);
  const size = LOOK_W * height * 3;
  return Array.from({ length: Math.floor(buf.length / size) }, (_, i) => new Uint8Array(buf.buffer, buf.byteOffset + i * size, size));
}

/** Frames looked at full size for the caption colour. */
const COLOR_LOOKS = 20;
const COLOR_W = 720;

/** At most `n` of `xs`, spread evenly. */
const evenly = <T>(xs: readonly T[], n: number): T[] => (xs.length <= n ? [...xs] : Array.from({ length: n }, (_, k) => xs[Math.floor(((k + 0.5) * xs.length) / n)]!));

/** The caption band of the sampled frames numbered `picks`, as rgb24 at up to COLOR_W wide. */
async function bandCrops(file: string, fps: number, band: { top: number; bottom: number }, info: Probe, picks: readonly number[], dir: string, signal?: AbortSignal): Promise<Uint8Array[]> {
  if (!picks.length) return [];
  const w = Math.min(COLOR_W, Math.round(info.width / 2) * 2);
  const scaledH = Math.round((w * info.height) / info.width);
  const top = Math.max(0, Math.floor(band.top * scaledH) - 2);
  const h = Math.max(2, Math.min(scaledH - top, Math.ceil((band.bottom - band.top) * scaledH) + 4));
  const raw = join(dir, "bands.rgb");
  const select = picks.map((n) => `eq(n\\,${n})`).join("+");
  await run(FFMPEG, ["-y", "-v", "error", "-i", file, "-an", "-vf", `fps=${fps},select='${select}',scale=${w}:${scaledH},crop=${w}:${h}:0:${top},format=rgb24`, "-fps_mode", "passthrough", "-f", "rawvideo", raw], { signal, nice: true });
  const buf = await readFile(raw);
  const size = w * h * 3;
  return Array.from({ length: Math.floor(buf.length / size) }, (_, i) => new Uint8Array(buf.buffer, buf.byteOffset + i * size, size));
}

/** Level (dB) of the high-pitched part of the sound every STEP_MS. */
async function hitLevels(file: string, dir: string, signal?: AbortSignal): Promise<number[]> {
  const raw = join(dir, "hi.f32");
  const rate = 16000;
  await run(FFMPEG, ["-y", "-v", "error", "-i", file, "-vn", "-ac", "1", "-af", "highpass=f=2500,highpass=f=2500", "-ar", String(rate), "-f", "f32le", raw], { signal, nice: true });
  const buf = await readFile(raw);
  const x = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + (buf.length & ~3)));
  const per = (rate * STEP_MS) / 1000;
  return Array.from({ length: Math.floor(x.length / per) }, (_, i) => {
    let s = 0;
    for (let k = i * per; k < (i + 1) * per; k++) s += x[k]! * x[k]!;
    return 10 * Math.log10(s / per + 1e-12);
  });
}

export async function loudness(file: string, signal?: AbortSignal): Promise<{ lufs?: number; truePeak?: number }> {
  const r = await run(FFMPEG, ["-hide_banner", "-v", "info", "-i", file, "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"], { signal, nice: true, check: false });
  const summary = r.stderr.split("Summary:").pop() ?? "";
  const i = /I:\s+(-?[\d.]+) LUFS/.exec(summary);
  const tp = /Peak:\s+(-?[\d.]+) dBFS/.exec(summary);
  return { ...(i ? { lufs: Number(i[1]) } : {}), ...(tp ? { truePeak: Number(tp[1]) } : {}) };
}

/** Mean brightness of the frame at `t` seconds (0–1). */
async function lumaAt(file: string, t: number, dir: string, signal?: AbortSignal): Promise<number> {
  const raw = join(dir, `luma-${nanoid(4)}.rgb`);
  await run(FFMPEG, ["-y", "-v", "error", "-ss", String(t), "-i", file, "-frames:v", "1", "-vf", "scale=64:64,format=rgb24", "-f", "rawvideo", raw], { signal, nice: true });
  return meanLuma(new Uint8Array(await readFile(raw)));
}

const cardFile = (id: string) => join(CARDS_DIR, `${id}.json`);

export async function readRuleCard(id: string): Promise<RuleCard> {
  if (!/^[\w-]{1,40}$/.test(id)) throw new Error("规则卡编号不对");
  if (!existsSync(cardFile(id))) throw new Error("没有这张规则卡");
  return RuleCard.parse(JSON.parse(await readFile(cardFile(id), "utf8")));
}

export async function listRuleCards(): Promise<Array<Pick<RuleCard, "id" | "name" | "measuredAt" | "source">>> {
  if (!existsSync(CARDS_DIR)) return [];
  const names = (await readdir(CARDS_DIR)).filter((n) => n.endsWith(".json"));
  const cards = await Promise.all(names.map((n) => readRuleCard(n.slice(0, -5)).catch(() => null)));
  return cards.filter((c): c is RuleCard => Boolean(c)).map(({ id, name, measuredAt, source }) => ({ id, name, measuredAt, source })).sort((a, b) => b.measuredAt.localeCompare(a.measuredAt));
}

/** Measure `file` into a new rule card and keep it (with its first frame). */
export async function measureReference(file: string, opts: { name?: string; signal?: AbortSignal; onProgress?: (x: number, detail: string) => void } = {}): Promise<RuleCard> {
  const { signal } = opts;
  const step = (x: number, detail: string) => opts.onProgress?.(x, detail);
  const info = await probeVideo(file);
  if (info.seconds < 1) throw new Error("参考视频太短（不到 1 秒）");
  const id = `rc_${nanoid(8)}`;
  const dir = await mkdtemp(join(tmpdir(), "aicut-ref-"));
  const notes: string[] = [];
  try {
    step(0.05, "正在找换镜头的地方");
    const cuts = cutStats(await sceneCuts(file, signal), info.seconds);
    step(0.35, "正在看颜色和字");
    const fps = Math.min(2, MAX_FRAMES / info.seconds);
    const lookH = Math.max(2, Math.round((LOOK_W * info.height) / info.width / 2) * 2);
    const frames = await sampleFrames(file, fps, lookH, dir, signal);
    const all = new Uint8Array(frames.reduce((n, f) => n + f.length, 0));
    frames.reduce((at, f) => { all.set(f, at); return at + f.length; }, 0);
    const palette = paletteOf(all, { max: 6, merge: 10, minShare: 0.02 });
    const texts: FrameText[] = frames.map((f, i) => {
      const gray = toGray(f);
      return { t: i / fps, bands: textBands(rowProfile(gray, LOOK_W)).map((b) => ({ ...b, sig: bandSig(gray, LOOK_W, lookH, b) })) };
    });
    const place = captionPlace(texts);
    const band = place.band;
    const shown = band ? texts.flatMap((x, i) => (x.bands.some((b) => Math.abs((b.top + b.bottom) / 2 - (band.top + band.bottom) / 2) < 0.035) ? [i] : [])) : [];
    // letters are a pixel or two wide at the looking size: their colour is read on the band at full size
    const colors = band ? captionColors(await bandCrops(file, fps, band, info, evenly(shown, COLOR_LOOKS), dir, signal)) : {};
    notes.push("字幕位置、字高和字色按画面里反复出现、内容在变的文字带推断，不是逐字认出来的");
    if (place.fixed.length) notes.push(`另有 ${place.fixed.length} 处一直不变的文字（常驻标题、栏目名），中线在画高 ${place.fixed.map((b) => `${Math.round(((b.top + b.bottom) / 2) * 100)}%`).join("、")}`);
    step(0.65, "正在听声音");
    let hits: number | undefined;
    let level: { lufs?: number; truePeak?: number } = {};
    if (info.audio) {
      const jumps = onsets(await hitLevels(file, dir, signal), STEP_MS);
      const heard = await soundWindows(file).catch(() => null);
      const found = heard ? confirmedHits(jumps, heard) : jumps;
      hits = Math.round((found.length / info.seconds) * 60 * 10) / 10;
      level = await loudness(file, signal);
      notes.push(heard
        ? "短促音效：声音突然变响、且本机声音识别听出不是人声也不是配乐的地方；盖在说话上的音效会漏数"
        : "短促音效按高音突然变响推断（这台电脑认不了声音种类），可能把齿音算进去");
    } else notes.push("参考视频没有声音");
    step(0.85, "正在看第一帧");
    await mkdir(CARDS_DIR, { recursive: true });
    const first = join(CARDS_DIR, `${id}-first.jpg`);
    await run(FFMPEG, ["-y", "-v", "error", "-i", file, "-frames:v", "1", "-q:v", "3", first], { signal, nice: true });
    const luma0 = meanLuma(frames[0] ?? new Uint8Array());
    const later = await lumaAt(file, Math.min(1, info.seconds / 2), dir, signal);
    const card = RuleCard.parse({
      id,
      name: opts.name?.trim() || basename(file),
      source: { file, name: basename(file), seconds: Math.round(info.seconds * 100) / 100, width: info.width, height: info.height },
      measuredAt: new Date().toISOString(),
      palette,
      captions: {
        found: Boolean(band),
        ...(band ? { lineHeight: Math.round((band.bottom - band.top) * 1000) / 1000, centerY: Math.round(((band.top + band.bottom) / 2) * 1000) / 1000, share: Math.round(band.share * 100) / 100 } : { share: 0 }),
        ...colors,
      },
      cuts,
      rates: { bigText: Math.round((place.bigText.length / info.seconds) * 60 * 10) / 10, ...(hits !== undefined ? { hits } : {}) },
      loudness: level,
      firstFrame: { file: first, luma: luma0, fadeIn: isFadingIn(luma0, later), text: (texts[0]?.bands.length ?? 0) > 0 },
      notes,
    });
    await writeAtomic(cardFile(id), `${JSON.stringify(card, null, 2)}\n`);
    step(1, "量好了");
    return card;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
