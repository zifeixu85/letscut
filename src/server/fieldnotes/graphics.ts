import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { basename, join } from "node:path";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { nanoid } from "nanoid";
import { US, type Asset, type Project } from "../../core/model.ts";
import { STYLE_ID, buildFieldnotesHtml, fieldnotesTemplate } from "../../core/fieldnotes/templates.ts";
import { grainHtml } from "../../core/fieldnotes/layers.ts";
import { STYLE_TAG, type AssetFor, type GraphicSpec } from "../../core/fieldnotes/sync.ts";
import { DATA_ROOT } from "../config.ts";
import { renderGraphicCached, rendererCommand } from "../graphics.ts";
import { run } from "../process.ts";

/**
 * 「现场手记」 graphics as project assets. An asset is content-addressed: its id and file are derived from the
 * HTML, size, frame rate and length exactly like renderGraphicCached (server/graphics.ts) names its cache, so an
 * asset can be added before its frames exist; the preview draws the HTML live, and renderPending fills in the
 * files (in parallel, each graphic once) before an export.
 */

/** Same key and folder as renderGraphicCached in server/graphics.ts (keep the two in step). */
export function graphicCacheKey(html: string, width: number, height: number, fps: number, duration: number): string {
  return createHash("sha1").update(`${width}x${height}@${fps}|${duration.toFixed(3)}|${html}`).digest("hex").slice(0, 16);
}
const cacheFiles = (key: string) => {
  const dir = join(DATA_ROOT, "graphics", `h_${key}`);
  return { webm: join(dir, "graphic.webm"), mov: join(dir, "graphic.mov") };
};

/** recently built assets by spec: a sync compares every generated clip with what it should be */
const built = new Map<string, Asset>();

export function assetFor(size: { width: number; height: number }): AssetFor {
  return (spec: GraphicSpec): Asset => {
    const memo = `${size.width}x${size.height}|${spec.template}|${spec.seconds}|${spec.fps}|${spec.label}|${JSON.stringify(spec.params)}`;
    const hit = built.get(memo);
    if (hit) return hit;
    const html = buildFieldnotesHtml(spec.template, spec.params, size, spec.seconds);
    const key = graphicCacheKey(html, size.width, size.height, spec.fps, spec.seconds);
    const files = cacheFiles(key);
    const asset: Asset = {
      id: `ast_fn_${key}`, kind: "video", name: `${spec.label}.webm`, path: files.webm, altPath: files.mov, html,
      visual: { template: spec.template, params: spec.params, style: STYLE_ID },
      duration: Math.round(spec.seconds * US), width: size.width, height: size.height, fps: spec.fps, hasAudio: false, role: "graphic",
      tags: [STYLE_TAG, fieldnotesTemplate(spec.template)?.name ?? spec.template],
    };
    if (built.size > 4000) built.delete(built.keys().next().value!);
    built.set(memo, asset);
    return asset;
  };
}

const GRAIN_DIR = join(DATA_ROOT, "cache", "fieldnotes");
const grainFile = (size: { width: number; height: number }) => join(GRAIN_DIR, `grain-${size.width}x${size.height}-${graphicCacheKey(grainHtml(size), size.width, size.height, 1, 1)}.png`);

/** The still grain layer as an image asset (its file is made by ensureGrain). */
export function grainAsset(size: { width: number; height: number }): Asset {
  const path = grainFile(size);
  return { id: `ast_fn_grain_${basename(path, ".png").slice(-16)}`, kind: "image", name: "颗粒（自动）.png", path, duration: US, width: size.width, height: size.height, hasAudio: false, role: "image", tags: [STYLE_TAG] };
}

const grainJobs = new Map<string, Promise<void>>();

/** Render the grain image for a canvas once (a single frame through the graphics renderer), cached by its page. */
export function ensureGrain(size: { width: number; height: number }): Promise<void> {
  const file = grainFile(size);
  if (existsSync(file)) return Promise.resolve();
  let job = grainJobs.get(file);
  if (!job) {
    job = (async () => {
      const dir = `${file}.${nanoid(5)}.tmp`;
      try {
        await mkdir(dir, { recursive: true });
        const jobFile = join(dir, "job.json");
        await writeFile(jobFile, JSON.stringify({ html: grainHtml(size), width: size.width, height: size.height, fps: 1, duration: 1, outDir: join(dir, "frames") }));
        const r = rendererCommand();
        await run(r.cmd, r.args(jobFile), { env: r.env, signal: AbortSignal.timeout(120_000), nice: true, pool: "electron" });
        await rename(join(dir, "frames", "f00000.png"), file);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    })().finally(() => grainJobs.delete(file));
    grainJobs.set(file, job);
  }
  return job;
}

/** Generated graphics used on the timeline whose frames have not been rendered yet. */
export function pendingGraphics(p: Project): Asset[] {
  const used = new Set(p.tracks.filter((t) => !t.hidden).flatMap((t) => t.clips.map((c) => c.assetId)));
  return p.assets.filter((a) => a.tags.includes(STYLE_TAG) && a.html && used.has(a.id) && !existsSync(a.path));
}

/** Renderer processes side by side: each is a whole offscreen browser, so keep a few cores for the rest. */
export const RENDER_WORKERS = Math.max(2, Math.min(6, Math.floor(availableParallelism() / 3)));

/**
 * Render the pending graphics of a project, a few at a time. Returns how many were rendered. A file that
 * lands somewhere else than the asset expects means the cache naming changed: that is reported, not ignored.
 */
export async function renderPending(p: Project, onProgress?: (done: number, total: number, label: string) => void, signal?: AbortSignal): Promise<number> {
  const todo = pendingGraphics(p);
  let next = 0;
  let done = 0;
  let failed = false;
  const worker = async () => {
    while (next < todo.length && !failed) {
      if (signal?.aborted) throw new Error("已停止");
      const a = todo[next++]!;
      const out = await renderGraphicCached(a.html!, a.width ?? p.settings.width, a.height ?? p.settings.height, a.fps ?? 30, a.duration / US);
      if (out.webm !== a.path) throw new Error(`图形缓存位置和预期不一致：${a.name}（${out.webm}）`);
      onProgress?.(++done, todo.length, a.name.replace(/\.webm$/, ""));
    }
  };
  // one failure stops the others from starting new graphics
  await Promise.all(Array.from({ length: Math.min(RENDER_WORKERS, todo.length) }, () => worker().catch((e: unknown) => { failed = true; throw e; })));
  return todo.length;
}
