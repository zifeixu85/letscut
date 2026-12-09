import { useEffect, useRef, useState } from "react";
import { t } from "../../core/i18n/index.ts";
import { useLayer } from "../ui/layers.ts";
import { CANVAS_PRESETS, aspectLabel } from "../../core/project.ts";
import { FORMATS, masterFormatId } from "../../core/visuals/formats.ts";
import { OutputVersions } from "../preview/OutputVersions.tsx";
import { useVisual } from "../preview/visualState.ts";
import "../styles/visuals.css";
import { api } from "../lib/api.ts";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { I } from "./icons.tsx";
import { formatText, presetText } from "../lib/catalog.ts";

/** Small frame drawn at the canvas's proportions. */
function Frame({ w, h, size = 14 }: { w: number; h: number; size?: number }) {
  const k = size / Math.max(w, h);
  return <span className="cm-frame" style={{ width: Math.max(4, w * k), height: Math.max(4, h * k) }} />;
}

/**
 * The canvas, changeable at any time: follow the first footage, or a preset; plus extra size versions made
 * from the same edit (rendered by the export, see core/visuals/formats.ts).
 */
export function CanvasMenu() {
  const project = useEditor((s) => s.project)!;
  const meta = useEditor((s) => s.meta);
  const edit = useEditor((s) => s.edit);
  const toast = useEditor((s) => s.toast);
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { width, height } = project.settings;
  const follow = meta.canvas === "footage" || (!meta.canvas && width === 1920 && height === 1080);
  const hasFootage = project.assets.some((a) => a.role === "footage" && (a.kind === "video" || a.kind === "image"));
  const master = masterFormatId(project.settings);
  const extra = new Set((project.settings.formats ?? []).map((f) => f.id));

  // Esc / a press outside close it; Esc stops here (src/web/ui/layers.ts), the clip selection stays
  useLayer(open, () => setOpen(false), ref, { outside: true });

  const set = async (aspect: Parameters<typeof api.setCanvas>[1]) => {
    try { await api.setCanvas(project.id, aspect); } catch (e) { toast({ tone: "error", text: errText(e) }); }
  };
  const toggleFormat = (id: string) => {
    const next = extra.has(id) ? (project.settings.formats ?? []).filter((f) => f.id !== id) : [...(project.settings.formats ?? []), { id }];
    const found = FORMATS.find((f) => f.id === id);
    const name = found ? formatText(found).name : id;
    // stop previewing a size that is being removed (the preview shows that format)
    const vis = useVisual.getState();
    if (extra.has(id) && vis.projectId === project.id && vis.format === id) vis.setFormat(project.id, null);
    void edit([{ type: "updateSettings", patch: { formats: next } }], extra.has(id) ? t("editor.shell.canvas.dropVersion", { name }) : t("editor.shell.canvas.addVersion", { name, id }));
  };

  return (
    <div className="pop-anchor" ref={ref}>
      <button className={`canvas-btn ${open ? "on" : ""}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu"
        title={t("editor.shell.canvas.tip", { ratio: aspectLabel(width, height), w: width, h: height, follow, extra: [...extra] })}>
        <Frame w={width} h={height} />
        <span className="cm-label">{aspectLabel(width, height)}</span>
        {extra.size > 0 && <em>+{extra.size}</em>}
      </button>
      {open && (
        <div className={`menu canvas-menu ${more ? "wide" : ""}`} role="menu">
          <div className="menu-title">{t("editor.shell.canvas.title")} <span className="muted">{width}×{height}</span></div>
          <button role="menuitemradio" aria-checked={follow} className={`cm-row ${follow ? "on" : ""}`} onClick={() => void set("footage")}
            title={t("editor.shell.canvas.followTip")}>
            <I.film size={15} />
            <span><b>{t("editor.shell.canvas.follow")}</b><em>{hasFootage ? t("editor.shell.canvas.followWith") : t("editor.shell.canvas.followWithout")}</em></span>
            {follow && <I.check size={15} />}
          </button>
          <div className="ctx-sep" />
          {CANVAS_PRESETS.map(presetText).map((p) => {
            const on = !follow && p.width === width && p.height === height;
            return (
              <button key={p.id} role="menuitemradio" aria-checked={on} className={`cm-row ${on ? "on" : ""}`} onClick={() => void set(p.id)} title={t("editor.shell.canvas.presetTip", { name: p.name, hint: p.hint })}>
                <span className="cm-icon"><Frame w={p.width} h={p.height} size={15} /></span>
                <span><b>{p.name}</b><em>{p.hint}</em></span>
                {on && <I.check size={15} />}
              </button>
            );
          })}
          <div className="ctx-sep" />
          <div className="menu-title cm-more-head">
            <span>{t("editor.shell.canvas.moreHead")}</span>
            <button className="chip link" onClick={() => setMore(!more)} aria-expanded={more} title={t("editor.shell.canvas.moreTip")}>{more ? t("editor.shell.canvas.less") : t("editor.shell.canvas.more")}</button>
          </div>
          {more ? <div className="cm-versions"><OutputVersions projectId={project.id} /></div> : (
            <>
              <div className="cm-formats">
                {FORMATS.filter((f) => f.id !== master).map(formatText).map((f) => (
                  <button key={f.id} role="menuitemcheckbox" aria-checked={extra.has(f.id)} className={`ui-pick ${extra.has(f.id) ? "on" : ""}`} onClick={() => toggleFormat(f.id)} title={t("editor.shell.canvas.formatTip", { name: f.name, id: f.id, platforms: f.platforms })}>
                    <Frame w={f.w} h={f.h} size={13} /><b>{f.id}</b>{extra.has(f.id) && <I.check size={12} />}
                  </button>
                ))}
              </div>
              <p className="cm-note">{t("editor.shell.canvas.note")}</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
