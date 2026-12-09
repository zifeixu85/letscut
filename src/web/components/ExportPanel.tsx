import { useEffect, useState } from "react";
import { t } from "../../core/i18n/index.ts";
import { clockOf, FOUND_ON_FILE, type CheckupReport, type Finding } from "../../core/checkup/model.ts";
import type { ExportVideo } from "../../core/export-video.ts";
import { api, type Job } from "../lib/api.ts";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { I } from "./icons.tsx";
import { ProgressLine } from "./ProgressLine.tsx";

interface DraftResult { folder: string; name: string; registered: boolean; updated: boolean; notes: string[] }
interface RenderResult { path: string; qa: { ok: boolean; checks: Array<{ name: string; ok: boolean; detail: string }> }; checkup?: CheckupReport | null; saveError?: string }

const clock = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

/** Start an export from the editor and show it in the export panel. */
export async function startExport(projectId: string, what: "final" | "preview" | "draft" | "draft-new", video?: ExportVideo): Promise<void> {
  const st = useEditor.getState();
  try {
    const job = what === "draft" || what === "draft-new" ? await api.jianyingExport(projectId, undefined, what === "draft-new" ? "new" : "auto") : await api.render(projectId, what, video);
    useEditor.setState({ jobs: { ...useEditor.getState().jobs, [job.id]: useEditor.getState().jobs[job.id] ?? job } });
    st.watchExport(job.id, () => startExport(projectId, what, video));
  } catch (e) {
    st.toast({ tone: "error", text: errText(e) });
  }
}

function ExportCard({ job, startedAt, retry, onClose }: { job: Job; startedAt: number; retry?: () => void; onClose: () => void }) {
  const [now, setNow] = useState(Date.now());
  const running = job.status === "running";
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [running]);
  const draft = job.kind === "jianying-export";
  const pct = Math.round(job.progress * 100);

  return (
    <section className={`export-card ${job.status}`} aria-live="polite" aria-label={job.label}>
      <header>
        {draft ? <I.jianying size={15} /> : <I.film size={15} />}
        <b>{job.label}</b>
        {running && <em>{pct}%</em>}
        <button className="icon-btn ghost" aria-label={running ? t("editor.export.collapseAria") : t("common.close")} title={running ? t("editor.export.collapseTip") : t("common.close")} onClick={onClose}><I.close size={13} /></button>
      </header>
      {running && (
        <>
          <ProgressLine value={job.progress} label={job.label} className="export-line" />
          <p className="export-step"><i className="spin" />{job.message ?? t("editor.export.preparing")}<span>{t("editor.export.elapsed", { time: clock(now - startedAt) })}</span></p>
        </>
      )}
      {job.status === "done" && draft && <DraftDone r={job.result as DraftResult} />}
      {job.status === "done" && !draft && <RenderDone r={job.result as RenderResult} projectId={job.projectId} />}
      {job.status === "error" && (
        <>
          <p className="export-error"><b>!</b>{job.message ?? t("editor.export.failed")}</p>
          {retry && <div className="export-actions"><button className="btn sm" onClick={retry}><I.redo size={13} />{t("editor.export.tryAgain")}</button></div>}
        </>
      )}
    </section>
  );
}

function DraftDone({ r }: { r: DraftResult }) {
  const notes = r.notes.filter((n) => !n.startsWith("已更新"));
  return (
    <>
      <p className="export-ok"><I.check size={14} />{r.updated ? t("editor.export.draft.updated", { name: r.name }) : t("editor.export.draft.created", { name: r.name })}</p>
      <p className="export-sub">{r.registered ? t("editor.export.draft.registered") : t("editor.export.draft.pending")}</p>
      {notes.length > 0 && <ul className="export-notes">{notes.map((n) => <li key={n}>{n}</li>)}</ul>}
      <div className="export-actions">
        <button className="btn sm primary" onClick={() => void api.openJianying()}><I.jianying size={13} />{t("home.openEditorApp")}</button>
        <button className="btn sm ghost" onClick={() => void api.reveal(r.folder)}><I.folder size={13} />{t("home.reveal")}</button>
      </div>
    </>
  );
}

/** Problems the user has already been shown, by project: nothing is said twice. */
const seen = new Map<string, Set<string>>();
const seenKey = (f: Finding) => `${f.kind}|${f.detail}`;

export function noteSeen(projectId: string, findings: readonly Finding[]): void {
  seen.set(projectId, new Set([...(seen.get(projectId) ?? []), ...findings.map(seenKey)]));
}

/**
 * What is still news when an export ends: what must be fixed and was not shown before, and what only the finished
 * file can show. Suggestions were offered in the export window (都已经导出了，你告诉我这么多问题).
 */
function newsOf(projectId: string, r: RenderResult): Finding[] {
  const known = seen.get(projectId) ?? new Set<string>();
  const late = (r.checkup?.suggest ?? []).filter((f) => FOUND_ON_FILE.includes(f.kind));
  const news = [...(r.checkup?.must ?? []), ...late].filter((f) => !known.has(seenKey(f)));
  noteSeen(projectId, news);
  return news;
}

function RenderDone({ r, projectId }: { r: RenderResult; projectId: string }) {
  const bad = r.qa.checks.filter((c) => !c.ok);
  const seek = useEditor((s) => s.seek);
  const [news] = useState(() => newsOf(projectId, r));
  return (
    <>
      <p className="export-ok"><I.check size={14} />{t("editor.export.done")}</p>
      {(bad.length > 0 || news.length > 0) && (
        <ul className="export-notes">
          {bad.map((c) => <li key={c.name}>{t("editor.export.noteLine", { name: c.name, detail: c.detail })}</li>)}
          {news.map((f) => (
            <li key={f.kind}>
              {t("editor.export.noteLine", { name: f.title, detail: f.detail })}
              {f.times.slice(0, 3).map((at) => <button key={at} className="chip link" onClick={() => seek(Math.round(at * 1e6))} title={t("editor.export.jumpHere")}>{clockOf(at)}</button>)}
            </li>
          ))}
        </ul>
      )}
      <p className="export-sub" title={r.path}>{r.saveError ?? t("editor.export.savedTo", { path: r.path.replace(/^\/Users\/[^/]+/, "~") })}</p>
      <div className="export-actions">
        <button className="btn sm primary" onClick={() => void api.reveal(r.path)}><I.folder size={13} />{t("home.reveal")}</button>
      </div>
    </>
  );
}

/** Exports started in this window: progress while they run, then the result (open 剪映, show in Finder). */
export function ExportPanel() {
  const watched = useEditor((s) => s.exportWatch);
  const jobs = useEditor((s) => s.jobs);
  const unwatch = useEditor((s) => s.unwatchExport);
  const shown = watched.map((w) => ({ ...w, job: jobs[w.id] })).filter((w): w is typeof w & { job: Job } => Boolean(w.job));
  if (!shown.length) return null;
  return (
    <div className="export-panel">
      {shown.map((w) => <ExportCard key={w.id} job={w.job} startedAt={w.at} retry={w.retry && (() => { unwatch(w.id); void w.retry!(); })} onClose={() => unwatch(w.id)} />)}
    </div>
  );
}
