import { useEffect, useRef, useState } from "react";
import { BRAND_MARK, t } from "../../core/i18n/index.ts";
import { useLayer } from "../ui/layers.ts";
import { ExportDialog } from "./ExportDialog.tsx";
import { navigate } from "../App.tsx";
import { api, type Job } from "../lib/api.ts";
import { isExportJob } from "../lib/auto-flow.ts";
import { exportDoneNote } from "../lib/export-done.ts";
import { errText } from "../lib/format.ts";
import { useEditor, useJobPlaces } from "../lib/store.ts";
import { applyTheme } from "../lib/theme.ts";
import { SceneChip } from "../scenes/SceneChip.tsx";
import { CanvasMenu } from "./CanvasMenu.tsx";
import { startExport } from "./ExportPanel.tsx";
import { HistoryPopover } from "./HistoryPopover.tsx";
import { I } from "./icons.tsx";
import { readOnlyTip, READ_ONLY_TAG, tipOr } from "../lib/read-only.ts";

export function TopBar({ onSettings, onPalette, lead, extra, chatOpen }: { onSettings: () => void; onPalette: () => void; lead?: React.ReactNode; extra?: React.ReactNode; chatOpen: boolean }) {
  const project = useEditor((s) => s.project)!;
  const surface = useEditor((s) => s.surface);
  const jobs = useEditor((s) => s.jobs);
  const undo = useEditor((s) => s.undo);
  const redo = useEditor((s) => s.redo);
  const readOnly = useEditor((s) => s.readOnly);
  const edit = useEditor((s) => s.edit);
  const toast = useEditor((s) => s.toast);
  const [menu, setMenu] = useState(false);
  const [hist, setHist] = useState(false);
  const [more, setMore] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  // exports that were already finished when the editor opened are not announced again
  const seenDone = useRef<Set<string> | null>(null);

  // only what no other place is showing
  const running = useJobPlaces(chatOpen).chip;
  const render = running.find(isExportJob);
  const watchExport = useEditor((s) => s.watchExport);

  // announce finished exports once
  useEffect(() => {
    if (!seenDone.current) {
      seenDone.current = new Set(Object.values(jobs).filter((j) => j.status !== "running").map((j) => j.id));
      return;
    }
    for (const j of Object.values(jobs) as Job[]) {
      if (!isExportJob(j) || j.status !== "done" || seenDone.current.has(j.id)) continue;
      seenDone.current.add(j.id);
      // exports shown in the export panel report there
      if (useEditor.getState().exportWatch.some((w) => w.id === j.id)) continue;
      // one video or every size; anything else of kind "render" (the storyboard's 合成) says nothing here
      const note = exportDoneNote(j);
      if (!note) continue;
      const reveal = note.reveal;
      toast({ tone: note.tone, text: note.text, ...(reveal ? { action: { label: t("home.reveal"), run: () => void api.reveal(reveal) } } : {}) });
    }
  }, [jobs, toast]);

  // Esc / a press outside close them (src/web/ui/layers.ts); before, Esc did nothing here
  useLayer(menu, () => setMenu(false), menuRef, { outside: true });
  useLayer(more, () => setMore(false), moreRef, { outside: true });

  // one short line for whatever is running; the full list is on hover
  const job = render ?? running[0];
  const jobName = job ? (render ? (render.kind === "jianying-export" ? t("editor.shell.top.jianyingDraft") : t("editor.shell.top.exporting")) : job.label.split(/[：:]/)[0]!) : "";
  const jobPct = job && job.progress > 0.005 ? `${Math.round(job.progress * 100)}%` : "";
  const jobTip = running.map((j) => t("editor.shell.top.jobLine", { label: j.label, ...(j.progress > 0.005 ? { pct: Math.round(j.progress * 100) } : {}), ...(j.message ? { message: j.message } : {}) })).join("\n");

  const [exportOpen, setExportOpen] = useState(false);
  // the export panel shows progress and the result
  const exportAs = (what: "final" | "preview" | "draft" | "draft-new") => { setMenu(false); void startExport(project.id, what); };

  const toggleTheme = () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    applyTheme(next);
    void api.saveSettings({ theme: next });
  };

  return (
    <header className="topbar">
      {surface === "app" && <button className="icon-btn ghost" aria-label={t("editor.shell.backToList")} title={t("editor.shell.top.backTip")} onClick={() => navigate(null)}><I.back /></button>}
      <span className="brand-mark sm" aria-hidden="true">{BRAND_MARK}</span>
      <input className="title-input" defaultValue={project.name} key={project.name} aria-label={t("editor.shell.top.projectName")} readOnly={Boolean(readOnly)} title={tipOr(readOnly, t("editor.shell.top.renameVerb"), t("editor.shell.top.renameTip", { name: project.name }))}
        onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== project.name) void edit([{ type: "rename", name: v }], t("editor.shell.top.renameEdit")); }}
        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
      {readOnly && <span className="chip warn" role="note" tabIndex={0} title={readOnlyTip(readOnly)}>{READ_ONLY_TAG}</span>}
      <span className="ver" title={t("editor.shell.top.versionTip", { v: project.version })}>v{project.version}</span>
      {/* the view tabs (时间线 | 分镜) come first, so they never move when the rest of the bar changes */}
      {lead && <div className="tb-group tb-lead">{lead}</div>}
      <div className="tb-group tb-style">
        <SceneChip />
        <CanvasMenu />
      </div>
      <span className="spacer" />
      {job && (
        <button className="job-chip" title={t("editor.shell.top.jobsTip", { list: jobTip, exporting: Boolean(render) })} onClick={() => { if (render) watchExport(render.id); }}>
          <i className="spin" /><span className="job-text">{jobName}</span>{jobPct && <b>{jobPct}</b>}{running.length > 1 && <em>+{running.length - 1}</em>}
        </button>
      )}
      <div className="tb-group tb-undo">
        <button className="icon-btn" aria-label={t("editor.shell.top.undoAria")} disabled={Boolean(readOnly)} title={tipOr(readOnly, t("editor.shell.undo"), t("editor.shell.top.undoTip"))} onClick={() => void undo()}><I.undo /></button>
        <button className="icon-btn" aria-label={t("editor.shell.top.redoAria")} disabled={Boolean(readOnly)} title={tipOr(readOnly, t("editor.shell.redo"), t("editor.shell.top.redoTip"))} onClick={() => void redo()}><I.redo /></button>
        <div className="pop-anchor">
          <button className={`icon-btn ${hist ? "on" : ""}`} aria-label={t("editor.shell.top.history")} title={t("editor.shell.top.historyTip")} onClick={() => setHist(!hist)}><I.history /></button>
          {hist && <HistoryPopover onClose={() => setHist(false)} />}
        </div>
      </div>
      <button className="kbd-btn tb-wide" onClick={onPalette} aria-label={t("editor.shell.top.paletteAria")} title={t("editor.shell.top.paletteTip")}><I.command size={13} />{t("editor.shell.top.paletteBtn")}<kbd>⌘K</kbd></button>
      {extra}
      <button className="icon-btn ghost tb-wide" aria-label={t("editor.shell.top.themeAria")} title={document.documentElement.dataset.theme === "dark" ? t("editor.shell.top.toLight") : t("editor.shell.top.toDark")} onClick={toggleTheme}>{document.documentElement.dataset.theme === "dark" ? <I.sun /> : <I.moon />}</button>
      <button className="icon-btn ghost tb-wide" aria-label={t("editor.shell.settings")} title={t("editor.shell.top.settingsTip")} onClick={onSettings}><I.settings /></button>
      <div className="pop-anchor tb-more" ref={moreRef}>
        <button className={`icon-btn ghost ${more ? "on" : ""}`} aria-label={t("editor.shell.top.more")} aria-expanded={more} aria-haspopup="menu" title={t("editor.shell.top.moreTip")} onClick={() => setMore(!more)}><I.more /></button>
        {more && (
          <div className="menu" role="menu">
            <button role="menuitem" onClick={() => { setMore(false); onPalette(); }}><I.command size={16} /><span><b>{t("editor.shell.top.palette")}</b><em>{t("editor.shell.top.paletteDesc")}</em></span></button>
            <button role="menuitem" onClick={() => { setMore(false); toggleTheme(); }}>{document.documentElement.dataset.theme === "dark" ? <I.sun size={16} /> : <I.moon size={16} />}<span><b>{document.documentElement.dataset.theme === "dark" ? t("editor.shell.top.lightLook") : t("editor.shell.top.darkLook")}</b><em>{t("editor.shell.top.themeDesc")}</em></span></button>
            <button role="menuitem" onClick={() => { setMore(false); onSettings(); }}><I.settings size={16} /><span><b>{t("editor.shell.settings")}</b><em>{t("editor.shell.top.settingsDesc")}</em></span></button>
          </div>
        )}
      </div>
      <div className="pop-anchor" ref={menuRef}>
        <button className="btn primary" onClick={() => setMenu(!menu)} aria-expanded={menu} aria-haspopup="menu" title={t("editor.shell.top.exportTip")}><I.download size={15} />{t("exporting.export")}</button>
        {menu && (
          <div className="menu" role="menu">
            <button role="menuitem" onClick={() => { setMenu(false); setExportOpen(true); }}><I.film size={16} /><span><b>{t("editor.shell.top.exportFinal")}</b><em>{t("editor.shell.top.exportFinalDesc")}</em></span></button>
            <button role="menuitem" onClick={() => exportAs("preview")}><I.play size={16} /><span><b>{t("editor.shell.top.exportPreview")}</b><em>{t("editor.shell.top.exportPreviewDesc")}</em></span></button>
            <button role="menuitem" onClick={() => exportAs("draft")}><I.jianying size={16} /><span><b>{t("editor.shell.top.jianyingDraft")}</b><em>{t("editor.shell.top.exportDraftDesc")}</em></span></button>
            <button role="menuitem" onClick={() => exportAs("draft-new")}><I.plus size={16} /><span><b>{t("editor.shell.top.exportDraftNew")}</b><em>{t("editor.shell.top.exportDraftNewDesc")}</em></span></button>
            <div className="ctx-sep" />
            <button role="menuitem" onClick={() => { setMenu(false); void api.exportFolder().then((f) => api.reveal(f.path)).catch((e) => toast({ tone: "error", text: errText(e) })); }}><I.folder size={16} /><span><b>{t("editor.shell.top.exportFolder")}</b><em>{t("editor.shell.top.exportFolderDesc")}</em></span></button>
          </div>
        )}
      </div>
      {exportOpen && <ExportDialog onClose={() => setExportOpen(false)} onExport={(v) => void startExport(project.id, "final", v)} />}
    </header>
  );
}
