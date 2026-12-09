import { PRODUCT } from "../core/product.ts";
import { constants, existsSync } from "node:fs";
import { playable } from "../core/playable.ts";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import type { Hono } from "hono";
import { nanoid } from "nanoid";
import { z } from "zod";
import { buildReport } from "../core/checkup/model.ts";
import { projectDuration } from "../core/model.ts";
import type { OpInput } from "../core/ops.ts";
import { exportBudgetMs } from "../core/render-budget.ts";
import { NotADraftError, deleteAicutDraft, exportDraft, jianyingStatus, listDrafts, readDraft } from "../jianying/draft.ts";
import type { Asset, Project } from "../core/model.ts";
import { JIANYING_APP, JIANYING_DRAFTS } from "./config.ts";
import { pickKeywordsJob, recommendCaptionsJob, translateCaptionsJob } from "./captions-ai.ts";
import { poster, probe } from "./media.ts";
import { run } from "./process.ts";
import { revealPath } from "./base/os.ts";
import { fileInside } from "./base/paths.ts";
import { deliverExport } from "./delivery.ts";
import type { ExportVideo } from "./encode.ts";
import { runCheckup } from "./checkup/index.ts";
import { startEffect } from "./enhance/tasks.ts";
import { visionCapabilities } from "./enhance/vision.ts";
import { qaCheck, renderProject } from "./render.ts";
import { readSettings, TOOL_WAIT_MS, type Job, type Jobs, type Services } from "./services.ts";
import { editorUrl, registerTool } from "./tools.ts";
import { defineKinds } from "./base/tasks/kinds.ts";
import { AppError, userText } from "./base/app-error.ts";
import { onThisComputer, requestPath } from "./base/request-path.ts";

const ProjectId = z.string();
const ExportVideoInput = z.object({
  resolution: z.union([z.literal(480), z.literal(720), z.literal(1080), z.literal(1440), z.literal(2160)]).optional(),
  fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(50), z.literal(60)]).optional(),
  codec: z.enum(["h264", "hevc"]).default("h264"),
  quality: z.enum(["low", "recommended", "high"]).default("recommended"),
  format: z.enum(["mp4", "mov"]).default("mp4"),
});

/** Exports in flight by project, quality and version: asking again joins the running one (same output file). */
const rendering = new Map<string, string>();

/** Most the 出片体检 adds to an export: the video is done by then, so a slow check gives up and the file still arrives. */
const CHECKUP_MS = 5 * 60_000;

/** Longest a tool call blocks before it hands back the running job: the in-app Codex agent allows 30 min (agent.ts). */

/** What an export task keeps on disk: which project, how, and which way of exporting (default: the project as it is). */
export interface RenderInput { projectId: string; quality: "preview" | "final"; video?: ExportVideo; way?: string; version?: number }
type Report = (progress: number, message?: string) => void;
/**
 * A way of exporting a project (field notes add theirs): the result is what the page and the AI get back. `exporting`
 * says which version of the project it exports, on the task (「导出成片 · 第 12 版」).
 */
export type RenderWay = (services: Services, input: RenderInput, report: Report, signal: AbortSignal, exporting: (version: number) => void, noStopFromHere: () => void) => Promise<unknown>;
const WAYS = new Map<string, RenderWay>();
export function addRenderWay(name: string, way: RenderWay): void { WAYS.set(name, way); }

/**
 * Exports are kept on disk: one cut off by a restart says 「上次没做完，可以重试」
 * and is not exported again by itself; a retry exports the project as it is then. Kind "render", as the pages know it.
 */
export function defineRenderKind(services: Services): void {
  defineKinds(services, "export.render", (runner) => runner.define<RenderInput, unknown>("render", {
    persist: true,
    onRestart: "interrupt",
    keepQueue: false,
    retry: true,
    run: (ctx) => {
      const way = WAYS.get(ctx.input.way ?? "project");
      if (!way) throw new AppError("errors.exportWayMissing", { way: String(ctx.input.way) });
      const base = ctx.input.way === "fieldnotes" ? `分段并行导出${ctx.input.quality === "final" ? "成片" : "预览"}` : ctx.input.quality === "final" ? "导出成片" : "导出预览";
      return way(services, ctx.input, (x, m) => ctx.report(x, m), ctx.signal, (version) => ctx.update({ label: `${base} · 第 ${version} 版` }), () => ctx.noStopFromHere());
    },
  }));
}

/**
 * The project as it was when an export was asked for, until its task starts: an edit made meanwhile is not in that
 * export (it makes the next request a new one). Used once, by the first run: any retry (after a restart too) exports
 * the project as it is when retried, and the task says which version that is.
 */
const asked = new Map<string, Project>();

/** Start an export task (or hand back the one already running for the same project, version and settings). */
export function startRender(services: Services, label: string, input: RenderInput, key: string): Job {
  defineRenderKind(services);
  const running = services.jobs.get(rendering.get(key) ?? "");
  if (running?.status === "running") return running;
  const view = services.jobs.runner.start<RenderInput>("render", { topic: input.projectId, label, input });
  rendering.set(key, view.id);
  return services.jobs.get(view.id)!;
}

/**
 * Export the project as it is now. The render may take exportBudgetMs of its length (caption frames included,
 * which otherwise stop at 30 minutes and fall back to plain subtitles) before it is stopped.
 */
export async function renderJob(services: Services, projectId: string, quality: "preview" | "final", video?: ExportVideo): Promise<Job & { budgetMs: number }> {
  const p = await services.store.get(projectId);
  const budgetMs = exportBudgetMs(projectDuration(p));
  // a final export without explicit settings uses the defaults from Settings › 导出与剪映
  const settings = video ?? (quality === "final" ? (await readSettings()).exportVideo : undefined);
  const key = `${projectId}:${quality}:${p.version}:${JSON.stringify(settings ?? {})}`;
  if (!rendering.has(key)) asked.set(key, p);
  const job = startRender(services, quality === "final" ? "导出成片" : "导出预览", { projectId, quality, version: p.version, ...(settings ? { video: settings } : {}) }, key);
  return { ...job, budgetMs };
}

/** the project as it is now: render, check, and (a final one) the 出片体检 and a copy in the user's export folder */
addRenderWay("project", async (services, { projectId, quality, video, version }, report, stop, exporting, noStopFromHere) => {
  const askedKey = `${projectId}:${quality}:${version}:${JSON.stringify(video ?? {})}`;
  const p = asked.get(askedKey) ?? (await services.store.get(projectId));
  asked.delete(askedKey);
  exporting(p.version);
  const budgetMs = exportBudgetMs(projectDuration(p));
  const key = `${projectId}:${quality}:${p.version}:${JSON.stringify(video ?? {})}`;
  try {
    const timeout = AbortSignal.timeout(budgetMs);
    const signal = AbortSignal.any([timeout, stop]);
    // video: resolution / fps / codec / 清晰度 / container (src/server/encode.ts), honoured by renderProject
    const options = { quality, signal, video, onProgress: (x: number, detail?: string) => report(x * 0.92, detail ?? "正在合成") } as Parameters<typeof renderProject>[1];
    const out = await renderProject(p, options).catch((e: unknown) => {
      if (timeout.aborted) throw new AppError("errors.exportTimedOut", { minutes: Math.ceil(budgetMs / 60_000) }, { status: 500 });
      throw e;
    });
    // the video is made: checking it and copying it out are not stopped halfway (a stop now would say 「正在停下」 and
    // then finish anyway)
    noStopFromHere();
    report(0.95, "正在质检");
    const qa = await qaCheck(out.path, p);
    if (quality !== "final") return { path: out.path, qa };
    report(0.96, "正在做出片体检");
    // the checks look at what was exported: switched-off clips are not there (core/playable.ts)
    const checkup = await runCheckup(playable(p), { file: out.path, signal: AbortSignal.timeout(CHECKUP_MS), onProgress: (x, detail) => report(0.96 + 0.03 * x, detail) })
      .catch((e: unknown) => buildReport([], [], [{ name: "出片体检", why: String(e).slice(0, 160), failed: true }]));
    // the finished video goes to the user's export folder (Downloads by default); the app keeps its own copy
    report(0.99, "正在保存到导出文件夹");
    const saved = await deliverExport(out.path);
    return { path: saved.path, qa, checkup, ...(saved.error ? { saveError: saved.error } : {}) };
  } finally {
    rendering.delete(key);
  }
});

/**
 * Wait up to `ms` for a job. A job that is still running at the end is returned as it stands (status "running",
 * with what to call next) instead of being reported as a failure; a finished one is returned with its result.
 */
export async function settle(jobs: Jobs, id: string, ms: number): Promise<Job & { next?: string }> {
  return jobs.settle(id, ms);
}

export async function exportJianying(services: Services, projectId: string, name?: string, mode: "auto" | "new" = "auto", onProgress?: (x: number, detail: string) => void) {
  const p = await services.store.get(projectId);
  const firstVisual = p.tracks.find((t) => t.kind === "video")?.clips[0];
  const asset = firstVisual?.assetId ? p.assets.find((a) => a.id === firstVisual.assetId) : undefined;
  const cover = asset && asset.kind !== "audio" ? await poster(asset).catch(() => undefined) : undefined;
  return exportDraft(p, { draftsRoot: JIANYING_DRAFTS, app: JIANYING_APP, name, cover, mode, onProgress });
}

const draftExports = new Map<string, string>();

/** what a 剪映 export keeps on disk */
interface DraftInput { projectId: string; name?: string; mode: "auto" | "new" }

/**
 * 导出剪映草稿 kept on disk like 导出成片: cut off by a restart it says
 * 「上次没做完，可以重试」 and is not exported again by itself; a retry exports the project as it is then. The draft is
 * written whole and moved into 剪映's folder at the end (src/jianying/draft.ts), so a cut-off one left nothing there.
 */
export function defineDraftKind(services: Services): void {
  defineKinds(services, "export.jianying", (runner) => runner.define<DraftInput, unknown>("jianying-export", {
    persist: true,
    onRestart: "interrupt",
    keepQueue: false,
    retry: true,
    run: async (ctx) => {
      const { projectId, name, mode } = ctx.input;
      try {
        return await exportJianying(services, projectId, name, mode, (x, m) => ctx.report(x, m));
      } finally {
        if (draftExports.get(projectId) === ctx.id) draftExports.delete(projectId);
      }
    },
  }));
}

/** A 剪映 export as a task, so the editor can show its progress; a second request joins the one running. */
export function jianyingJob(services: Services, projectId: string, name?: string, mode: "auto" | "new" = "auto"): Job {
  defineDraftKind(services);
  const running = services.jobs.get(draftExports.get(projectId) ?? "");
  if (running?.status === "running") return running;
  const view = services.jobs.runner.start<DraftInput>("jianying-export", { topic: projectId, label: mode === "new" ? "另存为新的剪映草稿" : "导出剪映草稿", input: { projectId, ...(name ? { name } : {}), mode } });
  draftExports.set(projectId, view.id);
  return services.jobs.get(view.id)!;
}

/** Is this draft one of 剪映's own, in its drafts folder? Those keep their files; others (云小组, picked by hand) may lose them. */
const inDraftsFolder = (folder: string) => dirname(resolve(folder)) === resolve(JIANYING_DRAFTS);

/**
 * The media a draft keeps in its own folder, copied into the project (a clone where the disk allows, so it costs no
 * space): 剪映 clears the cache a 云小组 draft lives in. Files elsewhere are the person's own and stay where they are.
 */
async function copyDraftMedia(assets: Asset[], folder: string, into: string): Promise<{ assets: Asset[]; copied: number }> {
  const root = `${resolve(folder)}/`;
  const used = new Set<string>();
  let copied = 0;
  const out: Asset[] = [];
  for (const a of assets) {
    if (!resolve(a.path).startsWith(root)) { out.push(a); continue; }
    await mkdir(into, { recursive: true });
    const stem = basename(a.path, extname(a.path));
    let name = basename(a.path);
    for (let n = 2; used.has(name); n++) name = `${stem}-${n}${extname(a.path)}`;
    used.add(name);
    await copyFile(a.path, join(into, name), constants.COPYFILE_FICLONE);
    copied++;
    out.push({ ...a, path: join(into, name) });
  }
  return { assets: out, copied };
}

/**
 * 剪映's 智能抠像 is made again with our own cut-out (enhance › background › remove), one job per video in the
 * background; the clips switch to the cut-out copies when each is done. What cannot be done is said.
 */
async function redoCutouts(services: Services, projectId: string, assetIds: string[]): Promise<string[]> {
  if (!assetIds.length) return [];
  if (!(await visionCapabilities())?.segment) return [`剪映里的智能抠像 ${assetIds.length} 个没有带过来：这台电脑做不了人像抠像（需要 macOS 14 或更新）`];
  const p = await services.store.get(projectId);
  let started = 0;
  for (const id of assetIds) {
    const clip = p.tracks.flatMap((t) => t.clips).find((c) => c.assetId === id);
    if (!clip) continue;
    startEffect(services, { projectId, clipId: clip.id, effect: "background", params: { mode: "remove" } }, { author: "system" }, "抠像（剪映里抠过的人像）");
    started++;
  }
  return started ? [`剪映里抠过像的 ${started} 段视频正在用本机抠像重新做，做完会自动换上`] : [];
}

export async function importJianying(services: Services, folder: string) {
  const d = await readDraft(folder);
  if (d.project) {
    const created = await services.store.create(`${d.project.name}（来自剪映）`, d.project.settings);
    const tracksOps: OpInput[] = [{ type: "addAssets", assets: d.project.assets }];
    for (const t of d.project.tracks) for (const c of t.clips) tracksOps.push({ type: "addClip", trackKind: t.kind, clip: { ...c, id: `${c.id}_${nanoid(4)}` } });
    for (const note of d.project.memory) tracksOps.push({ type: "remember", note });
    await services.store.edit(created.id, tracksOps, { author: "system", label: `从剪映导入：${d.name}` });
    return { projectId: created.id, warnings: d.warnings };
  }
  // 剪映 omits default fields (e.g. has_audio), so trust ffprobe for the real media facts
  d.assets = await Promise.all(d.assets.map(async (a) => {
    try {
      const real = await probe(a.path, a.role);
      return { ...a, hasAudio: real.hasAudio, width: real.width ?? a.width, height: real.height ?? a.height, fps: real.fps, duration: a.kind === "image" ? a.duration : real.duration };
    } catch {
      return a;
    }
  }));
  // 剪映's recorded lengths can run a few frames past what ffprobe measures: clamp instead of failing
  const byId = new Map(d.assets.map((a) => [a.id, a]));
  for (const t of d.tracks) {
    t.clips = t.clips.flatMap((c) => {
      const a = c.assetId ? byId.get(c.assetId) : undefined;
      if (!a || a.kind === "image") return [c];
      if (c.in >= a.duration - 10_000) return [];
      const maxDuration = Math.floor((a.duration - c.in) / c.speed);
      return [{ ...c, duration: Math.max(1, Math.min(c.duration, maxDuration)) }];
    });
  }
  const created = await services.store.create(`${d.name}（来自剪映）`, { width: d.width, height: d.height, fps: d.fps, ...(d.background ? { background: d.background } : {}) });
  let copied = 0;
  if (!inDraftsFolder(folder)) {
    try {
      ({ assets: d.assets, copied } = await copyDraftMedia(d.assets, folder, join(services.store.projectDir(created.id), "media")));
    } catch (e) {
      await services.store.remove(created.id);
      throw new AppError("errors.draftCopyFailed", { reason: userText(e) }, { status: 500, cause: e });
    }
  }
  const ops: OpInput[] = [{ type: "addAssets", assets: d.assets }];
  // caption lines from 剪映 carry their own style: lift the most common one to the project caption style
  // so caption templates can restyle them later
  const capClips = d.tracks.filter((t) => t.kind === "caption").flatMap((t) => t.clips);
  if (capClips.length) {
    const counts = new Map<string, number>();
    for (const c of capClips) { const k = JSON.stringify(c.style ?? {}); counts.set(k, (counts.get(k) ?? 0) + 1); }
    const common = JSON.parse([...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0]) as Record<string, unknown>;
    ops.push({ type: "setCaptionStyle", style: common });
    for (const t of d.tracks) if (t.kind === "caption") t.clips = t.clips.map(({ style: _s, ...c }) => c);
  }
  // reuse the project's default (empty) track of each kind first; extra tracks are added as needed. 剪映 draws a later
  // track over an earlier one, and our tracks are kept top first: each further picture track goes above the others
  const seenKinds = new Set<string>();
  let n = 0;
  // tracks added above the pictures (captions and texts go after the last of their kind) push the pictures down
  let addedAbove = 0;
  for (const t of d.tracks) {
    const first = !seenKinds.has(t.kind);
    seenKinds.add(t.kind);
    const defaultTrack = first ? created.tracks.find((x) => x.kind === t.kind) : undefined;
    let trackId = defaultTrack?.id;
    if (trackId) ops.push({ type: "updateTrack", trackId, patch: { name: t.name } });
    else {
      trackId = `trk_jy_${n++}`;
      const above = t.kind === "overlay" ? created.tracks.findIndex((x) => x.kind === "overlay") : -1;
      ops.push({ type: "addTrack", kind: t.kind, name: t.name, id: trackId, ...(above >= 0 ? { index: above + addedAbove } : {}) });
      if (t.kind === "caption" || t.kind === "text") addedAbove++;
    }
    for (const c of t.clips) ops.push({ type: "addClip", trackId, clip: c });
  }
  try {
    await services.store.edit(created.id, ops, { author: "system", label: `从剪映导入：${d.name}` });
  } catch (e) {
    await services.store.remove(created.id);
    throw e;
  }
  // transcribe speech so transcript editing works on imported drafts (existing captions are kept)
  const speech = d.assets.filter((a) => (a.kind === "video" && a.hasAudio) || (a.kind === "audio" && a.role === "voice"));
  if (speech.length) services.transcribeAssets(created.id, speech.map((a) => a.id));
  const warnings = [...d.warnings, ...(await redoCutouts(services, created.id, d.cutouts ?? []))];
  return { projectId: created.id, warnings, copied };
}

export function registerExportRoutes(app: Hono, services: Services): void {
  // before the runner looks at what the last run left (index.ts recovers after the routes are registered)
  defineRenderKind(services);
  defineDraftKind(services);
  app.post("/api/projects/:id/render", async (c) => {
    const body = z.object({ quality: z.enum(["preview", "final"]).default("final"), video: ExportVideoInput.optional() }).parse(await c.req.json().catch(() => ({})));
    return c.json(await renderJob(services, c.req.param("id"), body.quality, body.video));
  });
  app.post("/api/projects/:id/jianying", async (c) => {
    const body = z.object({ name: z.string().optional(), mode: z.enum(["auto", "new"]).default("auto") }).parse(await c.req.json().catch(() => ({})));
    return c.json(jianyingJob(services, c.req.param("id"), body.name, body.mode));
  });
  app.get("/api/jianying/status", async (c) => c.json(await jianyingStatus(JIANYING_APP, JIANYING_DRAFTS)));
  app.get("/api/jianying/drafts", async (c) => c.json({ root: JIANYING_DRAFTS, available: existsSync(JIANYING_DRAFTS), drafts: await listDrafts(JIANYING_DRAFTS) }));
  app.post("/api/projects/:id/captions/translate", async (c) => {
    const body = z.object({ lang: z.string().min(2).max(10), onlyMissing: z.boolean().default(true) }).parse(await c.req.json());
    return c.json(translateCaptionsJob(services, c.req.param("id"), body.lang, body.onlyMissing));
  });
  app.post("/api/projects/:id/captions/keywords", (c) => c.json(pickKeywordsJob(services, c.req.param("id"))));
  app.post("/api/projects/:id/captions/recommend", (c) => c.json(recommendCaptionsJob(services, c.req.param("id"))));
  app.post("/api/jianying/delete", async (c) => {
    const body = z.object({ folder: z.string() }).parse(await c.req.json());
    await deleteAicutDraft(JIANYING_DRAFTS, body.folder);
    return c.json({ ok: true });
  });
  app.post("/api/jianying/import", async (c) => {
    const body = z.object({ folder: requestPath(z.string()) }).parse(await c.req.json());
    try {
      return c.json(await importJianying(services, body.folder));
    } catch (e) {
      if (e instanceof NotADraftError) return c.json({ error: e.message }, 400);
      throw e;
    }
  });
  /** A listed draft's cover (only covers of drafts in 剪映's drafts folder, its 云小组 ones included). */
  app.get("/api/jianying/cover", async (c) => {
    // the drafts folder is checked before the disk is touched (base/paths.ts fileInside)
    const file = fileInside(JIANYING_DRAFTS, resolve(c.req.query("folder") ?? ""), ["draft_cover.jpg", "cover.png"]);
    if (!file) throw new AppError("errors.noCover", { status: 404 });
    return c.body(await readFile(file), 200, { "content-type": file.endsWith(".png") ? "image/png" : "image/jpeg", "cache-control": "max-age=60" });
  });
  app.post("/api/reveal", async (c) => {
    const body = z.object({ path: z.string() }).parse(await c.req.json());
    // a share on another computer is not looked at (base/request-path.ts): missing, like a file that is not there
    if (!onThisComputer(body.path) || !existsSync(body.path)) throw new AppError("errors.fileMissing", { status: 404 });
    await revealPath(body.path, { macOpen: "open" });
    return c.json({ ok: true });
  });
  app.post("/api/open-jianying", async (c) => {
    await run("open", ["-a", JIANYING_APP]);
    return c.json({ ok: true });
  });
}

registerTool({
  name: "render_video",
  title: "导出视频",
  description: "Only when the user asks for the exported video (导出 / 出片 / 给我成片): never on your own at the end of an edit, in 一镜到底 too — the user exports from the editor. To check your own work use look_at_video or make_sample. Render the timeline to MP4 (quality final=1080p full quality, preview=half size fast) and run delivery QA (duration, size, loudness, black frames) and, for a final export, result.checkup (same as check_video, plus frozen picture). Waits until done (up to 25 min per call) and returns the job with result.path and result.qa. Long videos take longer (a 23-minute vertical video with dense graphics ≈ 40 min): the export keeps going, and when it is still running at the end of the wait — or right away with wait=false — the call returns status \"running\" with the job id (not a failure); call wait_job with it to keep waiting. Calling render_video again for an unchanged project joins the export already running instead of starting a second one.",
  input: z.object({
    projectId: ProjectId, quality: z.enum(["preview", "final"]).default("final"), wait: z.boolean().default(true).describe("false = return the job id at once"),
    video: ExportVideoInput.optional().describe("export settings like 剪映's: resolution = short side (480/720/1080/1440/2160), fps, codec h264|hevc, quality low|recommended|high (bitrate), format mp4|mov. Omit to use the user's defaults from the settings; only set what the user asked for."),
  }),
  handler: async (ctx, i) => {
    const job = await renderJob(ctx.services, i.projectId, i.quality, i.video);
    // the export stops itself after its budget (QA of a long file takes a few minutes more); a call never blocks
    // past what the agents' tool timeouts allow
    return settle(ctx.services.jobs, job.id, i.wait ? Math.min(job.budgetMs + 10 * 60_000, TOOL_WAIT_MS) : 0);
  },
});

registerTool({
  name: "wait_job",
  title: "等待任务",
  description: "Wait for a background job (export, transcription, AI sound or graphic …) by id, up to `timeout` seconds (max 1500). Returns the job: status running|done|error, progress 0–1, message (what it is doing now) and, when done, its result. Still running at the end of the wait = not a failure: call again.",
  input: z.object({ jobId: z.string(), timeout: z.number().min(0).max(TOOL_WAIT_MS / 1000).default(600) }),
  handler: async (ctx, i) => {
    if (!ctx.services.jobs.get(i.jobId)) throw new AppError("errors.jobMissing", { status: 404 });
    return settle(ctx.services.jobs, i.jobId, i.timeout * 1000);
  },
});

registerTool({
  name: "export_jianying",
  title: "导出剪映草稿",
  description: "Export the timeline as an editable 剪映 (JianyingPro) draft: main video, overlays, captions/text (editable), voice, music, sfx with volume/speed/fades. Re-exporting a project updates its previous draft in place when 剪映 is closed and that draft was not edited in 剪映; otherwise a new draft is created (mode=new forces a new one). Other drafts are never modified. Runs as a job the editor shows; returns the job with result { folder, name, registered, updated, notes } (still running after the wait = call wait_job).",
  input: z.object({ projectId: ProjectId, name: z.string().optional(), mode: z.enum(["auto", "new"]).default("auto") }),
  handler: async (ctx, i) => {
    const job = jianyingJob(ctx.services, i.projectId, i.name, i.mode);
    const done = await settle(ctx.services.jobs, job.id, TOOL_WAIT_MS);
    if (done.status === "error") throw new Error(done.message ?? "导出剪映草稿失败");
    return done;
  },
});

registerTool({
  name: "list_jianying_drafts",
  title: "查看剪映草稿",
  description: "List local 剪映 drafts, those opened from a 剪映 云小组 (team space) included (cloud: true). Encrypted 11.x drafts are readable through the local 剪映 codec when 剪映 is installed.",
  input: z.object({}),
  handler: async () => (await listDrafts(JIANYING_DRAFTS)).map((d) => ({ name: d.name, folder: d.folder, duration: d.duration / 1e6, readable: d.readable, fromAicut: d.fromAicut })),
});

registerTool({
  name: "import_jianying_draft",
  title: "导入剪映草稿",
  description: `Import a copy of a 剪映 draft folder as a new ${PRODUCT.name} project (the original draft stays untouched): video, picture-in-picture, captions/text, audio with timing, volume and speed. Any draft folder works, a 云小组 one or one elsewhere: its media is copied into the project, as 剪映 may clear those folders. Speech is re-transcribed for transcript editing. Returns the new projectId and editor URL, and in warnings what did not come over (text templates, 花字, stickers, transitions, animations).`,
  input: z.object({ folder: requestPath(z.string()) }),
  handler: async (ctx, i) => {
    const r = await importJianying(ctx.services, i.folder);
    return { ...r, editorUrl: editorUrl(r.projectId, ctx.surface) };
  },
});
