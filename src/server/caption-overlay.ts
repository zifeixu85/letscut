import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { projectDuration, type Project } from "../core/model.ts";
import { exportBudgetMs } from "../core/render-budget.ts";
import { EXPORTS_DIR, PORT, WEB_DIST } from "./config.ts";
import { rendererCommand } from "./graphics.ts";
import { run } from "./process.ts";
import { dropSnapshot, putSnapshot, snapshotsServed } from "./visuals/snapshots.ts";
import { writeAtomic } from "./base/json-file.ts";

/** One overlay stream: an ffconcat list of transparent PNGs placed at (x, y) on the canvas. */
export interface OverlayLayer { kind: "caption" | "text"; list: string; x: number; y: number; width: number; height: number }

interface Rect { x: number; y: number; width: number; height: number }
interface PlannedLayer { kind: "caption" | "text"; rect: Rect; runs: Array<{ file: string; frames: number }>; todo: Array<{ file: string; frame: number }> }

/** Distinct frames per capture process before another process is worth starting. */
const PER_PROCESS = 250;
/** Cached overlays kept per project (main version, size versions, a sample). */
const KEEP = 4;

export interface Watchdog {
  /** no new frame for this long: the process is stuck (one frame normally takes well under a second) */
  stallMs: number;
  /** the first frame also waits for the caption page to load */
  firstMs: number;
  /** tries in all, the first one included */
  attempts: number;
  /** a stopped process that still has not exited after this long is left behind */
  graceMs: number;
}
const WATCHDOG: Watchdog = { stallMs: 60_000, firstMs: 120_000, attempts: 3, graceMs: 15_000 };

/**
 * Capture `total` frames with a process that reports how many it has drawn, and keep it going: one that stops
 * drawing (an export once sat on frame 385 for 12 minutes) or fails is stopped and started again from the first
 * frame it had not drawn, a few times before the export gives up.
 */
export async function captureWithRestarts(
  total: number,
  start: (from: number, signal: AbortSignal, drawn: (n: number) => void) => Promise<unknown>,
  opts: { signal: AbortSignal; onProgress: (done: number) => void; onRestart?: (from: number, why: string) => void; watchdog?: Partial<Watchdog> },
): Promise<void> {
  const w = { ...WATCHDOG, ...opts.watchdog };
  let from = 0;
  for (let attempt = 1; ; attempt++) {
    const stop = new AbortController();
    const signal = AbortSignal.any([opts.signal, stop.signal]);
    let drawn = 0;
    let last = Date.now();
    let stalled = false;
    const watch = setInterval(() => {
      if (Date.now() - last > (drawn ? w.stallMs : w.firstMs)) { stalled = true; stop.abort(); }
    }, Math.max(20, Math.min(5_000, w.stallMs / 4)));
    try {
      await untilStopped(start(from, signal, (n) => {
        if (n <= drawn) return;
        drawn = n;
        last = Date.now();
        opts.onProgress(from + n);
      }), signal, w.graceMs);
      return;
    } catch (e) {
      if (opts.signal.aborted) throw e;
      from = Math.min(total, from + drawn);
      if (from >= total) return; // every frame is on disk; only the exit went wrong
      const why = stalled ? `卡在第 ${from + 1} 帧，${Math.round((drawn ? w.stallMs : w.firstMs) / 1000)} 秒没有新画面` : e instanceof Error ? e.message.slice(0, 200) : String(e);
      if (attempt >= w.attempts) throw new Error(`字幕帧画不出来（${why}），已重试 ${w.attempts - 1} 次，请稍后再导出`);
      opts.onRestart?.(from, why);
    } finally {
      clearInterval(watch);
    }
  }
}

/** `job`, or a rejection `graceMs` after `signal` stops it if the process never exits. */
function untilStopped<T>(job: Promise<T>, signal: AbortSignal, graceMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort = () => {};
  const late = new Promise<never>((_, reject) => {
    onAbort = () => { timer = setTimeout(() => reject(signal.reason), graceMs); };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  job.catch(() => {});
  return Promise.race([job, late]).finally(() => { clearTimeout(timer); signal.removeEventListener("abort", onAbort); });
}


/**
 * What the caption stage is doing, for the export's progress line: frames drawn so far and — once there is a rate to
 * go by — about how long is left. The time spent is the export card's to say: it counts from the start of the export.
 * Long videos spend most of their export here.
 */
export function captionProgressText(done: number, total: number, elapsedMs: number): string {
  const count = `${done.toLocaleString("en-US")} / ${total.toLocaleString("en-US")} 帧`;
  const left = done >= Math.max(20, total * 0.02) && elapsedMs > 10_000 ? ((total - done) * elapsedMs) / done : null;
  const eta = left === null ? "" : left < 60_000 ? "，不到 1 分钟" : `，约剩 ${Math.ceil(left / 60_000)} 分钟`;
  return `正在绘制字幕 ${count}${eta}`;
}

/**
 * Caption frame folders are shared: a preview and a final export of the same captions (or versions whose captions
 * did not change) use one folder. Only one export draws a folder at a time — the others wait and reuse it — and
 * a folder is not deleted while an export is still reading its frames.
 */
const drawing = new Map<string, Promise<OverlayLayer[] | null>>();
const readers = new Map<string, number>();
const inUse = (dir: string) => drawing.has(dir) || (readers.get(dir) ?? 0) > 0;

/** Mark the frames as being read by an export until the returned function is called. */
export function holdCaptionOverlay(layers: OverlayLayer[] | null): () => void {
  if (!layers?.length) return () => {};
  const dir = dirname(layers[0]!.list);
  readers.set(dir, (readers.get(dir) ?? 0) + 1);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    const n = (readers.get(dir) ?? 1) - 1;
    if (n > 0) readers.set(dir, n);
    else readers.delete(dir);
  };
}

/** Delete the frames (hundreds of MB for a long video) unless another export is drawing or reading them. */
export async function dropCaptionOverlay(layers: OverlayLayer[] | null): Promise<void> {
  if (!layers?.length) return;
  const dir = dirname(layers[0]!.list);
  if (!inUse(dir)) await rm(dir, { recursive: true, force: true });
}

/** Everything the caption frames depend on: size, caption settings and the caption / text tracks. */
function overlayKey(p: Project): string {
  const tracks = p.tracks.filter((t) => (t.kind === "caption" || t.kind === "text") && !t.hidden).map((t) => ({ k: t.kind, c: t.clips }));
  return createHash("sha1").update(JSON.stringify({ s: p.settings, tracks })).digest("hex").slice(0, 12);
}

async function readLayers(dir: string): Promise<OverlayLayer[]> {
  const layers = JSON.parse(await readFile(join(dir, "overlay.json"), "utf8")) as OverlayLayer[];
  return layers.map((l) => ({ ...l, list: join(dir, l.list) }));
}

/**
 * Captions and text clips for export, drawn by the same React renderer as the preview. An offscreen Electron
 * page (`?surface=captions` on the local server) first plans the distinct frames of each layer and the strip
 * captions occupy; then several renderer processes capture them in parallel. Returns the overlay layers
 * bottom first, or null when there is nothing to draw or the web build is missing (the caller then falls
 * back to ASS subtitles).
 */
export async function renderCaptionOverlay(p: Project, opts: { signal?: AbortSignal; onProgress?: (x: number, detail?: string) => void } = {}): Promise<OverlayLayer[] | null> {
  const hasText = p.tracks.some((t) => !t.hidden && (t.kind === "caption" || t.kind === "text") && t.clips.some((c) => c.text));
  if (!hasText || !existsSync(join(WEB_DIST, "index.html"))) return null;
  const root = join(EXPORTS_DIR, p.id);
  const name = `captions-${p.settings.width}x${p.settings.height}@${p.settings.fps}-${overlayKey(p)}`;
  const dir = join(root, name);
  if (existsSync(join(dir, "overlay.json"))) return readLayers(dir);
  const running = drawing.get(dir);
  if (running) {
    // another export is drawing exactly these frames: wait for it (and draw them ourselves if it was stopped)
    opts.onProgress?.(0, "正在等另一个导出画完同样的字幕帧");
    return running.catch((e: unknown) => {
      if (opts.signal?.aborted) throw e;
      return renderCaptionOverlay(p, opts);
    });
  }
  const job = drawOverlay(p, root, name, dir, opts).finally(() => drawing.delete(dir));
  drawing.set(dir, job);
  return job;
}

async function drawOverlay(p: Project, root: string, name: string, dir: string, opts: { signal?: AbortSignal; onProgress?: (x: number, detail?: string) => void }): Promise<OverlayLayer[] | null> {
  // keep the newest few overlays per project (the main version and its size versions); never one in use
  await mkdir(root, { recursive: true });
  const old = await Promise.all((await readdir(root)).filter((d) => d.startsWith("captions-") && d !== name && !inUse(join(root, d))).map(async (d) => ({ d, t: (await stat(join(root, d)).catch(() => null))?.mtimeMs ?? 0 })));
  for (const { d } of old.sort((a, b) => b.t - a.t).slice(KEEP - 1)) await rm(join(root, d), { recursive: true, force: true });
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });

  const origin = `http://127.0.0.1:${PORT}/`;
  // the page reads the project from the server: point it at a snapshot of exactly this (possibly derived) project
  const token = snapshotsServed() ? putSnapshot(p) : null;
  const redirect = token ? { from: `${origin}api/projects/${encodeURIComponent(p.id)}`, to: `${origin}api/visuals/snapshot/${token}` } : undefined;
  const base = { url: `${origin}?surface=captions&project=${encodeURIComponent(p.id)}`, allow: origin, width: p.settings.width, height: p.settings.height, fps: p.settings.fps, outDir: dir, redirect };
  const r = rendererCommand();
  // one failed capture process stops the others; without a caller's signal, long videos get a budget to match
  const failed = new AbortController();
  const signal = AbortSignal.any([opts.signal ?? AbortSignal.timeout(exportBudgetMs(projectDuration(p))), failed.signal]);
  const runJob = async (file: string, job: object, onStdout?: (chunk: string) => void, stop = signal) => {
    await writeFile(join(dir, file), JSON.stringify(job));
    await run(r.cmd, r.args(join(dir, file)), { env: r.env, signal: stop, onStdout, nice: true, keepStdout: false });
  };

  // 1. plan: layers bottom first, following the track order (tracks are stored top-first)
  const kinds = p.tracks.filter((t) => t.kind === "caption" || t.kind === "text").map((t) => t.kind).reverse().filter((k, i, a) => a.indexOf(k) === i);
  opts.onProgress?.(0, "正在准备字幕帧");
  await runJob("plan-job.json", { ...base, mode: "plan", duration: projectDuration(p) / 1e6, kinds }, (chunk) => {
    const m = /plan=(\d+)\/(\d+)\s*$/.exec(chunk.trim());
    if (m) opts.onProgress?.(0.05 * (Number(m[1]) / Math.max(1, Number(m[2]))), `正在准备字幕帧 ${Math.round((Number(m[1]) / Math.max(1, Number(m[2]))) * 100)}%`);
  });
  const plan = JSON.parse(await readFile(join(dir, "plan.json"), "utf8")) as PlannedLayer[];

  // 2. capture the distinct frames, split across parallel renderer processes
  const total = plan.reduce((n, l) => n + l.todo.length, 0);
  const maxProcesses = Math.max(1, Math.min(8, Math.floor(availableParallelism() * 0.6)));
  const done = new Map<string, number>();
  const began = Date.now();
  let reported = 0;
  // the capture processes report every frame or so: pass it on about twice a second (and on a timer, so a slow
  // stretch still shows the time going by)
  const report = (force = false) => {
    const n = [...done.values()].reduce((a, b) => a + b, 0);
    if (!force && n < total && Date.now() - reported < 500) return;
    reported = Date.now();
    opts.onProgress?.(0.05 + 0.95 * (n / Math.max(1, total)), captionProgressText(n, total, Date.now() - began));
  };
  report(true);
  const heartbeat = setInterval(() => report(true), 5_000);
  const jobs: Array<Promise<void>> = [];
  plan.forEach((layer, li) => {
    const n = Math.max(1, Math.min(maxProcesses, Math.ceil(layer.todo.length / PER_PROCESS)));
    const slice = Math.ceil(layer.todo.length / n);
    for (let k = 0; k < n; k++) {
      const items = layer.todo.slice(k * slice, (k + 1) * slice);
      if (!items.length) continue;
      const key = `${li}-${k}`;
      jobs.push(captureWithRestarts(items.length, (from, stop, drawn) => runJob(`capture-${key}.json`, { ...base, mode: "capture", kind: layer.kind, rect: layer.rect, items: items.slice(from) }, (chunk) => {
        const m = /done=(\d+)\s*$/.exec(chunk.trim());
        if (m) drawn(Number(m[1]));
      }, stop), {
        signal,
        onProgress: (n) => { done.set(key, n); report(); },
        onRestart: (from, why) => process.stderr.write(`[captions] restarting ${key} at ${from}/${items.length}: ${why}\n`),
      }));
    }
  });
  await Promise.all(jobs.map((j) => j.catch((e: unknown) => { failed.abort(); throw e; }))).finally(() => clearInterval(heartbeat));

  // 3. one ffconcat list per layer
  const layers: OverlayLayer[] = [];
  for (const layer of plan) {
    const lines = ["ffconcat version 1.0"];
    for (const run of layer.runs) lines.push(`file '${run.file}'`, `duration ${(run.frames / p.settings.fps).toFixed(6)}`);
    lines.push(`file '${layer.runs.at(-1)!.file}'`);
    const list = `${layer.kind}.ffconcat`;
    await writeFile(join(dir, list), `${lines.join("\n")}\n`);
    layers.push({ kind: layer.kind, list, ...layer.rect });
  }
  await writeAtomic(join(dir, "overlay.json"), JSON.stringify(layers));
  if (token) dropSnapshot(token);
  return readLayers(dir);
}
