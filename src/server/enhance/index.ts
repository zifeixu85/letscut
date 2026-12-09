import { PRODUCT } from "../../core/product.ts";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { nanoid } from "nanoid";
import { z } from "zod";
import { originalOf, shiftWords, withEffect, type Effect } from "../../core/derived.ts";
import type { Asset, Clip, Project } from "../../core/model.ts";
import type { OpInput } from "../../core/ops.ts";
import { CACHE_DIR, MODELS_DIR } from "../config.ts";
import { encodeArgs } from "../encode.ts";
import { FFMPEG, probe } from "../media.ts";
import { run } from "../process.ts";
import type { Services } from "../services.ts";
import { TOOL_WAIT_MS } from "../services.ts";
import { registerTool, type ToolContext } from "../tools.ts";
import { vision, visionCapabilities } from "./vision.ts";
import { startEffect } from "./tasks.ts";
import { cachedStep, dropStaleTemps, sweepStaleTemps, tempIn } from "./steps.ts";
import { writeAtomic } from "../base/json-file.ts";
import { keepForProject } from "../base/project-media.ts";

/**
 * Enhancements are processed copies of an asset: voice cleanup on the whole file (the picture is copied, not
 * re-encoded), background removal / blur / colour and smooth slow motion on the part the timeline uses. Every
 * copy is made from the original with the whole effect chain, so effects never stack generations; clips are
 * switched to the copy (and back when all effects are off), all through ops, so it is one undo step.
 */

export const EffectId = z.enum(["voice", "background", "smooth", "stabilize", "deflicker", "mosaic"]);
export type EffectId = z.infer<typeof EffectId>;

const Gain = z.number().min(-8).max(8);
export const VoiceParams = z.object({
  /** noise reduction 0–1 */
  denoise: z.number().min(0).max(1).default(0.5),
  /** less mud, more presence, tamed sibilance, steadier level */
  clarity: z.boolean().default(true),
  /** loudness to -16 LUFS (platform standard) */
  level: z.boolean().default(true),
  /** tone correction in dB (low ≈150 Hz, mid ≈1 kHz, high ≈5 kHz), set by match_voices to make clips sound alike */
  eq: z.object({ low: Gain.default(0), mid: Gain.default(0), high: Gain.default(0) }).optional(),
});
export const BackgroundParams = z.object({
  mode: z.enum(["remove", "blur", "color", "image"]).default("remove"),
  blur: z.number().min(4).max(80).default(28),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#111111"),
  image: z.string().optional(),
  quality: z.enum(["balanced", "accurate"]).default("balanced"),
});
export const SmoothParams = z.object({ factor: z.union([z.literal(2), z.literal(3), z.literal(4)]).default(2) });
export const StabilizeParams = z.object({
  /** how calm the camera path becomes: frames each side of the smoothing window (30 fps: 15 ≈ half a second) */
  smooth: z.number().int().min(4).max(60).default(15),
  /** the most it may zoom in to hide the moved edges */
  maxZoom: z.number().min(1).max(1.3).default(1.12),
});
export const DeflickerParams = z.object({ size: z.number().int().min(3).max(21).default(7) });
export const MosaicParams = z.object({
  /** every face, or one object followed from `box` */
  target: z.enum(["faces", "box"]).default("faces"),
  /** x, y, w, h (0–1, top-left origin) in the source frame at `at` */
  box: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0.005).max(1), z.number().min(0.005).max(1)]).optional(),
  /** source time (seconds) where `box` is drawn; frames before it keep the box */
  at: z.number().min(0).optional(),
  style: z.enum(["pixelate", "blur"]).default("pixelate"),
  /** mosaic cell size in px for a 1080 px tall picture */
  size: z.number().min(6).max(80).default(24),
  /** grow each box by this fraction */
  pad: z.number().min(0).max(1).default(0.25),
  /** box: follow the object as it moves (false: keep the box where it is — logos, screen text, a steady shot) */
  follow: z.boolean().default(true),
});

const PARAMS: Record<EffectId, z.ZodTypeAny> = { voice: VoiceParams, background: BackgroundParams, smooth: SmoothParams, stabilize: StabilizeParams, deflicker: DeflickerParams, mosaic: MosaicParams };
export const LABEL: Record<EffectId, string> = { voice: "声音增强", background: "背景处理", smooth: "顺滑慢动作", stabilize: "防抖", deflicker: "去闪烁", mosaic: "打码" };
/** extra source kept around the used part, so small trims do not need re-processing */
const HANDLE = 1_000_000;

const s = (us: number) => (us / 1e6).toFixed(3);
const sourceSpan = (c: Clip) => c.duration * c.speed;

/** Clips playing `original` or any processed copy of it, with the copy's offset. */
function clipsOf(p: Project, original: Asset) {
  const ids = new Map<string, number>([[original.id, 0]]);
  for (const a of p.assets) if (a.derivedFrom?.assetId === original.id) ids.set(a.id, a.derivedFrom.offset);
  return p.tracks.flatMap((t) => t.clips.filter((c) => c.assetId && ids.has(c.assetId)).map((c) => ({ clip: c, offset: ids.get(c.assetId!)! })));
}

/** The source range a chain has to cover: the whole file for voice only, else what the timeline uses. */
export function planRange(p: Project, original: Asset, chain: Effect[]): { offset: number; duration: number } {
  // a photo has no time: it is processed whole
  if (original.kind === "image" || chain.every((e) => e.id === "voice")) return { offset: 0, duration: original.duration };
  const uses = clipsOf(p, original);
  const start = Math.min(...uses.map((u) => u.clip.in + u.offset));
  const end = Math.max(...uses.map((u) => u.clip.in + u.offset + sourceSpan(u.clip)));
  const offset = Math.max(0, start - HANDLE);
  return { offset, duration: Math.min(original.duration, end + HANDLE) - offset };
}

const RNNOISE = join(MODELS_DIR, "rnnoise-std.rnnn");

export function voiceFilter(v: z.infer<typeof VoiceParams>): string {
  // a voice is mono: denoise one channel, give the result back as stereo (players and 剪映 expect it)
  const f = ["aformat=channel_layouts=mono", "highpass=f=75"];
  // RNNoise (bundled model) also removes changing noise — keyboard, fans, street; a blend below 0.5 keeps some air.
  // Measured on pink noise: speech-to-noise gap 18 → 37 dB after the whole chain (spectral denoise alone: 25 dB)
  if (v.denoise > 0 && existsSync(RNNOISE)) f.push(`arnndn=m=${RNNOISE.replace(/[\\:']/g, "\\$&")}:mix=${Math.min(1, 0.5 + v.denoise).toFixed(2)}`);
  else if (v.denoise > 0) f.push(`afftdn=nr=${Math.round(6 + v.denoise * 22)}:nf=-${Math.round(40 + v.denoise * 15)}:tn=1`);
  if (v.denoise > 0.8) f.push("afftdn=nr=10:nf=-50:tn=1");
  if (v.eq) {
    const bands: Array<[number, number]> = [[150, v.eq.low], [1000, v.eq.mid], [5000, v.eq.high]];
    for (const [f0, g] of bands) if (Math.abs(g) >= 0.5) f.push(`equalizer=f=${f0}:t=o:w=1.5:g=${g.toFixed(1)}`);
  }
  if (v.clarity) f.push("equalizer=f=220:t=q:w=1:g=-2.5", "equalizer=f=3400:t=q:w=1.2:g=2.5", "deesser=i=0.35", "acompressor=threshold=-21dB:ratio=2.6:attack=8:release=180:makeup=2");
  if (v.level) f.push("loudnorm=I=-16:TP=-1.5:LRA=11");
  // loudnorm works at 192 kHz; bring it back to the usual rate
  f.push("aresample=48000", "aformat=sample_rates=48000:channel_layouts=stereo");
  return f.join(",");
}

interface Built { path: string; alpha: boolean }

/** bump when the processing itself changes, so older cached results are not reused */
const BUILD_VERSION = 3;
/** bump when only the final pass changes: its results are made again, helper steps such as masks are reused */
const OUTPUT_VERSION = 1;
const building = new Map<string, Promise<Built>>();

/** Make the processed file for `chain` over the range (cached by source file, range, chain and its inputs). */
function build(original: Asset, chain: Effect[], range: { offset: number; duration: number }, report: (x: number, msg: string) => void): Promise<Built> {
  const st = statSync(original.path);
  const bg = chain.find((e) => e.id === "background");
  const bgp = bg ? BackgroundParams.parse(bg.params) : null;
  const image = bgp?.mode === "image" && bgp.image ? statSync(bgp.image).mtimeMs : null;
  const key = createHash("sha1").update(JSON.stringify([BUILD_VERSION, OUTPUT_VERSION, original.path, st.size, st.mtimeMs, range, chain, image, existsSync(RNNOISE)])).digest("hex").slice(0, 16);
  // the same work asked for twice (two projects, a double click) shares one run
  let job = building.get(key);
  if (!job) {
    job = make(key, original, chain, range, report).finally(() => building.delete(key));
    building.set(key, job);
  }
  return job;
}

const param = <T extends z.ZodTypeAny>(chain: Effect[], id: EffectId, schema: T): z.infer<T> | null => {
  const e = chain.find((x) => x.id === id);
  return e ? schema.parse(e.params) : null;
};

/**
 * The stages, in a fixed order whatever order the effects were added in: stabilize → smooth (interpolate) → masks
 * from the (stabilized) frames → one FFmpeg pass: deflicker → mosaic → background, with the voice chain on the audio.
 */
async function make(key: string, original: Asset, chain: Effect[], range: { offset: number; duration: number }, report: (x: number, msg: string) => void): Promise<Built> {
  const dir = join(CACHE_DIR, "enhanced", key);
  const video = original.kind === "video";
  const voice = param(chain, "voice", VoiceParams);
  const bgp = video ? param(chain, "background", BackgroundParams) : null;
  const smooth = video ? param(chain, "smooth", SmoothParams) : null;
  const stab = video ? param(chain, "stabilize", StabilizeParams) : null;
  const flick = video ? param(chain, "deflicker", DeflickerParams) : null;
  const mosaic = video ? param(chain, "mosaic", MosaicParams) : null;
  const alpha = bgp?.mode === "remove";
  const out = join(dir, original.kind === "audio" ? "enhanced.m4a" : original.kind === "image" ? "enhanced.png" : alpha ? "enhanced.webm" : "enhanced.mp4");
  if (existsSync(out)) return { path: out, alpha };
  await mkdir(dir, { recursive: true });
  // what a stopped app left half-written: everywhere under cache/enhanced once per run, then here and among the steps
  await sweepStaleTemps();
  await dropStaleTemps(dir);
  await dropStaleTemps(join(CACHE_DIR, "enhanced", "steps"));
  const start = s(range.offset), end = s(range.offset + range.duration), dur = s(range.duration);
  const steps = [stab, smooth, bgp, mosaic].filter(Boolean).length + 1;
  let step = 0;
  const part = (label: string) => { const i = step++; return (x: number) => report((i + x) / steps, `${label} ${Math.round(x * 100)}%`); };
  const tmp = tempIn(dir, extname(out), "part");
  const encode = async (args: string[], label: string) => {
    const prog = part(label);
    await run(FFMPEG, [...args, "-movflags", "+faststart", tmp], { nice: true, pool: "ffmpeg", keepStdout: false, onStdout: (chunk) => { const m = /out_time_us=(\d+)/.exec(chunk); if (m) prog(Math.min(0.99, Number(m[1]) / range.duration)); } })
      .catch(async (e) => { await rm(tmp, { force: true }); throw e; });
    await rename(tmp, out);
    await writeAtomic(join(dir, "chain.json"), JSON.stringify({ source: original.path, range, chain }));
    report(1, "完成");
    return { path: out, alpha };
  };
  /**
   * Run a helper step unless its result already exists. Steps are cached by what they depend on (source, range,
   * their own parameters and the steps before them), not by the whole chain: adding deflicker or a mosaic later
   * reuses the stabilized frames instead of stabilizing again.
   */
  const st = statSync(original.path);
  const stepFile = (id: unknown[]) => join(CACHE_DIR, "enhanced", "steps", `${createHash("sha1").update(JSON.stringify([BUILD_VERSION, original.path, st.size, st.mtimeMs, range, ...id])).digest("hex").slice(0, 16)}.mp4`);
  await mkdir(join(CACHE_DIR, "enhanced", "steps"), { recursive: true });
  const helperStep = async <T>(file: string, label: string, args: (file: string) => string[]): Promise<T | null> => {
    const prog = part(label);
    const { result, cached } = await cachedStep(file, (tmp) => vision<T>(args(tmp), { onProgress: prog }));
    if (cached) prog(1);
    return result;
  };

  // audio-only footage: just the voice chain
  if (original.kind === "audio") {
    return encode(["-y", "-v", "error", "-progress", "pipe:1", "-nostats", "-ss", start, "-t", dur, "-i", original.path, "-map", "0:a", "-vn",
      ...(voice ? ["-af", voiceFilter(voice)] : []), "-c:a", "aac", "-b:a", "192k"], "正在处理声音");
  }

  // a photo: the person cut out, the rest transparent (a PNG)
  if (original.kind === "image") {
    const cut = param(chain, "background", BackgroundParams);
    if (cut?.mode !== "remove") throw new Error("照片只能抠出人像（背景变透明）");
    // the photo turned upright once (as the preview shows it), so the mask and the picture are the same size whatever
    // FFmpeg does with the orientation, and the mask is scaled to that size
    const upright = stepFile(["upright"]).replace(/\.mp4$/, ".png");
    if (!existsSync(upright)) {
      const t = tempIn(dirname(upright), ".png");
      await run(FFMPEG, ["-y", "-v", "error", "-i", original.path, "-frames:v", "1", "-update", "1", t]).catch(async (e) => { await rm(t, { force: true }); throw e; });
      await rename(t, upright);
    }
    const size = await probe(upright, "image");
    // the person finder reads videos: the photo as a one-second clip, at most 1920 px on its long side
    const still = stepFile(["still"]);
    if (!existsSync(still)) {
      const t = tempIn(dirname(still), ".mp4");
      await run(FFMPEG, ["-y", "-v", "error", "-loop", "1", "-t", "1", "-i", upright, "-vf", "scale=1920:1920:force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p", "-r", "2",
        ...(await encodeArgs({ width: 1920, height: 1920, fps: 2, quality: "high" })), t], { nice: true }).catch(async (e) => { await rm(t, { force: true }); throw e; });
      await rename(t, still);
    }
    const mask = stepFile(["person", null, cut.quality]);
    await helperStep(mask, "正在识别人像", (f) => ["segment", "--in", still, "--start", "0", "--end", "1", "--out", f, "--quality", cut.quality]);
    // the finder answers with an empty (black) mask when there is nobody: say so rather than make the photo vanish
    if (!(await maskHasSomeone(mask))) throw new Error("这张照片里没有认出人，没有抠像");
    const tmp = tempIn(dir, ".png", "part");
    // the photo is read as a short loop so it lines up with the mask's frames (a single frame gives nothing with FFmpeg 7.1)
    await run(FFMPEG, ["-y", "-v", "error", "-loop", "1", "-t", "1", "-i", upright, "-i", mask, "-filter_complex", `[1:v]scale=${size.width}:${size.height},format=gray[m];[0:v]format=rgba[s];[s][m]alphamerge[fg]`, "-map", "[fg]", "-frames:v", "1", "-update", "1", tmp])
      .catch(async (e) => { await rm(tmp, { force: true }); throw e; });
    if (!existsSync(tmp)) throw new Error("抠像没有得到画面，请再试一次");
    await rename(tmp, out);
    await writeAtomic(join(dir, "chain.json"), JSON.stringify({ source: original.path, range, chain }));
    report(1, "完成");
    return { path: out, alpha: false };
  }

  // 1. stabilize: the frames everything else is measured on (times then start at 0)
  let geo = { path: original.path, from: start, to: end, origin: range.offset / 1e6 };
  let zoom = 1;
  if (stab) {
    const stable = stepFile(["stable", stab]);
    const r = await helperStep<{ zoom: number }>(stable, "正在防抖", (f) => ["stabilize", "--in", original.path, "--start", start, "--end", end, "--smooth", String(stab.smooth), "--max-zoom", String(stab.maxZoom), "--out", f]);
    zoom = r?.zoom ?? 1;
    geo = { path: stable, from: "0", to: dur, origin: 0 };
  }
  // 2. smooth slow motion: interpolated frames (picture only)
  let picture = { path: geo.path, ss: geo.from, t: dur };
  if (smooth) {
    const file = stepFile(["smooth", stab, smooth]);
    await helperStep(file, "正在补帧", (f) => ["interpolate", "--in", geo.path, "--start", geo.from, "--end", geo.to, "--factor", String(smooth.factor), "--out", f]);
    picture = { path: file, ss: "0", t: dur };
  }
  // 3. masks from the (stabilized) frames; with slow motion on they are repeated over the in-between frames
  let personMask: string | null = null;
  if (bgp) {
    personMask = stepFile(["person", stab, bgp.quality]);
    await helperStep(personMask, "正在识别人像", (f) => ["segment", "--in", geo.path, "--start", geo.from, "--end", geo.to, "--out", f, "--quality", bgp.quality]);
  }
  let mosaicMask: string | null = null;
  if (mosaic) {
    mosaicMask = stepFile(["mosaic", stab, mosaic.target, mosaic.box ?? null, mosaic.at ?? null, mosaic.pad, mosaic.follow]);
    const args = ["boxmask", "--in", geo.path, "--start", geo.from, "--end", geo.to, "--mode", mosaic.target, "--pad", String(mosaic.pad)];
    if (mosaic.target === "box" && mosaic.box) {
      // a stabilized picture is zoomed about the centre: move the box the same way
      const [x, y, w, h] = mosaic.box;
      const zb = [(x + w / 2 - 0.5) * zoom + 0.5 - (w * zoom) / 2, (y + h / 2 - 0.5) * zoom + 0.5 - (h * zoom) / 2, w * zoom, h * zoom].map((v) => Math.min(1, Math.max(0, v)).toFixed(4));
      // a box that does not follow is simply never handed to the tracker (its time lies past the end)
      const at = mosaic.follow ? Math.max(0, (mosaic.at ?? range.offset / 1e6) - range.offset / 1e6) + (stab ? 0 : range.offset / 1e6) : Number(geo.to) + 1;
      args.push("--box", zb.join(","), "--at", at.toFixed(3));
    }
    await helperStep(mosaicMask, mosaic.target === "faces" ? "正在找人脸" : "正在跟踪", (f) => [...args, "--out", f]);
  }

  // 4. one FFmpeg pass
  const W = original.width ?? 1920, H = original.height ?? 1080;
  // the picture's frame rate (interpolated frames included): masks and generated backgrounds follow it
  const fps = (original.fps ?? 30) * (smooth?.factor ?? 1);
  const args = ["-y", "-v", "error", "-progress", "pipe:1", "-nostats", "-ss", picture.ss, "-t", picture.t, "-i", picture.path];
  let next = 1;
  const input = (file: string, pre: string[] = []) => { args.push(...pre, "-i", file); return next++; };
  const personIn = personMask ? input(personMask) : -1;
  const mosaicIn = mosaicMask ? input(mosaicMask) : -1;
  const audioIn = original.hasAudio ? input(original.path, ["-ss", start, "-t", dur]) : -1;
  const imageIn = bgp?.mode === "image" && bgp.image ? input(bgp.image, ["-loop", "1"]) : -1;
  const maskOf = (i: number, name: string) => `[${i}:v]scale=${W}:${H}${smooth ? `,fps=${fps}` : ""},format=gray[${name}]`;
  const graph: string[] = [];
  let cur = "[0:v]";
  const filtered = Boolean(flick || mosaic || bgp);
  if (filtered) { graph.push(`${cur}scale=${W}:${H},setsar=1[p0]`); cur = "[p0]"; }
  if (flick) { graph.push(`${cur}deflicker=size=${flick.size}:mode=pm[pd]`); cur = "[pd]"; }
  if (mosaic && mosaicIn >= 0) {
    const cell = Math.max(2, Math.round((mosaic.size * H) / 1080));
    const hide = mosaic.style === "pixelate" ? `scale=${Math.max(2, Math.round(W / cell))}:${Math.max(2, Math.round(H / cell))},scale=${W}:${H}:flags=neighbor` : `scale=iw/4:-2,gblur=sigma=${Math.max(1, Math.round(cell / 5))},scale=${W}:${H}`;
    graph.push(`${cur}split[ma][mb]`, `[mb]${hide},format=yuva420p[mh]`, maskOf(mosaicIn, "mm"), "[mh][mm]alphamerge[mha]", "[ma][mha]overlay=format=auto[pm]");
    cur = "[pm]";
  }
  let vmap = cur === "[0:v]" ? "0:v" : cur;
  if (bgp && personIn >= 0) {
    const keepBack = bgp.mode === "blur";
    graph.push(maskOf(personIn, "m"), `${cur}${keepBack ? "split[pic][back]" : "null[pic]"}`, "[pic]format=yuva420p[src]", "[src][m]alphamerge[fg]");
    if (bgp.mode === "remove") vmap = "[fg]";
    else {
      const back = keepBack ? `[back]scale=iw/4:-2,gblur=sigma=${bgp.blur / 4},scale=${W}:${H}[bg]`
        : bgp.mode === "color" ? `color=c=${bgp.color.replace("#", "0x")}:s=${W}x${H}:r=${fps}[bg]`
        : `[${imageIn}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=${fps}[bg]`;
      graph.push(back, "[bg][fg]overlay=shortest=1:format=auto[v]");
      vmap = "[v]";
    }
  }
  // a changed picture is held on its last frame to the full length of the footage it stands for
  if (graph.length || picture.path !== original.path) { graph.push(holdToLength(vmap, range, fps)); vmap = "[full]"; }
  if (graph.length && !alpha) { graph.push(`${vmap}format=yuv420p[vout]`); vmap = "[vout]"; }
  if (graph.length) args.push("-filter_complex", graph.join(";"));
  args.push("-map", vmap);
  if (audioIn >= 0) {
    args.push("-map", `${audioIn}:a`);
    if (voice) args.push("-af", voiceFilter(voice));
  }
  const pictureChanged = graph.length > 0 || picture.path !== original.path;
  if (alpha) args.push("-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "28", "-deadline", "realtime", "-cpu-used", "5", "-row-mt", "1", ...(audioIn >= 0 ? ["-c:a", "libopus", "-b:a", "160k"] : []));
  else if (!pictureChanged) args.push("-c:v", "copy", ...(audioIn >= 0 ? ["-c:a", "aac", "-b:a", "192k"] : []));
  // a working copy that is edited and exported again: the system H.264 encoder at the 高 bitrate
  else args.push(...(await encodeArgs({ width: W, height: H, fps, quality: "high" })), ...(audioIn >= 0 ? ["-c:a", "aac", "-b:a", "192k"] : []));
  return encode(args, voice && !pictureChanged ? "正在处理声音" : "正在合成");
}

/**
 * The processed picture held on its last frame until the end of `range`, cut on a frame a little past it. A variable
 * frame rate source keeps its last frame on screen past its time stamp and a mask ends with that frame, so the copy
 * could come out a frame short of the footage it stands for, and a clip using the footage to its end would no longer
 * fit it (2026-11-08, a phone video cut out in a 剪映 import).
 */
export function holdToLength(input: string, range: { offset: number; duration: number }, fps: number): string {
  const frames = Math.ceil((range.duration / 1e6) * fps + 1);
  return `${input.startsWith("[") ? input : `[${input}]`}tpad=stop_mode=clone:stop_duration=1,trim=duration=${(frames / fps).toFixed(6)},setpts=PTS-STARTPTS[full]`;
}

/** Is anyone in a person mask (its first frame has white in it)? */
async function maskHasSomeone(mask: string): Promise<boolean> {
  const r = await run(FFMPEG, ["-v", "error", "-i", mask, "-frames:v", "1", "-vf", "signalstats,metadata=print:key=lavfi.signalstats.YMAX:file=-", "-f", "null", "-"]);
  const max = Number(/YMAX=([\d.]+)/.exec(r.stdout)?.[1] ?? 255);
  return max > 64;
}

/** One enhancement at a time per footage file: each one starts from the effects the previous one left. */
const locks = new Map<string, Promise<unknown>>();
function serialized<T>(key: string, work: () => Promise<T>): Promise<T> {
  const turn = (locks.get(key) ?? Promise.resolve()).catch(() => {}).then(work);
  const tail = turn.catch(() => {});
  locks.set(key, tail);
  void tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
  return turn;
}

/** Does a copy over `range` still cover every clip of this footage? */
const covers = (p: Project, original: Asset, range: { offset: number; duration: number }) =>
  original.kind === "image" || clipsOf(p, original).every((u) => u.clip.in + u.offset >= range.offset - 1_000 && u.clip.in + u.offset + sourceSpan(u.clip) <= range.offset + range.duration + 1_000);

/**
 * Add, change or remove one effect on a clip's footage (every clip of the same footage). Long processing runs
 * against a snapshot; the result is applied to the project as it is afterwards (clips trimmed, split or removed in
 * the meantime are respected, and the copy is rebuilt when they now need more of the footage).
 */
export async function enhance(services: Services, projectId: string, input: { clipId: string; effect: EffectId; params?: Record<string, unknown>; off?: boolean }, meta: Pick<ToolContext, "author" | "turnId">, report: (x: number, msg?: string) => void) {
  const first = await services.store.get(projectId);
  const firstClip = first.tracks.flatMap((t) => t.clips).find((c) => c.id === input.clipId);
  const firstAsset = firstClip?.assetId ? first.assets.find((a) => a.id === firstClip.assetId) : undefined;
  if (!firstClip?.assetId || !firstAsset) throw new Error("找不到这个片段，或它没有素材");
  const original = originalOf(first, firstAsset);
  // a photo can have its person cut out (the background made transparent); everything else is for videos
  const photoCut = original.kind === "image" && input.effect === "background" && (input.off || (input.params?.mode ?? "remove") === "remove");
  if (input.effect !== "voice" && original.kind !== "video" && !photoCut) throw new Error(original.kind === "image" && input.effect === "background" ? "照片只能抠出人像（背景变透明）" : `${LABEL[input.effect]}只能用在视频上`);
  if (input.effect === "voice" && !original.hasAudio) throw new Error("这个素材没有声音");
  const caps = await visionCapabilities();
  if (input.effect === "background" && !caps?.segment) throw new Error("这台电脑不支持人像识别（需要 macOS 14 或更新）");
  if (input.effect === "smooth" && !caps?.interpolate) throw new Error("这台电脑不支持补帧（需要 macOS 15.4 或更新）");
  if ((input.effect === "stabilize" || input.effect === "mosaic") && !caps) throw new Error(`这台电脑上没有画面分析组件（aicut-vision），请重新安装 ${PRODUCT.name}`);
  const params = PARAMS[input.effect].parse(input.params ?? {}) as Record<string, unknown>;
  if (input.effect === "background" && !input.off && params.mode === "image" && !(typeof params.image === "string" && existsSync(params.image))) throw new Error("背景图片要给一张这台电脑上存在的图片（绝对路径）");
  if (input.effect === "mosaic" && !input.off && params.target === "box" && !params.box) throw new Error("跟踪打码要给 box：要遮住的东西在画面里的位置 [x, y, w, h]（0–1，左上角为原点）和它所在的时间 at");
  if (!existsSync(original.path)) throw new Error(`找不到原素材文件：${original.name}`);

  return serialized(original.path, async () => {
    // read again inside the lock: an enhancement that just finished may have changed the effects
    const p = await services.store.get(projectId);
    const clip = p.tracks.flatMap((t) => t.clips).find((c) => c.id === input.clipId);
    const current = clip?.assetId ? p.assets.find((a) => a.id === clip.assetId) : undefined;
    if (!clip || !current) throw new Error("这个片段已经不在时间线上了");
    const chain = withEffect(current.derivedFrom?.effects ?? [], { id: input.effect, params }, input.off);
    const label = input.off ? `关闭${LABEL[input.effect]}` : LABEL[input.effect];
    for (let attempt = 0; ; attempt++) {
      const snapshot = await services.store.get(projectId);
      let target: Asset = original;
      let added = false;
      if (chain.length) {
        const range = planRange(snapshot, original, chain);
        const built = await build(original, chain, range, (x, msg) => report(x * 0.98, msg));
        const now = await services.store.get(projectId);
        // the timeline changed while processing and now needs more of the footage: process again
        if (!covers(now, original, range) && attempt < 2) continue;
        // the result the project uses lives in the project's own folder: the cache may be cleaned (server-base.md 10.5)
        const kept = await keepForProject(built.path, services.store.projectDir(projectId), "enhanced");
        const existing = now.assets.find((a) => a.path === kept || a.path === built.path);
        const info = existing ?? await probe(kept, original.role);
        target = existing ?? {
          ...info,
          id: `ast_fx_${nanoid(8)}`,
          name: `${original.name.replace(/\.\w+$/, "")}（${chain.map((e) => LABEL[e.id as EffectId] ?? e.id).join("、")}）`,
          role: original.role,
          hasAudio: original.hasAudio,
          duration: Math.min(info.duration, range.duration),
          words: shiftWords(original.words, range.offset, range.duration),
          derivedFrom: { assetId: original.id, offset: range.offset, effects: chain },
          tags: [...original.tags.filter((t) => t !== "asr-failed"), "enhanced"],
          // the ProRes copy for 剪映 is made later at altPath: beside the kept file, in the project too
          ...(built.alpha ? { altPath: kept.replace(/\.webm$/, ".mov") } : {}),
        };
        added = !existing;
      }
      // ops from the project as it is now (a user edit between reading and writing makes us read once more)
      const now = await services.store.get(projectId);
      const uses = clipsOf(now, original);
      const newOffset = target.derivedFrom?.offset ?? 0;
      const ops: OpInput[] = added ? [{ type: "addAssets", assets: [target] }] : [];
      for (const u of uses) ops.push({ type: "updateClip", clipId: u.clip.id, patch: { assetId: target.id, in: Math.max(0, u.clip.in + u.offset - newOffset) } });
      // earlier copies of this footage are no longer played (one undo step brings them back; files stay cached)
      for (const a of now.assets) if (a.derivedFrom?.assetId === original.id && a.id !== target.id) ops.push({ type: "removeAsset", assetId: a.id });
      try {
        await services.store.edit(projectId, ops, { author: meta.author, label, turnId: meta.turnId, baseVersion: now.version });
      } catch (e) {
        if (attempt < 2 && e instanceof Error && e.message.startsWith("项目已更新")) continue;
        throw e;
      }
      return { clips: uses.length, effects: chain.map((e) => e.id), assetId: target.id, range: target.derivedFrom ? { start: target.derivedFrom.offset / 1e6, end: (target.derivedFrom.offset + target.duration) / 1e6 } : null };
    }
  });
}

registerTool({
  name: "enhance",
  title: "画面声音增强",
  description: "Process a clip's footage on this Mac (no upload, no cost). Effects: voice = clean up the voice (denoise 0–1, clarity EQ/compression/de-ess, level to -16 LUFS); background = person cut-out with mode remove (transparent, put it over slides or another video), blur, color (#hex) or image (absolute path); smooth = interpolated frames for smooth slow motion (factor 2–4, with clip speed below 1); stabilize = remove camera shake (smooth 4–60 frames, maxZoom ≤1.3); deflicker = even out flickering light (size 3–21 frames); mosaic = hide faces (target faces) or one thing (target box: box [x,y,w,h] 0–1 top-left in the source frame at source time `at`, look at the frame first; follow false keeps the box still — logos, screen text, steady shots), style pixelate or blur. Applies to every clip of the same footage; off=true removes the effect; several effects combine. Runs in the background (long video: minutes; status running → wait_job). Use analyze_media first to see whether it is needed.",
  input: z.object({ projectId: z.string(), clipId: z.string(), effect: EffectId, params: z.record(z.string(), z.unknown()).optional(), off: z.boolean().default(false) }),
  mutates: true,
  handler: async (ctx, i) => {
    const job = startEffect(ctx.services, { projectId: i.projectId, clipId: i.clipId, effect: i.effect, params: i.params, off: i.off }, { author: ctx.author, turnId: ctx.turnId });
    const done = await ctx.services.jobs.settle(job.id, TOOL_WAIT_MS);
    if (done.status === "error") throw new Error(done.message ?? "处理失败");
    return done;
  },
});

export { analyzeMedia } from "./analyze.ts";
export { followObject } from "./follow.ts";
