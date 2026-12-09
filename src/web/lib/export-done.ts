import { t } from "../../core/i18n/index.ts";
import { FORMATS_TASK } from "../../core/visuals/formats.ts";
import { deliveryLine, type FormatsDone } from "../preview/visualsApi.ts";

/**
 * What the top bar says once when an export has finished (TopBar.tsx), from the task's result as the server gives it.
 * Results are read defensively: a size without `qa`, a task of kind "render" that is not a file export (the
 * storyboard's 合成 is one: seconds and shots), or no result at all give no note instead of a throw — a throw here
 * took the whole editor down to the error page (2026-11-13, S2).
 */
export interface DoneNote {
  tone: "ok" | "info" | "error";
  text: string;
  /** the file or folder 「在 Finder 中显示」 opens */
  reveal?: string;
}

interface Check { name: string; ok: boolean; detail: string }
interface Qa { checks?: Check[] }
interface OneExport { path?: unknown; qa?: Qa; checkup?: { must?: Array<{ title: string; detail: string }>; skipped?: Array<{ name: string; why: string; failed?: boolean }> } | null }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const failed = (qa: Qa | undefined) => (qa?.checks ?? []).filter((c) => !c.ok);

/** one exported video (kind "render" with a file): as the top bar always said it */
function oneVideo(r: OneExport): DoneNote | null {
  if (typeof r.path !== "string") return null;
  const bad = [
    ...failed(r.qa).map((c) => ({ title: c.name, detail: c.detail })),
    ...(r.checkup?.must ?? []),
    ...(r.checkup?.skipped ?? []).filter((x) => x.failed).map((x) => ({ title: t("editor.export.doneUnchecked", { name: x.name }), detail: x.why })),
  ];
  return bad.length
    ? { tone: "info", text: t("editor.export.doneNotes", { notes: bad.map((c) => `${c.title} ${c.detail}`) }), reveal: r.path }
    : { tone: "ok", text: t("editor.export.doneAllPass"), reveal: r.path };
}

/** every size of the edit (visuals.formats): how many, the checks to look at by size, where they were put */
function everySize(d: FormatsDone): DoneNote | null {
  if (!Array.isArray(d.results) || !d.results.length) return null;
  const n = d.results.length;
  const line = deliveryLine(d);
  if (line.error) return { tone: "error", text: t("editor.export.sizesError", { n, text: line.text, error: line.error }), reveal: d.results[0]!.path };
  const bad = d.results.flatMap((r) => failed(r.qa).map((c) => `${r.format} ${c.name} ${c.detail}`));
  return bad.length
    ? { tone: "info", text: t("editor.export.sizesNotes", { n, notes: bad, where: line.text }), reveal: line.reveal ?? d.results[0]!.path }
    : { tone: "ok", text: t("editor.export.sizesAllPass", { n, where: line.text }), reveal: line.reveal ?? d.results[0]!.path };
}

/** The note for a finished task, or null when it is not an export the top bar announces. */
export function exportDoneNote(job: { kind: string; result?: unknown }): DoneNote | null {
  if (!isObject(job.result)) return null;
  if (job.kind === "render") return oneVideo(job.result as OneExport);
  if (job.kind === FORMATS_TASK) return everySize(job.result as unknown as FormatsDone);
  return null;
}
