import { useEffect, useState } from "react";
import { t } from "../../core/i18n/index.ts";
import { clockOf, type CheckupReport, type Finding } from "../../core/checkup/model.ts";
import { raiseCaptions } from "../../core/safe-area.ts";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import "./export-check.css";

interface CheckJob { status: string; result?: CheckupReport; message?: string }

async function runCheck(projectId: string, signal: AbortSignal): Promise<CheckupReport> {
  const r = await fetch("/api/tools/check_video", {
    method: "POST", signal,
    headers: { "x-aicut-client": "1", "x-aicut-author": "user", "x-aicut-surface": "app", "content-type": "application/json" },
    body: JSON.stringify({ projectId }),
  });
  const data = (await r.json().catch(() => ({}))) as { ok?: boolean; result?: CheckJob; error?: string };
  if (!data.ok || !data.result?.result) throw new Error(data.error ?? data.result?.message ?? t("editor.export.check.incomplete"));
  return data.result.result;
}

/** One problem: what it is, where, and what can be done about it here. */
function Item({ f, onSeek, onIgnore, onFix }: { f: Finding; onSeek: (t: number) => void; onIgnore?: () => void; onFix?: () => void }) {
  return (
    <li>
      <span className="xc-title">{f.title}</span>
      {f.detail && <span className="xc-detail">{f.detail}</span>}
      <div className="xc-acts">
        {!f.fix && f.times.slice(0, 3).map((at) => <button key={at} className="chip link" title={t("editor.export.jumpHere")} onClick={() => onSeek(at)}>{clockOf(at)}</button>)}
        {onIgnore && <button className="btn sm ghost" onClick={onIgnore}>{t("editor.export.check.dismiss")}</button>}
        {onFix && <button className="btn sm" onClick={onFix}>{t("editor.export.check.raiseCaptions")}</button>}
      </div>
    </li>
  );
}

/**
 * 导出前的出片体检: starts when the export window opens and never holds the export up. A suggestion can be fixed
 * or set aside for this project; what must be fixed shows here, and the export button then says 「仍然导出」.
 */
export function ExportCheck({ onReport, onLeave }: { onReport: (r: CheckupReport | null) => void; onLeave: () => void }) {
  const project = useEditor((s) => s.project)!;
  const edit = useEditor((s) => s.edit);
  const seek = useEditor((s) => s.seek);
  const toast = useEditor((s) => s.toast);
  const [report, setReport] = useState<CheckupReport | null>(null);
  const [failed, setFailed] = useState(false);
  const [raised, setRaised] = useState(false);

  useEffect(() => {
    const stop = new AbortController();
    setFailed(false);
    runCheck(project.id, stop.signal).then((r) => { setReport(r); onReport(r); }).catch(() => { if (!stop.signal.aborted) setFailed(true); });
    return () => stop.abort();
  }, [project.id, project.version, onReport]); // an edit made here (抬高字幕, 不用管) is a new version: look again

  const drop = (f: Finding) => {
    const next = report && { ...report, suggest: report.suggest.filter((x) => x !== f) };
    setReport(next);
    onReport(next);
  };
  const ignore = (f: Finding) => {
    drop(f);
    const ignored = [...new Set([...(project.settings.checkupIgnored ?? []), f.kind])];
    void edit([{ type: "updateSettings", patch: { checkupIgnored: ignored } }], t("editor.export.check.ignoreEdit", { title: f.title })).catch((e: unknown) => toast({ tone: "error", text: errText(e) }));
  };
  const fix = (f: Finding) => {
    drop(f);
    setRaised(true);
    void edit(raiseCaptions(project), t("editor.export.check.raiseCaptions")).catch((e: unknown) => toast({ tone: "error", text: errText(e) }));
  };
  const jump = (t: number) => { seek(Math.round(t * 1e6)); onLeave(); };

  if (failed) return null; // the export does not need this; it checks again when it finishes
  if (!report) return <p className="xc-note">{t("editor.export.check.running")}</p>;
  const unchecked = report.skipped.filter((x) => x.failed);
  const count = report.must.length + report.suggest.length;
  return (
    <div className="xc">
      {report.must.length > 0 && (
        <section className="xc-group must">
          <b>{t("editor.export.check.must", { n: report.must.length })}</b>
          <ul>{report.must.map((f) => <Item key={f.kind} f={f} onSeek={jump} />)}</ul>
        </section>
      )}
      {report.suggest.length > 0 && (
        <section className="xc-group">
          <b>{t("editor.export.check.suggest", { n: report.suggest.length })}</b>
          <ul>{[...report.suggest].sort((a, b) => Number(Boolean(b.fix)) - Number(Boolean(a.fix))).map((f) => <Item key={f.kind} f={f} onSeek={jump} onIgnore={() => ignore(f)} onFix={f.fix ? () => fix(f) : undefined} />)}</ul>
          <small>{t("editor.export.check.dismissHint")}</small>
        </section>
      )}
      {count === 0 && <p className="xc-note">{raised ? t("editor.export.check.raised") : t("editor.export.check.clear")}</p>}
      {unchecked.length > 0 && <p className="xc-note">{t("editor.export.check.unchecked", { names: unchecked.map((x) => x.name) })}</p>}
    </div>
  );
}
