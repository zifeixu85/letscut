import { useState } from "react";
import type { OutputFormat } from "../../core/model.ts";
import { FORMATS, defaultCaptionY, formatSize, masterFormatId, type FormatInfo } from "../../core/visuals/formats.ts";
import { api, type Job } from "../lib/api.ts";
import { useEditor } from "../lib/store.ts";
import { V } from "./vicons.tsx";
import { useVisual } from "./visualState.ts";
import { deliveryLine, visualsApi, type FormatsDone } from "./visualsApi.ts";
import { t as tr } from "../../core/i18n/index.ts";

/**
 * Size versions of one edit: pick the extra formats, how the footage fills each (crop around the speaker or
 * blur fill), where captions sit, then export every size (MP4 or one 剪映 draft each). Used in the preview's
 * size menu and in the editor's canvas menu.
 */

export function FormatShape({ f, size = 18 }: { f: Pick<FormatInfo, "w" | "h">; size?: number }) {
  const w = f.w >= f.h ? size : (size * f.w) / f.h;
  const h = f.w >= f.h ? (size * f.h) / f.w : size;
  return <i className="vz-shape" style={{ width: w, height: h }} aria-hidden="true" />;
}

function useJob(id: string | null): Job | undefined {
  return useEditor((s) => (id ? s.jobs[id] : undefined));
}

export function OutputVersions({ projectId, onPreview }: { projectId: string; onPreview?: (format: string | null) => void }) {
  const project = useEditor((s) => (s.project?.id === projectId ? s.project : null));
  const edit = useEditor((s) => s.edit);
  const toast = useEditor((s) => s.toast);
  const setFormat = useVisual((s) => s.setFormat);
  const previewing = useVisual((s) => (s.projectId === projectId ? s.format : null));
  const [renderId, setRenderId] = useState<string | null>(null);
  const [reframeId, setReframeId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<"running" | Array<{ format: string; name: string }> | null>(null);
  const render = useJob(renderId);
  const reframe = useJob(reframeId);
  if (!project) return <div className="vz-empty">{tr("editor.output.empty")}</div>;
  const master = masterFormatId(project.settings);
  const extra = project.settings.formats ?? [];
  const short = Math.min(project.settings.width, project.settings.height);
  const hasFocus = project.tracks.some((t) => t.kind === "video" && t.clips.some((c) => c.focus));

  const save = (formats: OutputFormat[], label: string) => void edit([{ type: "updateSettings", patch: { formats } }], label);
  const toggle = (id: string) => {
    const on = extra.some((f) => f.id === id);
    save(on ? extra.filter((f) => f.id !== id) : [...extra, { id }], on ? tr("editor.output.removeVersion", { id }) : tr("editor.output.addVersion", { id }));
    if (on && previewing === id) setFormat(projectId, null);
  };
  const patch = (id: string, p: Partial<OutputFormat>, label: string) => save(extra.map((f) => (f.id === id ? { ...f, ...p } : f)), label);
  const preview = (id: string | null) => { setFormat(projectId, id === master ? null : id); onPreview?.(id); };
  const done = render?.status === "done" ? (render.result as FormatsDone | undefined) : undefined;
  const results = done?.results ?? [];
  const line = done ? deliveryLine(done) : null;

  return (
    <div className="vz-versions">
      <p className="vz-lead">{tr("editor.output.lead")}</p>
      <ul className="vz-format-list">
        {FORMATS.map((f) => {
          const isMaster = f.id === master;
          const fmt = extra.find((x) => x.id === f.id);
          const on = isMaster || Boolean(fmt);
          const size = formatSize(f.id, short);
          return (
            <li key={f.id} className={`vz-format ${on ? "on" : ""} ${previewing === f.id || (isMaster && !previewing) ? "viewing" : ""}`}>
              <label className="vz-format-main" title={tr("editor.output.formatTip", { id: f.id, name: f.name, platforms: f.platforms })}>
                <input type="checkbox" checked={on} disabled={isMaster} onChange={() => toggle(f.id)} />
                <FormatShape f={f} />
                <span className="vz-format-name"><b>{f.id}</b> {f.name}{isMaster && <em>{tr("editor.output.main")}</em>}</span>
                <span className="vz-format-px">{size.width}×{size.height}</span>
              </label>
              <span className="vz-format-platforms">{f.platforms}</span>
              {on && (
                <div className="vz-format-opts">
                  <button className="chip" onClick={() => preview(f.id)} title={tr("editor.output.previewTip", { id: f.id })}>{previewing === f.id || (isMaster && !previewing) ? tr("editor.output.previewing") : tr("editor.output.preview")}</button>
                  {!isMaster && fmt && (
                    <>
                      <div className="vz-seg" role="group" aria-label={tr("editor.output.fitGroup")}>
                        <button className={(fmt.fit ?? "auto") === "auto" ? "on" : ""} title={tr("editor.output.fitAutoTip")} onClick={() => patch(f.id, { fit: undefined }, tr("editor.output.fitAutoUndo", { id: f.id }))}>{tr("editor.output.fitAuto")}</button>
                        <button className={fmt.fit === "cover" ? "on" : ""} title={tr("editor.output.fitCoverTip")} onClick={() => patch(f.id, { fit: "cover" }, tr("editor.output.fitCoverUndo", { id: f.id }))}>{tr("editor.output.fitCover")}</button>
                        <button className={fmt.fit === "blur" ? "on" : ""} title={tr("editor.output.fitBlurTip")} onClick={() => patch(f.id, { fit: "blur" }, tr("editor.output.fitBlurUndo", { id: f.id }))}>{tr("editor.output.fitBlur")}</button>
                      </div>
                      <label className="vz-slider" title={tr("editor.output.captionTip")}>
                        <span>{tr("editor.output.caption")}</span>
                        <input type="range" min={0.5} max={0.95} step={0.01} defaultValue={fmt.captionY ?? defaultCaptionY(f.id, project.settings.captionStyle.y, master)} key={`${f.id}-${fmt.captionY}`}
                          onPointerUp={(e) => patch(f.id, { captionY: Number((e.target as HTMLInputElement).value) }, tr("editor.output.captionUndo", { id: f.id }))} />
                      </label>
                    </>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <div className="vz-actions">
        <button className={`btn sm ${hasFocus ? "ghost" : "ai"}`} disabled={reframe?.status === "running"} title={tr("editor.output.reframeTip")} onClick={async () => {
          try { setReframeId((await visualsApi.reframe(projectId)).id); } catch (e) { toast({ tone: "error", text: e instanceof Error ? e.message : String(e) }); }
        }}><V.sparkle size={14} />{reframe?.status === "running" ? tr("editor.output.reframing") : hasFocus ? tr("editor.output.reframeAgain") : tr("editor.output.reframe")}</button>
        <span className="spacer" />
        <button className="btn sm" disabled={render?.status === "running"} title={tr("editor.output.exportAllTip", { ids: [master, ...extra.map((f) => f.id)].join(" / ") })} onClick={async () => {
          try { setRenderId((await visualsApi.renderFormats(projectId)).id); } catch (e) { toast({ tone: "error", text: e instanceof Error ? e.message : String(e) }); }
        }}>{render?.status === "running" ? tr("editor.output.exporting", { pct: Math.round(render.progress * 100) }) : tr("editor.output.exportAll")}</button>
        <button className="btn sm" title={tr("editor.output.draftsTip")} disabled={drafts === "running"} onClick={async () => {
          setDrafts("running");
          try {
            const r = await visualsApi.jianyingFormats(projectId);
            setDrafts(r.map((d) => ({ format: d.format, name: d.name })));
            toast({ tone: "ok", text: tr("editor.output.draftsExported", { n: r.length }) });
          } catch (e) { setDrafts(null); toast({ tone: "error", text: e instanceof Error ? e.message : String(e) }); }
        }}>{drafts === "running" ? tr("editor.output.draftsWriting") : tr("editor.output.drafts")}</button>
      </div>
      {render?.status === "running" && <div className="vz-progress" title={render.message}><i style={{ width: `${Math.round(render.progress * 100)}%` }} /><span>{render.message}</span></div>}
      {reframe?.status === "done" && <p className="vz-note ok">{tr("editor.output.reframed")}</p>}
      {reframe?.status === "error" && <p className="vz-note err">{reframe.message}</p>}
      {render?.status === "error" && <p className="vz-note err">{render.message}</p>}
      {results.length > 0 && (
        <ul className="vz-results">
          {results.map((r) => (
            <li key={r.path}>
              <b>{r.format}</b><span>{r.width}×{r.height}</span>
              <span className={r.qa.ok ? "ok" : "warn"} title={r.qa.checks.map((c) => `${c.name}：${c.detail}`).join("\n")}>{r.qa.ok ? tr("editor.output.qaOk") : tr("editor.output.qaWarn")}</span>
              <button className="chip link" onClick={() => void api.reveal(r.delivered ?? r.path)} title={r.delivered ? tr("editor.output.revealTip", { path: r.delivered }) : tr("editor.output.revealFileTip")}>{tr("editor.output.revealFile")}</button>
            </li>
          ))}
        </ul>
      )}
      {line?.text && <p className={`vz-note ${line.error ? "err" : "ok"}`} title={line.error ?? line.reveal}>{line.text}{line.error ? `：${line.error}` : ""}</p>}
      {drafts && drafts !== "running" && <p className="vz-note ok">{tr("editor.output.draftsDone", { items: drafts })}</p>}
    </div>
  );
}
