import { PRODUCT } from "../core/product.ts";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { nanoid } from "nanoid";
import { z } from "zod";
import { clipEnd, projectDuration, type Asset, type Project } from "../core/model.ts";
import { BUNDLED, DATA_ROOT, REPO_ROOT, DEV_ELECTRON } from "./config.ts";
import { FFMPEG } from "./media.ts";
import { run } from "./process.ts";
import { clipGeometry, visiblePart } from "../core/visuals/layout.ts";
import { maskPng, windowFilters } from "./visuals/masks.ts";
import { threeDir } from "./visuals/three.ts";
import { usesThree, usesWebGL, withThree } from "../core/visuals/three.ts";
import { withMotionRuntime } from "../core/motion/page.ts";
import { bakeProgressBar } from "./progressbar/bake.ts";
import { TOOL_WAIT_MS, type Services } from "./services.ts";
import { registerTool } from "./tools.ts";
import { keptKind } from "./base/tasks/kept.ts";
import type { Author } from "./store.ts";

/**
 * AI motion graphics: the agent writes HTML/CSS (optionally JS via window.render(t)); an offscreen Electron
 * window renders it frame by frame to transparent PNGs, encoded as VP9-alpha WebM (preview/render). The graphic
 * becomes a full-frame overlay clip. The ProRes 4444 MOV for 剪映 is made only when a draft needs it (ensureAltFiles):
 * it takes over 100 times the WebM's space, and made with every graphic these copies once filled 73 GB.
 */

const GRAPHICS_DIR = join(DATA_ROOT, "graphics");

export function rendererCommand(): { cmd: string; args: (job: string) => string[]; env: NodeJS.ProcessEnv } {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; // the renderer needs a real Electron app, not Node mode
  if (BUNDLED) {
    // the packaged app always boots main.cjs, which hands off to the renderer for this flag
    return { cmd: process.execPath, args: (job) => ["--render-graphic", job], env };
  }
  return { cmd: DEV_ELECTRON, args: (job) => [join(REPO_ROOT, "src/desktop/render-graphic.cjs"), job], env };
}

export async function renderGraphic(html: string, width: number, height: number, fps: number, duration: number, name: string): Promise<Asset> {
  const id = `gfx_${nanoid(8)}`;
  const { webm, mov } = await renderFrames(join(GRAPHICS_DIR, id), html, width, height, fps, duration);
  return { id: `ast_${id}`, kind: "video", name, path: webm, altPath: mov, html, duration: Math.round(duration * 1e6), width, height, fps, hasAudio: false, role: "graphic", tags: ["AI 动态图形"] };
}

const inflight = new Map<string, Promise<{ webm: string; mov: string }>>();

/**
 * Render (or reuse) a graphic by content: the same HTML at the same size, rate and length is rendered once.
 * Used for parameterised graphics, which are rebuilt for every output size.
 */
export function renderGraphicCached(html: string, width: number, height: number, fps: number, duration: number, salt = ""): Promise<{ webm: string; mov: string }> {
  // `salt`: what else makes two graphics different (a template spec that looks the same in this size only)
  const key = createHash("sha1").update(`${width}x${height}@${fps}|${duration.toFixed(3)}|${salt}|${html}`).digest("hex").slice(0, 16);
  const dir = join(GRAPHICS_DIR, `h_${key}`);
  // the ProRes copy is only needed by 剪映 drafts: made on demand there (ensureAltFiles)
  const done = { webm: join(dir, "graphic.webm"), mov: join(dir, "graphic.mov") };
  if (existsSync(done.webm)) return Promise.resolve(done);
  let job = inflight.get(key);
  if (!job) {
    job = (async () => {
      const tmp = `${dir}.${nanoid(5)}.tmp`;
      try {
        await renderFrames(tmp, html, width, height, fps, duration);
        await rm(dir, { recursive: true, force: true });
        await rename(tmp, dir);
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
      return done;
    })().finally(() => inflight.delete(key));
    inflight.set(key, job);
  }
  return job;
}

/**
 * Transparent ProRes for 剪映. 剪映 composites ProRes alpha as premultiplied, so the colour is multiplied by
 * alpha before encoding (straight colour made soft glows look solid with hard rings there). A `.pm` file next
 * to the movie marks one made this way; older straight copies are made again from the WebM.
 */
export const PREMULTIPLY = "format=rgba,premultiply=inplace=1";
export const PRORES_4444 = ["-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le", "-vendor", "apl0"];
const PRORES_ALPHA = ["-vf", PREMULTIPLY, ...PRORES_4444];
export const premultipliedMark = (mov: string) => `${mov}.pm`;

async function renderFrames(dir: string, html: string, width: number, height: number, fps: number, duration: number): Promise<{ webm: string; mov: string }> {
  const frames = join(dir, "frames");
  await mkdir(frames, { recursive: true });
  const jobFile = join(dir, "job.json");
  // three.js pages load the library from the renderer's private scheme; WebGL needs the GPU
  const three = usesThree(html) ? threeDir() : null;
  if (usesThree(html) && !three) throw new Error(`这台电脑上的 ${PRODUCT.name} 没有带 three.js，无法渲染 3D 图形`);
  // the reproducible runtime first: Math.random, Date, requestAnimationFrame and timers follow the frame time
  const page = withMotionRuntime(three ? withThree(html, "aicut://graphic/vendor/three") : html);
  await writeFile(jobFile, JSON.stringify({ html: page, width, height, fps, duration, outDir: frames, ...(three ? { three } : {}), ...(usesWebGL(html) ? { gpu: true } : {}) }));
  const r = rendererCommand();
  await run(r.cmd, r.args(jobFile), { env: r.env, signal: AbortSignal.timeout(10 * 60_000), nice: true });
  if (!(await readdir(frames)).some((f) => f.endsWith(".png"))) throw new Error("动态图形没有渲染出画面，请检查 HTML");
  const webm = join(dir, "graphic.webm");
  const mov = join(dir, "graphic.mov");
  // flat graphics compress well even at the fastest VP9 setting
  await run(FFMPEG, ["-y", "-v", "error", "-framerate", String(fps), "-i", join(frames, "f%05d.png"), "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "30", "-auto-alt-ref", "0", "-row-mt", "1", "-deadline", "realtime", "-cpu-used", "8", webm], { nice: true });
  await rm(frames, { recursive: true, force: true });
  await writeFile(join(dir, "graphic.html"), html);
  return { webm, mov };
}

/**
 * Transparent ProRes copies (altPath) that 剪映 needs but that are made on demand: transcoded from the VP9
 * WebM (alpha kept, premultiplied) for every used graphic whose copy is missing or still straight.
 */
export async function ensureAltFiles(p: Project, onProgress?: (done: number, total: number) => void): Promise<void> {
  const used = new Set(p.tracks.flatMap((t) => t.clips.map((c) => c.assetId)));
  // made already (and premultiplied) are skipped
  const todo = p.assets.filter((a) => used.has(a.id) && a.altPath && a.path.endsWith(".webm") && existsSync(a.path) && !(existsSync(a.altPath) && existsSync(premultipliedMark(a.altPath))));
  for (const [i, a] of todo.entries()) {
    onProgress?.(i, todo.length);
    if (!a.altPath) continue;
    const tmp = `${a.altPath}.${nanoid(5)}.mov`;
    try {
      await run(FFMPEG, ["-y", "-v", "error", "-c:v", "libvpx-vp9", "-i", a.path, ...PRORES_ALPHA, tmp], { nice: true });
      await rename(tmp, a.altPath);
      await writeFile(premultipliedMark(a.altPath), "");
    } finally {
      await rm(tmp, { force: true });
    }
  }
}

/** One source frame of a clip at timeline time `us`, scaled to the canvas; graphics keep their alpha. */
function frameArgs(a: Asset, c: { in: number; start: number; speed: number }, us: number): string[] {
  if (a.kind === "image") return ["-i", a.path];
  const src = (c.in + (us - c.start) * c.speed) / 1e6;
  return [...(a.path.endsWith(".webm") ? ["-c:v", "libvpx-vp9"] : []), "-ss", src.toFixed(3), "-i", a.path];
}

/**
 * ffmpeg inputs and filters that composite the timeline at `us` on a W×H picture: the main picture with overlays
 * and motion graphics on top, laid out exactly like the export (shapes, crops, blur fill). Null when nothing is
 * on screen. `withGraphics: false` leaves out generated graphics (to see what a new chart would sit on).
 */
async function compositeAt(p: Project, us: number, W: number, H: number, withGraphics = true): Promise<{ args: string[]; graph: string; out: string; note: string } | null> {
  const canvas = { width: p.settings.width, height: p.settings.height };
  const k = W / p.settings.width;
  const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
  // bottom-most first: main video, then overlays (tracks are stored top-first)
  const layers = [...p.tracks].reverse().filter((tr) => (tr.kind === "video" || tr.kind === "overlay") && !tr.hidden)
    .flatMap((tr) => tr.clips.filter((c) => us >= c.start && us < clipEnd(c)).map((c) => ({ c, tr, a: p.assets.find((x) => x.id === c.assetId) })))
    .filter((l): l is typeof l & { a: Asset } => Boolean(l.a) && l.a!.kind !== "audio" && (withGraphics || l.a!.role !== "graphic"));
  if (!layers.length) return null;
  const args = ["-f", "lavfi", "-i", `color=c=black:s=${W}x${H}:r=30`];
  const filters: string[] = [];
  let base = "[0:v]";
  let n = 1;
  for (const [i, l] of layers.entries()) {
    const g = clipGeometry(canvas, l.tr.kind, l.c, l.a);
    const vis = visiblePart(g, canvas);
    if (!vis) continue;
    args.push(...frameArgs(l.a, l.c, us));
    const idx = n++;
    const bw = even(vis.box.w * k);
    const bh = even(vis.box.h * k);
    // every layer restarts at t=0 so the overlay framesync lines them up
    let src = `[${idx}:v]setpts=PTS-STARTPTS`;
    if (g.backdrop === "blur") {
      filters.push(`${src},split=2[f${i}][s${i}]`, `[s${i}]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},gblur=sigma=12[bg${i}]`, `${base}[bg${i}]overlay=0:0:eof_action=repeat[bb${i}]`);
      base = `[bb${i}]`;
      src = `[f${i}]null`;
    }
    filters.push(`${src},${windowFilters(vis.crop, g.source, bw, bh).join(",")},format=rgba${g.opacity < 1 ? `,colorchannelmixer=aa=${g.opacity}` : ""}[l${i}]`);
    let layer = `[l${i}]`;
    if (g.mask && g.mask.radius > 0.5) {
      args.push("-i", await maskPng(bw, bh, g.mask.radius * k));
      const m = n++;
      filters.push(`[${m}:v]format=gray[m${i}]`, `[l${i}][m${i}]alphamerge[am${i}]`);
      layer = `[am${i}]`;
    }
    filters.push(`${base}${layer}overlay=x=${Math.round(vis.box.x * k)}:y=${Math.round(vis.box.y * k)}:eof_action=repeat[b${i}]`);
    base = `[b${i}]`;
  }
  return { args, graph: filters.length ? filters.join(";") : "[0:v]null[o]", out: filters.length ? base : "[o]", note: layers.map((l) => `${l.tr.name}:${l.c.label ?? l.a.name}`).join(" + ") };
}

/**
 * Frames of the edited timeline for the agent to look at: the main picture with overlays and motion graphics
 * composited on top, laid out exactly like the export (shapes, crops, blur fill); captions are not drawn,
 * the agent can read them with get_captions. Works for derived size versions too.
 */
export async function timelineFrames(source: Project, times: number[]): Promise<Array<{ time: number; data: string; note: string }>> {
  const p = await bakeProgressBar(source);
  const out: Array<{ time: number; data: string; note: string }> = [];
  const dir = join(DATA_ROOT, "cache", "looks");
  await mkdir(dir, { recursive: true });
  const W = p.settings.width >= p.settings.height ? 640 : 400;
  const H = Math.round((W * p.settings.height) / p.settings.width / 2) * 2;
  for (const t of times) {
    const c = await compositeAt(p, Math.round(t * 1e6), W, H);
    if (!c) { out.push({ time: t, data: "", note: "这一时刻没有画面" }); continue; }
    const file = join(dir, `${nanoid(6)}.jpg`);
    // a couple of frames so slower decoders (VP9 alpha) have produced their first picture; keep the last
    await run(FFMPEG, ["-y", "-v", "error", ...c.args, "-filter_complex", c.graph, "-map", c.out, "-frames:v", "3", "-update", "1", "-q:v", "5", file]);
    out.push({ time: t, data: (await readFile(file)).toString("base64"), note: c.note });
    await rm(file, { force: true });
  }
  return out;
}

/**
 * The picture at `us` without generated graphics, as RGB pixels `width` wide (what a new chart would sit on).
 * Null when nothing is on screen.
 */
export async function timelinePixels(p: Project, us: number, width: number): Promise<{ data: Buffer; width: number; height: number } | null> {
  const W = Math.max(2, Math.round(width / 2) * 2);
  const H = Math.max(2, Math.round((W * p.settings.height) / p.settings.width / 2) * 2);
  const c = await compositeAt(p, us, W, H, false);
  if (!c) return null;
  const dir = join(DATA_ROOT, "cache", "looks");
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${nanoid(6)}.rgb`);
  try {
    // a couple of frames so slower decoders have produced their first picture; keep the last
    await run(FFMPEG, ["-y", "-v", "error", ...c.args, "-filter_complex", `${c.graph};${c.out}format=rgb24[px]`, "-map", "[px]", "-frames:v", "3", "-f", "rawvideo", file]);
    const data = await readFile(file);
    const size = W * H * 3;
    return data.length >= size && data.length % size === 0 ? { data: data.subarray(data.length - size), width: W, height: H } : null;
  } finally {
    await rm(file, { force: true });
  }
}

const ProjectId = z.string();

registerTool({
  name: "look_at_video",
  title: "查看画面",
  description: "Look at the edited video: returns JPEG frames at the given timeline times (seconds), or `count` evenly spaced frames. Use it to judge what is on screen before placing titles, overlays or B-roll, or to check framing.",
  input: z.object({ projectId: ProjectId, times: z.array(z.number().nonnegative()).max(8).optional(), count: z.number().int().min(1).max(8).default(4) }),
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    const total = projectDuration(p) / 1e6;
    const times = i.times?.length ? i.times : Array.from({ length: i.count }, (_, k) => Math.round(((k + 0.5) * total) / i.count * 10) / 10);
    const frames = await timelineFrames(p, times);
    return { frames: frames.map((f) => ({ time: f.time, what: f.note })), __images: frames.filter((f) => f.data).map((f) => ({ mimeType: "image/jpeg", data: f.data })) };
  },
});

const GraphicAsk = z.object({ projectId: ProjectId, html: z.string().min(20).max(60_000), start: z.number().nonnegative(), duration: z.number().min(0.5).max(15), label: z.string().default("动态图形") });
/** what create_motion_graphic asked, and who asked: kept with the task, so 重试 after a restart renders the same page */
type GraphicInput = z.infer<typeof GraphicAsk> & { author: Author; turnId?: string };

/**
 * Kept on disk (base/tasks/kept.ts): cut off by a restart it says 「上次没做完」, and 重试 renders the same HTML again.
 * The AI's call that waited for it has ended by then; the graphic lands on the overlay track as before.
 */
const GRAPHIC = keptKind<GraphicInput>({
  key: "graphics.motion",
  kind: "graphic",
  run: async (raw, ctx) => {
    const services = raw as Services;
    const i = ctx.input;
    const p = await services.store.get(i.projectId);
    ctx.report(0.1, "正在逐帧渲染");
    const asset = await renderGraphic(i.html, p.settings.width, p.settings.height, Math.min(30, p.settings.fps), i.duration, `${i.label}.webm`);
    const r = await services.store.edit(i.projectId, [
      { type: "addAssets", assets: [asset] },
      { type: "addClip", trackKind: "overlay", clip: { assetId: asset.id, start: Math.round(i.start * 1e6), duration: asset.duration, label: i.label } },
    ], { author: i.author, label: `动态图形：${i.label}`, turnId: i.turnId });
    return { version: r.project.version, assetId: asset.id };
  },
});

registerTool({
  name: "create_motion_graphic",
  title: "生成动态图形",
  description: `Create an animated overlay (title card, lower third, data callout, chapter card, sticker…) by writing HTML+CSS. It is rendered frame by frame to a transparent video and placed full-frame on the overlay track.
Rules: the page is the full canvas (project width×height px) with a transparent background; position elements absolutely. Animate with CSS @keyframes / transitions (they are paused and seeked per frame, so timing is exact) or define window.render = (t) => {...} for JS animation (t in seconds). Include enter and exit animations within the duration. Self-contained only: no network, no external images or fonts (system fonts like "PingFang SC" are available). Keep it bold, legible and on-brand with the project; avoid covering faces (use look_at_video first). Duration ≤ 15 s.
3D / WebGL: three.js r186 is built in (no import map or CDN needed): <script type="module"> import * as THREE from "three"; addons from "three/addons/…" (postprocessing/EffectComposer.js, RenderPass.js, UnrealBloomPass.js, OutputPass.js, geometries/RoundedBoxGeometry.js, …). Make the renderer transparent: new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }), setPixelRatio(1), setSize(innerWidth, innerHeight), setClearColor(0x000000, 0), canvas absolutely positioned. Draw only inside window.render = (t) => { …; renderer.render(scene, camera) } (or composer.render()): never requestAnimationFrame or clocks, every frame is seeked. Random values from a seeded generator (same frames every render). No textures, models or fonts from files: build geometry in code, put text on a THREE.CanvasTexture or in HTML on top. Async setup: assign window.aicutReady = a promise.`,
  input: GraphicAsk,
  mutates: true,
  handler: async (ctx, i) => {
    const job = GRAPHIC.start(ctx.services, { topic: i.projectId, label: `生成动态图形：${i.label}`, input: { ...i, author: ctx.author, ...(ctx.turnId ? { turnId: ctx.turnId } : {}) } });
    // a busy machine can take long: still running after the wait is not a failure (the graphic lands when done)
    const done = await ctx.services.jobs.settle(job.id, TOOL_WAIT_MS);
    if (done.status === "running") return done;
    if (done.status === "error") throw new Error(done.message ?? "动态图形渲染失败");
    return { ok: true, ...(done.result as object) };
  },
});

export const graphicsReady = () => existsSync(GRAPHICS_DIR);
export type { Services };
