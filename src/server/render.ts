import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { clipEnd, projectDuration, type Asset, type Clip, type Project, type Track } from "../core/model.ts";
import { DUCK_DOWN, DUCK_UP, duckLevel, ducks, speechSpans, trackVolume, type Span } from "../core/speech-spans.ts";
import { dropCaptionOverlay, holdCaptionOverlay, renderCaptionOverlay, type OverlayLayer } from "./caption-overlay.ts";
import { buildAss } from "./captions-ass.ts";
import { EXPORTS_DIR, FONTS_DIR } from "./config.ts";
import { encodeArgs, outputSize, type ExportVideo } from "./encode.ts";
import { FFMPEG, FFPROBE } from "./media.ts";
import { run } from "./process.ts";
import { clipGeometry, visiblePart } from "../core/visuals/layout.ts";
import { backdropBrightness } from "../core/visuals/backdrop.ts";
import { blurFillGrade } from "./visuals/blur-fill.ts";
import { maskPng, platePng, windowFilters } from "./visuals/masks.ts";
import { bakeProgressBar } from "./progressbar/bake.ts";
import { coverFilters } from "./covers.ts";
import { playable } from "../core/playable.ts";
import { trackAudioFades } from "../core/seams.ts";
import { TransitionGraph, type ClipExtent } from "./transitions/ffmpeg.ts";
import { ensureRoom } from "./base/disk.ts";
import { AppError } from "./base/app-error.ts";


const s = (us: number) => (us / 1e6).toFixed(3);

/**
 * The music ducking curve of one clip on [from, to) as an FFmpeg volume expression over timeline time t (the same
 * curve as the preview: core/speech-spans duckGain). Null when the music stays up there.
 */
export function duckExpr(spans: readonly Span[], from: number, to: number, duckTo: number): string | null {
  if (duckTo >= 1) return null;
  const near = spans.filter((x) => x.end + DUCK_UP > from && x.start < to);
  if (!near.length) return null;
  // each stretch of speech: down over DUCK_DOWN from its start, back up over DUCK_UP after its end; the deepest dip
  // wins (as in duckGain). Combined as a balanced tree: FFmpeg's parser gives up on a flat chain of ~95 terms.
  const dips = near.map((x) => `clip(min((t-${s(x.start)})/${s(DUCK_DOWN)},(${s(x.end + DUCK_UP)}-t)/${s(DUCK_UP)}),0,1)`);
  const deepest = (xs: string[]): string => (xs.length === 1 ? xs[0]! : `max(${deepest(xs.slice(0, xs.length >> 1))},${deepest(xs.slice(xs.length >> 1))})`);
  return `1-${(1 - duckTo).toFixed(4)}*${deepest(dips)}`;
}

function atempoChain(speed: number): string[] {
  const out: string[] = [];
  let r = speed;
  while (r > 2) { out.push("atempo=2"); r /= 2; }
  while (r < 0.5) { out.push("atempo=0.5"); r /= 0.5; }
  if (Math.abs(r - 1) > 1e-3) out.push(`atempo=${r.toFixed(4)}`);
  return out;
}

/** `detail` (optional) says what the export is doing right now, e.g. 「正在绘制字幕 1,200 / 9,800 帧」. */
export interface RenderOptions {
  quality: "preview" | "final";
  output?: string;
  onProgress?: (p: number, detail?: string) => void;
  signal?: AbortSignal;
  /** the user's export choices (resolution, frame rate, codec, quality, format); the project's when unset */
  video?: ExportVideo;
}

const clock = (us: number) => { const t = Math.floor(us / 1e6); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };

/** Compose the timeline with FFmpeg: visual layers, ducked music, loudness-normalized mix, burned captions. */
/**
 * About how much disk an export of this size needs: the file at a generous bitrate (0.12 bit per pixel per frame, more
 * than the encoder uses for talking-head footage), twice over for what is made on the way, and 100 MB besides.
 */
export const exportBytes = (width: number, height: number, fps: number, durationUs: number): number =>
  Math.round(((width * height * fps * (durationUs / 1e6) * 0.12) / 8) * 2 + 100 * 1024 * 1024);

export async function renderProject(source: Project, opts: RenderOptions): Promise<{ path: string; duration: number }> {
  if (projectDuration(source) <= 0) throw new AppError("errors.timelineEmpty");
  // the progress bar is made for this size and this timeline now, then composited like any overlay. Switched-off clips
  // are not there (core/playable.ts); the video keeps the timeline's length (what they covered shows, or black)
  const p = await bakeProgressBar(playable(source), opts.signal);
  const duration = projectDuration(source);
  // output size: the chosen resolution (short side) in the canvas shape; a preview is half of that. Every layer,
  // the caption overlay and the graphics scale by W / canvas width.
  const size = outputSize({ width: p.settings.width, height: p.settings.height }, opts.video?.resolution);
  const scale = opts.quality === "preview" ? 0.5 : 1;
  const W = Math.max(2, Math.round((size.width * scale) / 2) * 2);
  const H = Math.max(2, Math.round((size.height * scale) / 2) * 2);
  const fps = opts.video?.fps ?? p.settings.fps;
  const workDir = join(EXPORTS_DIR, p.id);
  // room for the file and what is made on the way (caption frames, graphics), said before the render starts
  await ensureRoom(workDir, exportBytes(W, H, fps, duration), "导出这条视频");
  await mkdir(workDir, { recursive: true });
  const ext = opts.video?.format === "mov" ? "mov" : "mp4";
  const named = opts.output ?? join(workDir, `${p.name.replace(/[/\\:*?"<>|]/g, "_")}-${opts.quality === "final" ? "成片" : "预览"}-v${p.version}.${ext}`);
  // a chosen format names the file; without one the caller's name stands
  const output = opts.video?.format ? named.replace(/\.(mp4|mov)$/i, `.${ext}`) : named;
  // captions: the HTML renderer (identical to the preview) when available, ASS subtitles otherwise
  let overlay: OverlayLayer[] | null = null;
  try {
    overlay = await renderCaptionOverlay(p, { signal: opts.signal, onProgress: (x, detail) => opts.onProgress?.(x * 0.3, detail) });
  } catch (e) {
    if (opts.signal?.aborted) throw e;
    process.stderr.write(`[render] caption renderer failed, falling back to ASS: ${e instanceof Error ? e.message : String(e)}\n`);
  }
  const release = holdCaptionOverlay(overlay);
  // written under a hidden name next to it and renamed once complete: a render cut off (the app stopped) leaves no
  // file that looks finished; what such a run left is removed by the next render into the same folder
  const part = partName(output);
  await dropStaleParts(dirname(output));
  try {
    await compose(p, opts, { overlay, duration, W, H, fps, workDir, output: part });
    await rename(part, output);
  } catch (e) {
    await rm(part, { force: true });
    throw e;
  } finally {
    release();
  }
  // the caption frames of a long video take hundreds of MB; keep them for a preview (a final export may follow)
  if (opts.quality === "final") await dropCaptionOverlay(overlay);
  return { path: output, duration };
}

/** ".<name>.part-<pid>-<random>.<ext>": the extension stays, so FFmpeg still knows the container */
function partName(output: string): string {
  const ext = extname(output);
  return join(dirname(output), `.${basename(output, ext)}.part-${process.pid}-${Math.random().toString(36).slice(2, 8)}${ext}`);
}

const PART = /^\..+\.part-(\d+)-[a-z0-9]+\.\w+$/;

/** Half-written renders of a process that is gone (the app stopped mid-render); this process's own are left alone. */
async function dropStaleParts(dir: string): Promise<void> {
  const names = await readdir(dir).catch(() => [] as string[]);
  for (const name of names) {
    const pid = Number(PART.exec(name)?.[1]);
    if (!pid || pid === process.pid || alive(pid)) continue;
    await rm(join(dir, name), { force: true }).catch((e: unknown) => console.error("没能删掉上次没导完的半截文件", name, e));
  }
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}

interface ComposeContext { overlay: OverlayLayer[] | null; duration: number; W: number; H: number; fps: number; workDir: string; output: string }

/** The FFmpeg pass: layers, captions (frames or ASS) and the audio mix into `output`. */
async function compose(p: Project, opts: RenderOptions, { overlay, duration, W, H, fps, workDir, output }: ComposeContext): Promise<void> {
  const progressFrom = overlay ? 0.3 : 0;
  const assFile = join(workDir, `captions-v${p.version}.ass`);
  if (!overlay) await writeFile(assFile, buildAss(p));

  const assets = new Map<string, Asset>(p.assets.map((a) => [a.id, a]));
  // the canvas where no picture covers it (a colour the project chose, or black)
  const canvasColour = p.settings.background ? `0x${p.settings.background.slice(1)}` : "black";
  const inputs: string[] = ["-f", "lavfi", "-t", s(duration), "-i", `color=c=${canvasColour}:s=${W}x${H}:r=${fps}`];
  const filters: string[] = [];
  let nextInput = 1;
  let base = "[0:v]";
  const speech: string[] = [];
  const music: string[] = [];
  const sfx: string[] = [];

  // bottom-most visual track first (tracks are stored top-first like the UI)
  const visualTracks = p.tracks.filter((t) => (t.kind === "video" || t.kind === "overlay") && !t.hidden).reverse();
  const audioTracks = p.tracks.filter((t) => ["video", "overlay", "voice", "music", "sfx"].includes(t.kind) && !t.muted);

  // a clip in a transition is read past its own ends (`ext`: server/transitions/ffmpeg.ts)
  const addInput = (a: Asset, c: Clip, ext?: ClipExtent): number => {
    const head = ext?.head ?? 0;
    const tail = ext?.tail ?? 0;
    const srcDur = ((c.duration + head + tail) * c.speed) / 1e6;
    if (a.kind === "image") inputs.push("-loop", "1", "-t", s(c.duration + (ext ? ext.lead + ext.trail : 0)), "-i", a.path);
    else inputs.push(...(a.path.endsWith(".webm") ? ["-c:v", "libvpx-vp9"] : []), "-ss", s(c.in - head * c.speed), "-t", srcDur.toFixed(3), "-i", a.path); // libvpx keeps the alpha channel
    return nextInput++;
  };
  const transitions = new TransitionGraph(p, { W, H, fps });

  const inputFor = new Map<string, number>();
  const canvas = { width: p.settings.width, height: p.settings.height };
  const k = W / p.settings.width;
  const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
  const loopImage = (file: string, seconds: number) => {
    inputs.push("-loop", "1", "-framerate", String(fps), "-t", seconds.toFixed(3), "-i", file);
    return nextInput++;
  };
  let covers = 0;
  for (const t of visualTracks) {
    for (const c of t.clips) {
      // a cover over what is burned into the picture so far (core/cover.ts)
      if (c.cover) {
        const cv = coverFilters(c.cover, covers++, base, { canvas, k, from: c.start, to: clipEnd(c) });
        filters.push(...cv.filters);
        base = cv.out;
        continue;
      }
      const a = c.assetId ? assets.get(c.assetId) : undefined;
      if (!a || a.kind === "audio") continue;
      const g = clipGeometry(canvas, t.kind, c, a);
      const vis = visiblePart(g, canvas);
      if (!vis) continue;
      const ext = transitions.extent(c, a);
      const reaches = ext.lead > 0 || ext.trail > 0;
      const idx = addInput(a, c, reaches ? ext : undefined);
      // the sound of a clip read past its ends comes from its own input: it plays only its own part
      if (!reaches) inputFor.set(c.id, idx);
      const span = `enable='between(t,${s(c.start)},${s(clipEnd(c) - 1)})'`;
      // inside its transition windows the clip is drawn by the transition instead
      const [own0, own1] = transitions.ownSpan(c);
      const ownSpan = `enable='between(t,${s(own0)},${s(own1 - 1)})'`;
      // rounded to a frame: setpts truncates, so 8.033 s at 1/30 would otherwise start a frame early
      const shift = `setpts=PTS+round(${s(c.start - ext.lead)}/TB)`;
      const head = `[${idx}:v]setpts=(PTS-STARTPTS)/${c.speed},fps=${fps}${transitions.holds(ext)}`;
      let src = head;
      if (g.backdrop === "blur") {
        // a blurred, frame-filling copy of the same picture fills the bars (scaled down for a cheap blur), darkened by
        // the clip's 背景压暗 (core/visuals/backdrop.ts)
        filters.push(`${head},split=2[fg${idx}][bs${idx}]`);
        filters.push(`[bs${idx}]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},scale=${even(W / 12)}:${even(H / 12)},gblur=sigma=5,${blurFillGrade(backdropBrightness(c))},scale=${W}:${H},${shift}[bg${idx}]`);
        filters.push(`${base}[bg${idx}]overlay=0:0:eof_action=pass:${span}[bb${idx}]`);
        base = `[bb${idx}]`;
        src = `[fg${idx}]null`;
      }
      const bw = even(vis.box.w * k);
      const bh = even(vis.box.h * k);
      const tr = { rotation: g.rotation, opacity: g.opacity };
      const alpha = t.kind !== "video" || a.role === "graphic" || a.kind === "image" || a.path.endsWith(".webm") || tr.opacity < 1 || Boolean(tr.rotation) || Boolean(g.mask);
      const rad = ((tr.rotation * Math.PI) / 180).toFixed(5);
      const parts = [src, ...windowFilters(vis.crop, g.source, bw, bh), alpha ? "format=rgba" : ""].filter(Boolean);
      const label = `v${idx}`;
      let pad = 0;
      if (g.mask && (g.mask.radius > 0.5 || g.mask.border >= 1 || g.mask.shadow > 0.01)) {
        filters.push(`${parts.join(",")}[c${idx}]`);
        let shaped = `[c${idx}]`;
        if (g.mask.radius > 0.5) {
          const m = loopImage(await maskPng(bw, bh, g.mask.radius * k), (c.duration + ext.lead + ext.trail) / 1e6 + 0.5);
          filters.push(`[${m}:v]format=gray[m${idx}]`, `[c${idx}][m${idx}]alphamerge[am${idx}]`);
          shaped = `[am${idx}]`;
        }
        const plate = await platePng(bw, bh, { ...g.mask, radius: g.mask.radius * k, border: g.mask.border * k });
        if (plate) {
          const pl = loopImage(plate.path, (c.duration + ext.lead + ext.trail) / 1e6 + 0.5);
          filters.push(`[${pl}:v]format=rgba[pl${idx}]`, `[pl${idx}]${shaped}overlay=${plate.pad}:${plate.pad}:format=auto:shortest=1[pm${idx}]`);
          shaped = `[pm${idx}]`;
          pad = plate.pad;
        }
        filters.push(`${shaped}${[tr.opacity < 1 ? `colorchannelmixer=aa=${tr.opacity}` : "", tr.rotation ? `rotate=${rad}:c=none:ow=rotw(${rad}):oh=roth(${rad})` : "", shift].filter(Boolean).join(",")}[${label}]`);
      } else {
        parts.push(tr.opacity < 1 ? `colorchannelmixer=aa=${tr.opacity}` : "", tr.rotation ? `rotate=${rad}:c=none:ow=rotw(${rad}):oh=roth(${rad})` : "", shift);
        filters.push(`${parts.filter(Boolean).join(",")}[${label}]`);
      }
      // rotated pictures grow, so place them by their centre; others by the (even) top-left corner
      const cx = Math.round((vis.box.x + vis.box.w / 2) * k);
      const cy = Math.round((vis.box.y + vis.box.h / 2) * k);
      const x = tr.rotation ? `${cx}-w/2` : String(Math.round(vis.box.x * k) - pad);
      const y = tr.rotation ? `${cy}-h/2` : String(Math.round(vis.box.y * k) - pad);
      const out = `b${idx}`;
      const layer = transitions.split(c.id, label, x, y, filters);
      filters.push(`${base}[${layer}]overlay=x=${x}:y=${y}:eof_action=pass:${ownSpan}[${out}]`);
      base = transitions.mix(c.id, `[${out}]`, filters);
    }
  }

  const spans = speechSpans(p);
  for (const t of audioTracks) {
    // the user's fades, and short ones at hard seams in speech (the same as the preview and the 剪映 draft)
    const fades = trackAudioFades(p, t);
    for (const c of t.clips) {
      const a = c.assetId ? assets.get(c.assetId) : undefined;
      const fade = fades.get(c.id) ?? { fadeIn: c.fadeIn, fadeOut: c.fadeOut };
      const level = c.volume * trackVolume(t);
      if (!a || a.kind === "image" || (a.kind === "video" && !a.hasAudio) || level === 0) continue;
      const idx = inputFor.get(c.id) ?? addInput(a, c);
      const duck = ducks(t, c) ? duckExpr(spans, c.start, clipEnd(c), duckLevel(p.settings)) : null;
      const chain = [`[${idx}:a]asetpts=PTS-STARTPTS`, ...atempoChain(c.speed), `volume=${+level.toFixed(4)}`, "aformat=sample_rates=48000:channel_layouts=stereo",
        `atrim=0:${s(c.duration)}`,
        fade.fadeIn ? `afade=t=in:st=0:d=${s(fade.fadeIn)}` : "", fade.fadeOut ? `afade=t=out:st=${s(Math.max(0, c.duration - fade.fadeOut))}:d=${s(fade.fadeOut)}` : "",
        `adelay=${Math.round(c.start / 1000)}:all=1`,
        // after adelay, t is timeline time
        duck ? `volume='${duck}':eval=frame` : ""].filter(Boolean);
      const label = `a${idx}_${t.kind}`;
      filters.push(`${chain.join(",")}[${label}]`);
      (t.kind === "music" ? music : t.kind === "sfx" ? sfx : speech).push(`[${label}]`);
    }
  }

  const mix = (labels: string[], name: string) => {
    if (labels.length === 1) { filters.push(`${labels[0]}anull[${name}]`); return `[${name}]`; }
    filters.push(`${labels.join("")}amix=inputs=${labels.length}:normalize=0:dropout_transition=0[${name}]`);
    return `[${name}]`;
  };
  // music ducking is already in each music clip's chain (duckExpr)
  const buses: string[] = [];
  if (speech.length) buses.push(mix(speech, "speech"));
  if (music.length) buses.push(mix(music, "music"));
  if (sfx.length) buses.push(mix(sfx, "sfx"));

  if (overlay) {
    // blend captions onto the final yuv420p picture (like burned-in subtitles): 3–4× faster than in RGBA
    const k = W / p.settings.width;
    filters.push(`${base}format=yuv420p[yuv]`);
    base = "[yuv]";
    overlay.forEach((l, i) => {
      inputs.push("-f", "concat", "-safe", "0", "-i", l.list);
      const idx = nextInput++;
      const size = k === 1 ? "" : `scale=${Math.round(l.width * k)}:${Math.max(2, Math.round(l.height * k))},`;
      filters.push(`[${idx}:v]${size}format=rgba[ov${i}]`);
      filters.push(`${base}[ov${i}]overlay=${Math.round(l.x * k)}:${Math.round(l.y * k)}:eof_action=pass:format=yuv420[ovb${i}]`);
      base = `[ovb${i}]`;
    });
    filters.push(`${base}null[vout]`);
  } else {
    // forward slashes (a Windows path's backslashes are escapes to the filter parser), colons escaped
    const fontDir = FONTS_DIR.replace(/\\/g, "/").replace(/:/g, "\\:");
    const assPath = assFile.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
    filters.push(`${base}subtitles='${assPath}':fontsdir='${fontDir}',format=yuv420p[vout]`);
  }
  let audioMap: string[] = [];
  if (buses.length) {
    filters.push(`${buses.join("")}amix=inputs=${buses.length}:normalize=0:dropout_transition=0,atrim=0:${s(duration)},loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[aout]`);
    audioMap = ["-map", "[aout]", "-c:a", "aac", "-b:a", "192k"];
  }

  const video = await encodeArgs({ codec: opts.video?.codec, quality: opts.video?.quality, width: W, height: H, fps, draft: opts.quality === "preview" });
  const mp4 = !/\.mov$/i.test(output);
  const args = ["-y", "-v", "error", "-progress", "pipe:1", "-nostats", ...inputs, "-filter_complex", filters.join(";"), "-map", "[vout]", ...audioMap,
    ...video, "-r", String(fps), "-t", s(duration), ...(mp4 ? ["-movflags", "+faststart"] : []), "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", output];
  await run(FFMPEG, args, {
    signal: opts.signal,
    nice: true,
    // progress lines, read as they come: nothing of them is kept
    keepStdout: false,
    onStdout: (chunk) => {
      const m = /out_time_us=(\d+)/.exec(chunk);
      if (m) opts.onProgress?.(progressFrom + (1 - progressFrom) * Math.min(0.99, Number(m[1]) / duration), `正在合成画面 ${clock(Math.min(Number(m[1]), duration))} / ${clock(duration)}`);
    },
  });
}

export interface QaReport { ok: boolean; checks: Array<{ name: string; ok: boolean; detail: string }> }

/** Basic delivery checks: duration, size, fps, loudness, black frames. */
export async function qaCheck(path: string, p: Project): Promise<QaReport> {
  const checks: QaReport["checks"] = [];
  const probeOut = JSON.parse((await run(FFPROBE, ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", path])).stdout) as { format: { duration: string }; streams: Array<{ codec_type: string; width?: number; height?: number; avg_frame_rate?: string }> };
  const dur = Number(probeOut.format.duration) * 1e6;
  const expected = projectDuration(p);
  checks.push({ name: "时长", ok: Math.abs(dur - expected) < 200_000, detail: `${(dur / 1e6).toFixed(2)}s（时间线 ${(expected / 1e6).toFixed(2)}s）` });
  const v = probeOut.streams.find((x) => x.codec_type === "video");
  checks.push({ name: "画面", ok: Boolean(v), detail: v ? `${v.width}×${v.height} @ ${v.avg_frame_rate}` : "没有视频流" });
  const hasAudio = probeOut.streams.some((x) => x.codec_type === "audio");
  if (hasAudio) {
    const r = await run(FFMPEG, ["-v", "info", "-i", path, "-af", "ebur128=peak=true", "-f", "null", "-"], { check: false });
    const i = /I:\s+(-?[\d.]+) LUFS/.exec(r.stderr.split("Summary:").pop() ?? "");
    const tp = /Peak:\s+(-?[\d.]+) dBFS/.exec(r.stderr.split("Summary:").pop() ?? "");
    const lufs = i ? Number(i[1]) : NaN;
    checks.push({ name: "响度", ok: lufs > -19 && lufs < -13, detail: `${lufs.toFixed(1)} LUFS，真峰值 ${tp?.[1] ?? "?"} dBFS` });
  } else checks.push({ name: "声音", ok: false, detail: "成片没有音轨" });
  const black = await run(FFMPEG, ["-v", "info", "-i", path, "-vf", "blackdetect=d=1:pix_th=0.05", "-an", "-f", "null", "-"], { check: false });
  const blacks = [...black.stderr.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)].map((m) => `${m[1]}–${m[2]}s`);
  checks.push({ name: "黑屏", ok: blacks.length === 0, detail: blacks.length ? `检测到黑屏：${blacks.slice(0, 3).join("，")}` : "无连续 1 秒以上黑屏" });
  return { ok: checks.every((c) => c.ok), checks };
}
