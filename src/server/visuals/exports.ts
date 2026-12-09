import { constants } from "node:fs";
import { copyFile, mkdir, rm, rmdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Project } from "../../core/model.ts";
import { FORMATS_TASK, formatById, formatTag, masterFormatId, projectFormats, projectForFormat } from "../../core/visuals/formats.ts";
import { exportDraft, type ExportResult } from "../../jianying/draft.ts";
import { EXPORTS_DIR, JIANYING_APP, JIANYING_DRAFTS } from "../config.ts";
import { deliverExport, deliverFolder } from "../delivery.ts";
import { poster } from "../media.ts";
import { qaCheck, renderProject, type QaReport } from "../render.ts";
import { defineKinds } from "../base/tasks/kinds.ts";
import type { Job, Services } from "../services.ts";
import { renderVariantGraphics } from "./assets.ts";
import { AppError } from "../base/app-error.ts";

/** Exports of every size version: one MP4 per format, or one 剪映 draft per format. */

const safe = (s: string) => s.replace(/[/\\:*?"<>|]/g, "_");

/** The project laid out for a format, with its parameterised graphics rendered for that size. */
export async function exportableVariant(p: Project, id: string, onGraphic?: (done: number, total: number) => void): Promise<Project> {
  const v = projectForFormat(p, id);
  return renderVariantGraphics(v, onGraphic);
}

export interface FormatRender {
  format: string;
  /** the render in the app's own exports folder */
  path: string;
  qa: QaReport;
  width: number;
  height: number;
  /** where the user finds it: the copy in their export folder (Settings › 导出与剪映) */
  delivered?: string;
}

export interface Delivery { folder?: string; deliverError?: string }

/**
 * Finished size versions go to the user's export folder: one size as its file, several as one folder
 * (「<name>-多尺寸-v<version>」) so a batch stays together. Clones on a Mac, so no extra disk space.
 */
export async function deliverFormats(p: Project, results: FormatRender[]): Promise<{ results: FormatRender[] } & Delivery> {
  if (!results.length) return { results };
  if (results.length === 1) {
    const d = await deliverExport(results[0]!.path);
    return { results: [{ ...results[0]!, delivered: d.path }], ...(d.error ? { deliverError: d.error } : {}) };
  }
  const staging = join(EXPORTS_DIR, p.id, ".deliver", `${safe(p.name)}-多尺寸-v${p.version}`);
  try {
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });
    for (const r of results) await copyFile(r.path, join(staging, basename(r.path)), constants.COPYFILE_FICLONE);
    const d = await deliverFolder(staging);
    const placed = d.error ? results : results.map((r) => ({ ...r, delivered: join(d.path, basename(r.path)) }));
    return { results: placed, ...(d.error ? { deliverError: d.error } : { folder: d.path }) };
  } catch (e) {
    return { results, deliverError: `没能放进导出文件夹：${e instanceof Error ? e.message : String(e)}` };
  } finally {
    await rm(staging, { recursive: true, force: true });
    await rmdir(dirname(staging)).catch(() => {}); // only when nothing else is being delivered
  }
}

/**
 * 导出全部尺寸 as a task of its own on the shared runner: on the project's topic, kept
 * on disk, a cut-off one says 「上次没做完，可以重试」 after a restart, can be stopped (the render sees the signal), and
 * the same export asked again while it runs hands back that one; once every size is rendered and checked it is put
 * in the user's export folder without stopping halfway. The editor's 输出版本, 包装台 and the AI tool
 * render_formats all start it here. Nothing paid.
 */
export const FORMATS_KIND = FORMATS_TASK;

interface FormatsInput { projectId: string; formats?: string[]; quality: "preview" | "final" }

export const defineFormatsTask = (services: Services) => defineKinds(services, FORMATS_KIND, (runner) => {
  runner.define<FormatsInput, unknown>(FORMATS_KIND, {
    persist: true,
    onRestart: "interrupt",
    retry: true,
    dedupe: (i) => `${i.projectId}|${(i.formats ?? []).join(",")}|${i.quality}`,
    run: (ctx) => renderFormats(services, ctx.input, ctx.signal, (x, m) => ctx.report(x, m), () => ctx.noStopFromHere()),
  });
});

async function renderFormats(services: Services, input: FormatsInput, signal: AbortSignal, report: (progress: number, message?: string) => void, noStop: () => void) {
  const { quality } = input;
  const p = await services.store.get(input.projectId);
  const list = (input.formats?.length ? input.formats : projectFormats(p.settings)).filter((f) => formatById(f));
  if (!list.length) throw new AppError("errors.visualsNoSizes");
  const results: FormatRender[] = [];
  for (const [i, id] of list.entries()) {
    signal.throwIfAborted();
    const part = (x: number) => report((i + x) / list.length, `${id}（${i + 1}/${list.length}）`);
    part(0);
    const v = await exportableVariant(p, id, (d, n) => part(0.15 * (d / n)));
    const output = join(EXPORTS_DIR, p.id, `${safe(p.name)}-${quality === "final" ? "成片" : "预览"}-${formatTag(id)}-v${p.version}.mp4`);
    const out = await renderProject(v, { quality, output, signal, onProgress: (x) => part(0.15 + 0.8 * x) });
    const qa = await qaCheck(out.path, v);
    results.push({ format: id, path: out.path, qa, width: v.settings.width, height: v.settings.height });
  }
  // finished and checked: into the user's export folder (previews stay in the app)
  if (quality !== "final") return { results };
  // rendered and checked: putting them in the user's folder is not stopped halfway
  noStop();
  report(0.99, "放进导出文件夹");
  return deliverFormats(p, results);
}

/** Start (or hand back the one running) export of every size; the old job shape, which the routes and the tool return. */
export function renderFormatsJob(services: Services, projectId: string, formats?: string[], quality: "preview" | "final" = "final"): Job {
  const label = formats?.length === 1 ? `导出 ${formats[0]} 版本` : "导出全部尺寸";
  const v = defineFormatsTask(services).start(FORMATS_KIND, { topic: projectId, label, input: { projectId, ...(formats?.length ? { formats } : {}), quality } });
  return services.jobs.get(v.id) ?? { id: v.id, projectId, kind: FORMATS_KIND as Job["kind"], label, status: "running", progress: 0 };
}

/** One 剪映 draft per format: "<name>" for the main version, "<name> · 9x16" for the others. */
export async function exportJianyingFormats(services: Services, projectId: string, formats?: string[]): Promise<Array<ExportResult & { format: string }>> {
  const p = await services.store.get(projectId);
  const master = masterFormatId(p.settings);
  const list = (formats?.length ? formats : projectFormats(p.settings)).filter((f) => formatById(f));
  const firstVisual = p.tracks.find((t) => t.kind === "video")?.clips[0];
  const asset = firstVisual?.assetId ? p.assets.find((a) => a.id === firstVisual.assetId) : undefined;
  const cover = asset && asset.kind !== "audio" ? await poster(asset).catch(() => undefined) : undefined;
  const out: Array<ExportResult & { format: string }> = [];
  for (const id of list) {
    const v = await exportableVariant(p, id);
    const r = await exportDraft(v, { draftsRoot: JIANYING_DRAFTS, app: JIANYING_APP, name: id === master ? p.name : `${p.name} · ${formatTag(id)}`, cover, format: id === master ? undefined : id });
    out.push({ ...r, format: id });
  }
  return out;
}
