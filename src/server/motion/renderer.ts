import { PRODUCT } from "../../core/product.ts";
import { existsSync } from "node:fs";
import { cpus } from "node:os";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { nanoid } from "nanoid";
import { legibility } from "../../core/motion/legibility.ts";
import { MOTION_LIBS, type MotionLibId } from "../../core/motion/libs.ts";
import { buildMotionPage, type MotionPage } from "../../core/motion/page.ts";
import { BUNDLED, REPO_ROOT, DEV_ELECTRON } from "../config.ts";
import { encodeArgs } from "../encode.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";
import { threeDir } from "../visuals/three.ts";

/**
 * 跑离屏渲染器（render-motion.cjs）：只渲几帧（小样、检查）、在新页面里把同一帧渲两次比较、整镜分段并行渲染再编码。
 */

export interface Thumb { file: string; width: number; height: number }
export interface FrameOut { index: number; file: string; hash: string; thumb?: Thumb }
export interface ProbeOut extends FrameOut { hashes: string[]; same: boolean; diffPixels: number; maxDiff: number; thumb: Thumb }
/**
 * 渲染器这一趟等过几次重绘（render-motion.cjs：新开窗口的第一次截图大片纯黑，等它画出来再截）。
 * waited：等到画出来了；kept：等满还是黑；redone：等满的帧用跑热的窗口重截，不一样、换掉了；
 * left：重截时也等满、还是大片黑、又和第一次不一样（两次都不像画完了）的帧号；retried：因为 left 重渲了几段。都没等过就没有这一项
 */
export interface Unpainted { waited: number; kept: number; redone?: number; left?: number[]; retried?: number }
/** 几趟加起来（left 连起来）；都没等过就是 undefined */
export function sumUnpainted(xs: ReadonlyArray<Unpainted | undefined>): Unpainted | undefined {
  const sum = (k: "waited" | "kept" | "redone" | "retried") => xs.reduce((a, x) => a + (x?.[k] ?? 0), 0);
  const left = xs.flatMap((x) => x?.left ?? []);
  const t: Unpainted = { waited: sum("waited"), kept: sum("kept"), redone: sum("redone"), ...(left.length ? { left } : {}), ...(sum("retried") ? { retried: sum("retried") } : {}) };
  return t.waited || t.kept || t.redone || left.length || t.retried ? t : undefined;
}
interface JobResult { frames: FrameOut[]; probes: ProbeOut[]; errors: string[]; fatal?: string; unpainted?: Unpainted }
const unpaintedOf = (r: JobResult) => (r.unpainted ? { unpainted: r.unpainted } : {});

export interface PageFiles {
  page: MotionPage;
  /** 页面能读的图片等（名字 → 本机路径），页面里写 aicut://motion/assets/<名字> */
  assets?: Record<string, string>;
  width: number;
  height: number;
  fps: number;
}

/** 各库的本机文件：开发时在 node_modules，安装版在 Resources/vendor/motion */
export function vendorFiles(): Partial<Record<MotionLibId, string>> {
  const out: Partial<Record<MotionLibId, string>> = {};
  for (const l of MOTION_LIBS) {
    const file = BUNDLED ? join(resolve(import.meta.dirname, "../../.."), "vendor", "motion", `${l.id}.js`) : join(REPO_ROOT, "node_modules", l.pkg, l.file);
    if (existsSync(file)) out[l.id] = file;
  }
  return out;
}

export function motionRendererCommand(): { cmd: string; args: (job: string) => string[]; env: NodeJS.ProcessEnv } {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (BUNDLED) return { cmd: process.execPath, args: (job) => ["--render-motion", job], env };
  return { cmd: DEV_ELECTRON, args: (job) => [join(REPO_ROOT, "src/server/motion/render-motion.cjs"), job], env };
}

/**
 * 同时最多开几个渲染进程（每个都是一个 Chromium，软件光栅很吃 CPU）。几镜、几段一起渲时排队，
 * 不然机器太忙，页面 60 秒都打不开（样片里出过一次）。
 */
export const MAX_RENDERERS = Math.max(2, Math.min(8, Math.floor(cpus().length / 2)));
let running = 0;
const waiting: Array<() => void> = [];
/** 排队中和正在跑的渲染，各自一个停止开关（stopMotionRenderers 用） */
const live = new Set<AbortController>();
const idle: Array<() => void> = [];
async function slot<T>(fn: (stop: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  live.add(stop);
  try {
    if (running >= MAX_RENDERERS) await new Promise<void>((r) => waiting.push(r));
    running += 1;
    try {
      return await fn(stop.signal);
    } finally {
      running -= 1;
      waiting.shift()?.();
    }
  } finally {
    live.delete(stop);
    if (live.size === 0) for (const r of idle.splice(0)) r();
  }
}

/**
 * 停下所有排队中和正在跑的渲染进程，等它们都退出了才返回。删掉渲染用的临时目录之前先调它
 * （测试收尾删临时 AICUT_HOME 时，还在启动的渲染进程会读不到任务文件）。
 * 被停下的渲染照常以失败返回；调用方若接着又开新的渲染，也一并停下，最多重复几轮。
 */
export async function stopMotionRenderers(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds && live.size > 0; i += 1) {
    const settled = new Promise<void>((r) => idle.push(r));
    for (const c of live) c.abort(new Error("渲染进程被停下"));
    await settled;
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function runJob(dir: string, job: Record<string, unknown>, signal?: AbortSignal, onLine?: (line: string) => void): Promise<JobResult> {
  await mkdir(dir, { recursive: true });
  const file = join(dir, "job.json");
  await writeFile(file, JSON.stringify(job));
  // 上一次中途崩溃留下的结果不能当成这一次的
  if (typeof job.outDir === "string") await rm(join(job.outDir, "result.json"), { force: true });
  const r = motionRendererCommand();
  const out = await slot((stop) => run(r.cmd, r.args(file), { env: r.env, signal: AbortSignal.any([stop, AbortSignal.timeout(20 * 60_000), ...(signal ? [signal] : [])]), nice: true, check: false, keepStdout: false, onStdout: onLine }));
  const resultFile = typeof job.outDir === "string" ? join(job.outDir, "result.json") : "";
  const result = resultFile && existsSync(resultFile) ? (JSON.parse(await readFile(resultFile, "utf8")) as JobResult) : null;
  if (out.code !== 0 || !result) throw new Error(`代码动画渲染失败：${result?.fatal ?? out.stderr.slice(-600)}${result?.errors.length ? `（页面报错：${result.errors.slice(0, 3).join(" | ")}）` : ""}`);
  return result;
}

/** 写好页面文件，给渲染器的公共字段 */
async function pageJob(dir: string, f: PageFiles): Promise<Record<string, unknown>> {
  await mkdir(dir, { recursive: true });
  const page = join(dir, "page.html");
  await writeFile(page, f.page.html);
  const vendor = vendorFiles();
  const missing = f.page.libs.filter((id) => !vendor[id]);
  if (missing.length) throw new Error(`这台电脑上的 ${PRODUCT.name} 没有带这些动效库：${missing.join("、")}`);
  const three = f.page.three ? threeDir() : null;
  if (f.page.three && !three) throw new Error(`这台电脑上的 ${PRODUCT.name} 没有带 three.js`);
  return { page, width: f.width, height: f.height, fps: f.fps, vendor, three, gpu: f.page.gpu, assets: f.assets ?? {} };
}

/** 按顺序渲这些帧（一个页面），thumbs 里的另存小图 */
export async function renderFrames(dir: string, f: PageFiles, frames: number[], o: { thumbs?: number[]; signal?: AbortSignal; onDone?: (n: number) => void } = {}): Promise<{ frames: FrameOut[]; errors: string[]; unpainted?: Unpainted }> {
  const outDir = join(dir, "frames");
  const base = await pageJob(dir, f);
  const r = await runJob(dir, { ...base, mode: "frames", frames, thumbs: o.thumbs ?? [], outDir }, o.signal, (s) => {
    const m = /done=(\d+)\//.exec(s.split("\n").filter(Boolean).pop() ?? "");
    if (m) o.onDone?.(Number(m[1]));
  });
  return { frames: r.frames, errors: r.errors, ...unpaintedOf(r) };
}

/** 每一帧在新开的页面里直接定位，渲两次，比较像素 */
export async function probeFrames(dir: string, f: PageFiles, frames: number[], signal?: AbortSignal): Promise<{ probes: ProbeOut[]; errors: string[]; unpainted?: Unpainted }> {
  const outDir = join(dir, "probe");
  const base = await pageJob(dir, f);
  const r = await runJob(dir, { ...base, mode: "probe", frames, repeat: 2, outDir }, signal);
  return { probes: r.probes, errors: r.errors, ...unpaintedOf(r) };
}

export interface MeasuredText { text: string; rect: [number, number, number, number]; size: number; cut: boolean; caption: boolean; /** 只在 legible 的时刻有：字的外轮廓上和背后画面对比度不够的点占多少（0–1）；量不出来就没有 */ lowContrast?: number }
export interface Measured { t: number; texts: MeasuredText[]; /** 字以外画了多少东西（picture.ts 的 contentShare） */ content?: number; change: number; moved: number; moved2?: number; /** 和上一个新画面比，又给了新东西 */ novel?: boolean; phone?: string }

/** 按时间走一遍：每个时刻看得见的字和画面变了多少；phone 里的时刻另存手机宽度的截图 */
/** 页面自己报的音效事件（window.soundEvents） */
export interface PageSoundEvent { at: number; sound: string; event: string }

export async function measureShot(dir: string, f: PageFiles, times: number[], o: { phone?: number[]; phoneWidth?: number; hideCaptions?: boolean; /** 这几刻量字看不看得清（字和背后画面的对比度） */ legible?: number[]; signal?: AbortSignal } = {}): Promise<{ measure: Measured[]; errors: string[]; events: PageSoundEvent[] | null; eventsError?: string; unpainted?: Unpainted }> {
  const outDir = join(dir, "measure");
  const base = await pageJob(dir, f);
  const r = await runJob(dir, { ...base, mode: "measure", times, phone: { at: o.phone ?? [], width: o.phoneWidth ?? 360 }, hideCaptions: o.hideCaptions ?? false, legible: o.legible ?? [], outDir }, o.signal);
  const raw = (r as unknown as { events?: PageSoundEvent[] | { error: string } | null }).events;
  const events = Array.isArray(raw) ? raw : null;
  type Cropped = MeasuredText & { legible?: { file: string; width: number; height: number } };
  const measure = (r as unknown as { measure: Measured[] }).measure ?? [];
  // 渲染器存下的字附近那一块：算字和背后画面拉不拉得开，算完删掉
  for (const m of measure) {
    m.texts = await Promise.all((m.texts as Cropped[]).map(async ({ legible: crop, ...x }): Promise<MeasuredText> => {
      if (!crop) return x;
      try {
        const buf = await readFile(crop.file);
        const n = crop.width * crop.height * 4;
        const l = legibility(new Uint8Array(buf.buffer, buf.byteOffset, n), new Uint8Array(buf.buffer, buf.byteOffset + n, n), crop.width, crop.height);
        return l ? { ...x, lowContrast: +l.low.toFixed(3) } : x;
      } catch {
        return x;
      } finally {
        await rm(crop.file, { force: true });
      }
    }));
  }
  return { measure, errors: r.errors, events, ...(raw && !Array.isArray(raw) ? { eventsError: raw.error } : {}), ...unpaintedOf(r) };
}

/** Tone.js 的本机文件（离线合成音乐和音效用）：开发时在 node_modules，安装版在 Resources/vendor/motion/tone.js */
export function toneFile(): string | null {
  const file = BUNDLED ? join(resolve(import.meta.dirname, "../../.."), "vendor", "motion", "tone.js") : join(REPO_ROOT, "node_modules", "tone", "build", "Tone.js");
  return existsSync(file) ? file : null;
}

/** 离线渲染一段 Tone.js 程序，写成 WAV（48 kHz 立体声） */
export async function renderToneAudio(program: string, seconds: number, out: string, signal?: AbortSignal): Promise<string> {
  const tone = toneFile();
  if (!tone) throw new Error(`这台电脑上的 ${PRODUCT.name} 没有带 Tone.js，合成不了声音`);
  const dir = join(out, "..", `audio-${nanoid(5)}`);
  await mkdir(dir, { recursive: true });
  try {
    const file = join(dir, "job.json");
    await writeFile(file, JSON.stringify({ mode: "audio", program, seconds, out, vendor: { tone } }));
    const r = motionRendererCommand();
    const res = await slot((stop) => run(r.cmd, r.args(file), { env: r.env, signal: AbortSignal.any([stop, signal ?? AbortSignal.timeout(12 * 60_000)]), nice: true, check: false }));
    if (res.code !== 0 || !existsSync(out)) throw new Error(`声音渲染失败：${res.stderr.slice(-500)}`);
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** 把截图拼成一张小样（JPEG） */
export async function contactSheet(out: string, size: { width: number; height: number }, items: Array<{ file: string; label: string; note?: string }>, title: string, signal?: AbortSignal): Promise<string> {
  const dir = join(out, "..", `sheet-${nanoid(5)}`);
  await mkdir(dir, { recursive: true });
  try {
    const file = join(dir, "job.json");
    await writeFile(file, JSON.stringify({ mode: "sheet", width: size.width, height: size.height, items, title, out }));
    const r = motionRendererCommand();
    await slot((stop) => run(r.cmd, r.args(file), { env: r.env, signal: AbortSignal.any([stop, signal ?? AbortSignal.timeout(120_000)]), nice: true }));
    if (!existsSync(out)) throw new Error("小样没有拼出来");
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** 渲染进程数：长镜头分段并行（页面可复现，所以每段在新页面里从自己的第一帧开始，结果一样） */
export function renderChunks(total: number, gpu: boolean): number[][] {
  const workers = total < 90 ? 1 : Math.max(1, Math.min(gpu ? 2 : 4, Math.floor(cpus().length / 2)));
  const size = Math.ceil(total / workers);
  return Array.from({ length: workers }, (_, w) => Array.from({ length: Math.max(0, Math.min(size, total - w * size)) }, (_, k) => w * size + k)).filter((c) => c.length);
}

/** 整镜：分段并行渲染所有帧，编码成 MP4（H.264），返回每帧的哈希 */
export async function renderShotVideo(dir: string, f: PageFiles, seconds: number, o: { thumbs?: number[]; signal?: AbortSignal; onProgress?: (p: number) => void } = {}): Promise<{ file: string; frames: FrameOut[]; errors: string[]; unpainted?: Unpainted }> {
  const total = Math.max(1, Math.round(seconds * f.fps));
  const chunks = renderChunks(total, f.page.gpu);
  const done = chunks.map(() => 0);
  // 一段失败就停掉其他段（不让它们白跑满 20 分钟）
  const stop = new AbortController();
  const signal = o.signal ? AbortSignal.any([o.signal, stop.signal]) : stop.signal;
  const part = (w: number) => renderFrames(join(dir, `part${w}`), f, chunks[w]!, {
    thumbs: o.thumbs?.filter((i) => chunks[w]!.includes(i)),
    signal,
    onDone: (n) => { done[w] = n; o.onProgress?.(done.reduce((a, b) => a + b, 0) / total); },
  });
  const parts = await Promise.all(chunks.map((_, w) => part(w).catch((e: unknown) => { stop.abort(); throw e; })));
  // 某一段的第一帧跑热了重截还像没画完：当成渲染器出事，这一段重渲一次；还这样就把帧号交出去
  const tries = parts.map((p) => p.unpainted);
  const retried = parts.map((p, w) => (p.unpainted?.left?.length ? w : -1)).filter((w) => w >= 0);
  for (const w of retried) {
    parts[w] = await part(w);
    tries.push(parts[w]!.unpainted);
  }
  const frames = parts.flatMap((p) => p.frames).sort((a, b) => a.index - b.index);
  if (frames.length !== total) throw new Error(`只渲出 ${frames.length} / ${total} 帧`);
  // 各段的帧按帧号放进一个文件夹（链接，不复制），一次编码
  const all = join(dir, "all");
  await rm(all, { recursive: true, force: true });
  await mkdir(all, { recursive: true });
  await Promise.all(frames.map((fr) => symlink(fr.file, join(all, `f${String(fr.index).padStart(5, "0")}.png`))));
  const file = join(dir, "shot.mp4");
  const args = await encodeArgs({ width: f.width, height: f.height, fps: f.fps, quality: "high" });
  await run(FFMPEG, ["-y", "-v", "error", "-framerate", String(f.fps), "-i", join(all, "f%05d.png"), ...args, "-movflags", "+faststart", file], { nice: true, signal: o.signal });
  // 等过几次按每一趟（含重渲的）加起来；还没画好的帧只看最后一趟
  const waits = sumUnpainted(tries.map((u) => (u ? { ...u, left: [] } : u)));
  const left = parts.flatMap((p) => p.unpainted?.left ?? []).sort((a, b) => a - b);
  const unpainted: Unpainted | undefined = waits || left.length
    ? { ...(waits ?? { waited: 0, kept: 0 }), ...(left.length ? { left } : {}), ...(retried.length ? { retried: retried.length } : {}) }
    : undefined;
  return { file, frames, errors: parts.flatMap((p) => p.errors), ...(unpainted ? { unpainted } : {}) };
}

export { buildMotionPage };
