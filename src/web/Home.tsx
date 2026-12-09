import { useEffect, useRef, useState } from "react";
import { navigate } from "./App.tsx";
import { I } from "./components/icons.tsx";
import { SettingsDialog, type SettingsTab } from "./components/SettingsDialog.tsx";
import { TooltipLayer } from "./components/Tooltip.tsx";
import { DraftList } from "./home/DraftList.tsx";
import { ProjectGrid } from "./home/ProjectGrid.tsx";
import { UnreadableProjects } from "./home/UnreadableProjects.tsx";
import { WorkbenchGrid } from "./home/WorkbenchGrid.tsx";
import { api, type DraftInfo, type ProjectSummary } from "./lib/api.ts";
import { scenePrompt } from "./lib/ask.ts";
import { dragHasFiles } from "./lib/drop.ts";
import { errText } from "./lib/format.ts";
import { useAppCommands } from "./lib/shortcuts.ts";
import { useEditor } from "./lib/store.ts";
import { applyTheme } from "./lib/theme.ts";
import { ScenePicker } from "./scenes/ScenePicker.tsx";
import { StartComposer } from "./start/StartComposer.tsx";
import { useStart } from "./start/useStart.ts";
import "./start/start.css";
import { BRAND, BRAND_MARK, t } from "../core/i18n/index.ts";

const SAMPLE_PREFIX = "样片｜";

/**
 * Home (design v9): one chat box on top — say what video you want, attach files, 逐步确认 or 一镜到底, 尺寸,
 * the AI partner, 开始 — then the four workbenches as big entries, recent projects and 剪映 drafts.
 * 开始 creates the project, opens the editor and hands the sentence to its chat.
 */
export function Home() {
  useEffect(() => { document.title = BRAND; }, []);
  const start = useStart();
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [drafts, setDrafts] = useState<DraftInfo[] | null>(null);
  const [settingsOpen, setSettingsOpen] = useState<{ tab?: SettingsTab } | null>(null);
  const [scenes, setScenes] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme !== "light");
  const dragDepth = useRef(0);
  const toast = useEditor((s) => s.toast);
  useAppCommands({ settings: () => setSettingsOpen({}), shortcuts: () => setSettingsOpen({ tab: "keys" }) });

  const reload = () => {
    api.projects().then((list) => setProjects(list.filter((p) => !p.name.startsWith(SAMPLE_PREFIX)))).catch(() => setProjects([]));
    api.jianyingDrafts().then((r) => setDrafts(r.drafts)).catch(() => setDrafts([]));
  };
  useEffect(reload, []);

  const toggleTheme = () => {
    const next = dark ? "light" : "dark";
    applyTheme(next);
    setDark(!dark);
    void api.saveSettings({ theme: next }).catch(() => { /* the look still changes for this window */ });
  };

  // files dropped anywhere on the page become attachments; nothing starts until 「开始」
  const { addDropped } = start;
  useEffect(() => {
    const enter = (e: DragEvent) => { if (!dragHasFiles(e)) return; e.preventDefault(); dragDepth.current++; setDragging(true); };
    const over = (e: DragEvent) => { if (dragHasFiles(e)) e.preventDefault(); };
    const leave = () => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); };
    const drop = (e: DragEvent) => {
      if (!dragHasFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length) void addDropped(files);
    };
    addEventListener("dragenter", enter);
    addEventListener("dragover", over);
    addEventListener("dragleave", leave);
    addEventListener("drop", drop);
    return () => { removeEventListener("dragenter", enter); removeEventListener("dragover", over); removeEventListener("dragleave", leave); removeEventListener("drop", drop); };
  }, [addDropped]);

  const blank = async () => {
    start.setText("");
    start.setBusy("create");
    try {
      const p = await api.createProject(t("home.untitled"), "16:9");
      await api.setCanvas(p.id, "footage").catch(() => { /* first footage still decides */ });
      navigate(p.id);
    } catch (e) {
      toast({ tone: "error", text: errText(e) });
      start.setBusy(null);
    }
  };

  return (
    <div className={`home hs-home ${dragging ? "dragging" : ""}`}>
      <div className="grain" aria-hidden="true" />
      <header className="wb-top home-top hs-top">
        <button className="wb-brand" title={t("home.backToTop")} onClick={(e) => e.currentTarget.closest(".home")?.scrollTo({ top: 0, behavior: "smooth" })}>
          <span className="brand-mark" aria-hidden="true">{BRAND_MARK}</span><span>{BRAND}</span>
        </button>
        <span className="hs-sp" />
        <button className="icon-btn ghost" aria-label={t("home.themeToggle")} title={dark ? t("home.toLight") : t("home.toDark")} onClick={toggleTheme}>{dark ? <I.sun /> : <I.moon />}</button>
        <button className="icon-btn ghost" aria-label={t("home.settings")} title={t("home.settingsTip")} onClick={() => setSettingsOpen({})}><I.settings /></button>
      </header>

      <main className="hs-main">
        <section className="hs-hero" aria-labelledby="hs-title">
          <h1 id="hs-title">{t("home.heroTitle")}</h1>
          <p className="hs-lede">{t("home.heroLede")}</p>
          <StartComposer start={start} dragging={dragging} />
          <div className="hs-alt">
            <span>{t("home.alsoCan")}</span>
            <button type="button" className="btn ghost sm" disabled={start.busy !== null} onClick={() => setScenes(true)} title={t("home.sceneStartTip")}>
              <I.wand size={14} />{t("home.sceneStart")}
            </button>
            <span aria-hidden="true">·</span>
            <button type="button" className="btn ghost sm" disabled={start.busy !== null} onClick={() => void blank()} title={t("home.blankTip")}>{t("home.blank")}</button>
            <span aria-hidden="true">·</span>
            <span>{t("home.dropAnywhere")}</span>
          </div>
        </section>

        <WorkbenchGrid />

        <section className="hs-sec" aria-labelledby="hs-recent">
          <div className="hs-sec-h"><h2 id="hs-recent">{t("home.recent")}</h2></div>
          {projects === null ? <div className="skeleton-row" /> : projects.length === 0 ? (
            <div className="home-empty"><I.film size={22} /><span><b>{t("home.noProjects")}</b>{t("home.noProjectsHint")}</span></div>
          ) : <ProjectGrid projects={projects} onChanged={reload} />}
          <UnreadableProjects onRestored={reload} />
        </section>

        {drafts && drafts.length > 0 && (
          <section className="hs-sec" aria-labelledby="hs-jy">
            <div className="hs-sec-h"><h2 id="hs-jy">{t("home.drafts")}</h2><p>{t("home.draftsLede")}</p></div>
            <DraftList drafts={drafts} onChanged={reload} />
          </section>
        )}
      </main>

      {dragging && <div className="drop-veil" aria-hidden="true"><div><I.download size={28} /><b>{t("home.dropTitle")}</b><span>{t("home.dropHint")}</span></div></div>}
      {scenes && (
        <ScenePicker context="home"
          onPick={(s) => { start.setScene(s); setScenes(false); }}
          onAskAi={(s) => {
            if (s) start.setScene(s);
            if (!start.text.trim()) start.setText(scenePrompt(s?.name));
            setScenes(false);
          }}
          onClose={() => setScenes(false)} />
      )}
      {settingsOpen && <SettingsDialog tab={settingsOpen.tab} onClose={() => setSettingsOpen(null)} />}
      <TooltipLayer />
    </div>
  );
}
