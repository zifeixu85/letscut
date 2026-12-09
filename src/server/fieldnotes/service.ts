import { existsSync } from "node:fs";
import { join } from "node:path";
import { nanoid } from "nanoid";
import { US, findClip, type Asset, type Project } from "../../core/model.ts";
import { applyOps, type OpInput } from "../../core/ops.ts";
import { ENGINE_FIXED } from "../../core/fieldnotes/storyboard.ts";
import { TRACKS, fieldnotesTrackOps, isFieldnotesProject, scenesOf, syncOps, unusedGenerated, type SyncContext } from "../../core/fieldnotes/sync.ts";
import { FIELDNOTES_TEMPLATES, fieldnotesTemplate, parseFieldnotesParams, sceneType } from "../../core/fieldnotes/templates.ts";
import { parseVisualParams, templateInfo } from "../../core/visuals/templates.ts";
import { qaCheck, renderProject, type QaReport } from "../render.ts";
import { addRenderWay, startRender } from "../exports.ts";
import type { Job, Services } from "../services.ts";
import type { Author } from "../store.ts";
import { visualAsset } from "../visuals/assets.ts";
import { bakeCompositions } from "../composition/render.ts";
import { flattenForExport } from "./flatten.ts";
import { assetFor, ensureGrain, grainAsset, pendingGraphics, renderPending } from "./graphics.ts";
import { cachedLevels, timelineLevels, warmLevels } from "./levels.ts";
import { AppError } from "../base/app-error.ts";

/**
 * Edits of 「现场手记」 projects. Every change goes through ProjectStore.edit as one undoable step that also
 * brings the generated layers up to date; rendering the graphics happens afterwards in the background (the
 * preview draws them from their HTML meanwhile), and an export renders whatever is still missing first.
 */

export const SYNC_LABEL = "现场手记：背景和进度条跟上时间线";

export interface Meta { author: Author; label: string; turnId?: string }

async function syncContext(p: Project, defaults: SyncContext["defaults"] = {}): Promise<SyncContext> {
  const size = { width: p.settings.width, height: p.settings.height };
  await ensureGrain(size);
  return { assetFor: assetFor(size), level: await timelineLevels(p), grain: () => grainAsset(size), defaults: { brand: "", orb: ENGINE_FIXED.orb, ...defaults } };
}

/**
 * `ops` followed by the sync they make necessary and the removal of generated assets nothing uses. `defaults`
 * (brand line, voiceprint label) only matter while the project has no generated layers yet. The ops are applied
 * here to plan and again by the store, so they must not leave ids to applyOps (give new clips an id).
 */
export async function withSync(p: Project, ops: OpInput[], defaults?: SyncContext["defaults"]): Promise<OpInput[]> {
  const after = applyOps(p, ops);
  if (!isFieldnotesProject(after)) return ops;
  const sync = syncOps(after, await syncContext(after, defaults));
  const synced = sync.length ? applyOps(after, sync) : after;
  const unused = unusedGenerated(synced).map((assetId): OpInput => ({ type: "removeAsset", assetId }));
  return [...ops, ...sync, ...unused];
}

/**
 * For a store hook that runs inside every edit: the ops that keep the generated
 * layers current after `after`, computed synchronously. Voice files not measured yet count as silent; they are
 * measured afterwards and a follow-up sync fills the voiceprint in.
 */
export function derivedOps(services: Services, after: Project): OpInput[] {
  if (!isFieldnotesProject(after)) return [];
  const { level, missing } = cachedLevels(after);
  const size = { width: after.settings.width, height: after.settings.height };
  const sync = syncOps(after, { assetFor: assetFor(size), level, grain: () => grainAsset(size), defaults: { brand: "", orb: ENGINE_FIXED.orb } });
  const synced = sync.length ? applyOps(after, sync) : after;
  // background: the levels and the grain are made after the edit; a failure only means they are made next time, logged
  if (missing.length) void warmLevels(after).then(() => syncProject(services, after.id, { author: "system" })).catch((e: unknown) => console.error("fieldnotes: 音量没算好，下次再算", after.id, e));
  if (!existsSync(grainAsset(size).path)) void ensureGrain(size).catch((e: unknown) => console.error("fieldnotes: 颗粒素材没做好，下次再做", e));
  return [...sync, ...unusedGenerated(synced).map((assetId): OpInput => ({ type: "removeAsset", assetId }))];
}

const queues = new Map<string, Promise<unknown>>();

/** One change at a time per project: syncs and edits from different callers wait for each other. */
function queued<T>(projectId: string, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(projectId) ?? Promise.resolve()).catch(() => undefined).then(work);
  queues.set(projectId, next.catch(() => undefined));
  return next;
}

/** the project moved on since it was read (store.ts: errors.projectChanged), whatever language the server speaks */
const isConflict = (e: unknown): boolean => e instanceof AppError && e.key === "errors.projectChanged";

/**
 * Plan ops on the current project and store them as one undoable step (nothing when `plan` returns null).
 * When someone edited in between, the plan is made again once on the new state.
 */
async function change<T>(services: Services, projectId: string, meta: Meta, plan: (p: Project) => Promise<{ ops: OpInput[]; result: T } | null>): Promise<{ version: number; result: T } | null> {
  return queued(projectId, async () => {
    for (let attempt = 0; ; attempt++) {
      const p = await services.store.get(projectId);
      const planned = await plan(p);
      if (!planned) return null;
      try {
        const r = await services.store.edit(projectId, planned.ops, { ...meta, baseVersion: p.version });
        renderInBackground(services, projectId);
        return { version: r.project.version, result: planned.result };
      } catch (e) {
        if (attempt === 0 && isConflict(e)) continue;
        throw e;
      }
    }
  });
}

/** Bring the generated parts up to date (no change when they are). */
export async function syncProject(services: Services, projectId: string, meta: Omit<Meta, "label"> & { label?: string }): Promise<{ changed: boolean; version: number }> {
  const r = await change(services, projectId, { ...meta, label: meta.label ?? SYNC_LABEL }, async (p) => {
    const ops = await withSync(p, []);
    return ops.length ? { ops, result: true } : null;
  });
  return r ? { changed: true, version: r.version } : { changed: false, version: (await services.store.get(projectId)).version };
}

const FRAME = US / 30;

/**
 * The clips of one shot: a shot longer than the graphic limit was split by the sync into pieces that
 * continue it (held, with a growing `phase`); an edit applies to all of them.
 */
function shotPieces(p: Project, clipId: string): string[] {
  const hits = scenesOf(p);
  const i = hits.findIndex((h) => h.clip.id === clipId);
  if (i < 0) return [clipId];
  const continues = (k: number) => {
    const a = hits[k - 1], b = hits[k];
    return Boolean(a && b && a.visual.template === b.visual.template && b.visual.params.hold && Number(b.visual.params.phase ?? 0) > Number(a.visual.params.phase ?? 0) && Math.abs(b.clip.start - (a.clip.start + a.clip.duration)) <= FRAME);
  };
  let from = i, to = i;
  while (from > 0 && continues(from)) from--;
  while (to + 1 < hits.length && continues(to + 1)) to++;
  return hits.slice(from, to + 1).map((h) => h.clip.id);
}

/**
 * Change the text or data of a parameterised graphic clip (a 「现场手记」 scene or a chart / card): the graphic
 * is rebuilt from the new params at the same length, and the layers follow. `params` are merged over the old
 * ones (top-level fields; give a list in full). With `layout`, a scene switches to another 现场手记 layout:
 * then `params` are that layout's fields (only hold / phase carry over). All pieces of a split shot change.
 */
export async function editGraphic(services: Services, projectId: string, clipId: string, params: Record<string, unknown>, meta: Meta, layout?: string): Promise<{ version: number; assetId: string; template: string; params: Record<string, unknown> }> {
  const r = await change(services, projectId, meta, async (p) => {
    const ops: OpInput[] = [];
    const assets: Asset[] = [];
    for (const id of shotPieces(p, clipId)) {
      const hit = findClip(p, id);
      if (!hit) throw new Error(`没有这个片段：${id}`);
      const asset = p.assets.find((a) => a.id === hit.clip.assetId);
      if (!asset?.visual) throw new Error("这个片段不是参数化图形，不能改文字和数据");
      const v = asset.visual;
      const seconds = asset.duration / US;
      let next: Asset;
      if (fieldnotesTemplate(v.template)) {
        if (!sceneType(v.template)) throw new Error("背景和进度条是自动生成的，改章节请改「章节」轨道上的文字");
        const template = layout ? (layout.startsWith("fn-") ? layout : `fn-${layout}`) : v.template;
        if (!sceneType(template)) throw new Error(`没有这个现场手记版式：${layout}（可用：${FIELDNOTES_TEMPLATES.filter((t) => t.group === "scene").map((t) => t.id.slice(3)).join("、")}）`);
        // where the piece sits in its shot stays; whether it continues the previous shot can be changed
        const own = { phase: v.params.phase, cam: v.params.cam };
        const merged = template === v.template ? { ...v.params, ...params, ...own } : { hold: v.params.hold, ...params, ...own };
        const clean = parseFieldnotesParams(template, merged);
        next = assetFor({ width: p.settings.width, height: p.settings.height })({ template, params: clean, seconds, fps: asset.fps ?? 30, label: hit.clip.label ?? asset.name });
      } else if (templateInfo(v.template)) {
        if (layout && layout !== v.template) throw new Error("图表和包装卡片不能换版式，请删掉后重新插入");
        const clean = parseVisualParams(v.template, { ...v.params, ...params });
        next = await visualAsset({ template: v.template, params: clean, style: v.style }, { width: p.settings.width, height: p.settings.height }, p.settings.fps, seconds);
      } else throw new Error(`没有这个图形模板：${v.template}`);
      assets.push(next);
      ops.push({ type: "updateClip", clipId: id, patch: { assetId: next.id } });
    }
    const main = assets[shotPieces(p, clipId).indexOf(clipId)] ?? assets[0]!;
    return { ops: await withSync(p, [{ type: "addAssets", assets }, ...ops]), result: { assetId: main.id, template: main.visual!.template, params: main.visual!.params } };
  });
  return { version: r!.version, ...r!.result };
}

/**
 * Put a new 「现场手记」 shot on the scenes track over [start, start + duration) (µs), which must be free there.
 * A project without the 现场手记 tracks gets them, and its background and progress bar from then on.
 */
export async function addScene(services: Services, projectId: string, input: { layout: string; params: Record<string, unknown>; start: number; duration: number }, meta: Meta): Promise<{ version: number; clipId: string; template: string }> {
  const template = input.layout.startsWith("fn-") ? input.layout : `fn-${input.layout}`;
  if (!sceneType(template)) throw new Error(`没有这个现场手记版式：${input.layout}（可用：${FIELDNOTES_TEMPLATES.filter((t) => t.group === "scene").map((t) => t.id.slice(3)).join("、")}）`);
  const params = parseFieldnotesParams(template, input.params);
  const name = FIELDNOTES_TEMPLATES.find((t) => t.id === template)!.name.replace(/^现场手记·/, "");
  const clipId = `clp_fn_${nanoid(8)}`;
  const r = await change(services, projectId, meta, async (p) => {
    const end = input.start + input.duration;
    const busy = p.tracks.find((t) => t.id === TRACKS.scenes)?.clips.filter((c) => c.start < end && c.start + c.duration > input.start) ?? [];
    if (busy.length) throw new Error(`这段时间已经有画面（${busy.map((c) => `${c.id} ${c.label ?? ""}`.trim()).join("、")}）：先缩短或删掉它，或者用 edit_scene_graphic 改它`);
    const asset = assetFor({ width: p.settings.width, height: p.settings.height })({ template, params, seconds: input.duration / US, fps: 30, label: `新画面：${name}` });
    return { ops: await withSync(p, [...fieldnotesTrackOps(p), { type: "addAssets", assets: [asset] }, { type: "addClip", trackId: TRACKS.scenes, clip: { id: clipId, assetId: asset.id, start: input.start, duration: input.duration, label: `新画面：${name}` } }]), result: clipId };
  });
  return { version: r!.version, clipId, template };
}

const rendering = new Map<string, { job: string; again: boolean }>();

/** Render the project's missing graphics in a quiet background job; a later call while it runs queues one more pass. */
export function renderInBackground(services: Services, projectId: string): void {
  const running = rendering.get(projectId);
  if (running && services.jobs.get(running.job)?.status === "running") { running.again = true; return; }
  const job = services.jobs.start(projectId, "graphic", "现场手记：渲染画面", async (report) => {
    let total = 0;
    for (;;) {
      const p = await services.store.get(projectId);
      const n = pendingGraphics(p).length;
      if (!n) break;
      total += await renderPending(p, (done, all, label) => report(done / all, `渲染画面 ${done}/${all}：${label}`));
      const entry = rendering.get(projectId);
      if (!entry?.again) break;
      entry.again = false;
    }
    return { rendered: total };
  }, { quiet: true });
  rendering.set(projectId, { job: job.id, again: false });
}

export interface ExportResult { path: string; qa: QaReport; merged: string[]; rendered: number }

/**
 * Export a 「现场手记」 project: bring the layers up to date, render the graphics still missing (in parallel),
 * merge the many-clip tracks (see flatten.ts) and compose with renderProject. One export task (kind "render", kept on
 * disk like every export: cut off by a restart it says 「上次没做完，可以重试」).
 */
export function exportJob(services: Services, projectId: string, quality: "preview" | "final"): Job {
  return startRender(services, quality === "final" ? "分段并行导出成片" : "分段并行导出预览", { projectId, quality, way: "fieldnotes" }, `${projectId}:fieldnotes:${quality}`);
}

addRenderWay("fieldnotes", async (services, { projectId, quality }, report, _stop, exporting, noStopFromHere) => {
  report(0.01, "核对自动图层");
  await syncProject(services, projectId, { author: "system" });
  const p = await services.store.get(projectId);
  exporting(p.version);
  const rendered = await renderPending(p, (done, all, label) => report(0.02 + 0.28 * (done / all), `渲染画面 ${done}/${all}：${label}`));
  // code compositions: rendered in pieces by several processes, cached by page and time range
  const baked = await bakeCompositions(p, (done, all) => report(0.3 + 0.2 * (done / Math.max(1, all)), `渲染代码合成 ${done}/${all} 段`));
  report(0.5, "合并画面和人声");
  const { project: flat, merged } = await flattenForExport(baked);
  const out = await renderProject(flat, { quality, onProgress: (x, detail) => report(0.52 + 0.43 * x, detail ?? "正在合成") });
  noStopFromHere();
  report(0.96, "正在质检");
  const qa = await qaCheck(out.path, flat);
  return { path: out.path, qa, merged, rendered } satisfies ExportResult;
});
