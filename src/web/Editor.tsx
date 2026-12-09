import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLayer } from "./ui/layers.ts";
import { openWindow } from "./lib/windows.ts";
import { projectDuration } from "../core/model.ts";
import { navigate } from "./App.tsx";
import { CommandPalette, type Command } from "./components/CommandPalette.tsx";
import { I } from "./components/icons.tsx";
import { ExportPanel, startExport } from "./components/ExportPanel.tsx";
import { SettingsDialog, type SettingsTab } from "./components/SettingsDialog.tsx";
import { useAppCommands } from "./lib/shortcuts.ts";
import { TooltipLayer } from "./components/Tooltip.tsx";
import { TopBar } from "./components/TopBar.tsx";
import { api } from "./lib/api.ts";
import { dragHasFiles, droppedPaths } from "./lib/drop.ts";
import { cutPoint, deleteOps, playheadAfterTrim, rightParts, selectAfterSplit, splitOps, trimOps, type CutState } from "./lib/cut-ops.ts";
import { errText } from "./lib/format.ts";
import { useEditor, type LeftTab } from "./lib/store.ts";
import { useResizable } from "./lib/useResizable.ts";
import { BRAND, t } from "../core/i18n/index.ts";

interface LayoutMenuProps { panels: { left: boolean; inspector: boolean; timeline: boolean }; chatVisible?: boolean; onToggle: (k: "left" | "inspector" | "timeline") => void; onToggleChat: () => void }

/** Top-bar menu to show or hide each panel. */
function LayoutMenu({ panels, chatVisible, onToggle, onToggleChat }: LayoutMenuProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // Esc / a press outside close it; Esc stops here (src/web/ui/layers.ts), the clip selection stays
  useLayer(open, () => setOpen(false), ref, { outside: true });
  const rows: Array<{ label: string; on: boolean; toggle: () => void } | null> = [
    chatVisible === undefined ? null : { label: t("editor.shell.panel.chat"), on: chatVisible, toggle: onToggleChat },
    { label: t("editor.shell.panel.left"), on: panels.left, toggle: () => onToggle("left") },
    { label: t("editor.shell.panel.inspector"), on: panels.inspector, toggle: () => onToggle("inspector") },
    { label: t("editor.shell.panel.timeline"), on: panels.timeline, toggle: () => onToggle("timeline") },
  ];
  return (
    <div className="pop-anchor" ref={ref}>
      <button className={`icon-btn ghost ${open ? "on" : ""}`} aria-label={t("editor.shell.layout")} title={t("editor.shell.layoutTip")} onClick={() => setOpen(!open)}><I.layout /></button>
      {open && (
        <div className="menu layout-menu" role="menu">
          <div className="menu-title">{t("editor.shell.layoutMenuTitle")}</div>
          {rows.map((r) => r && (
            <button key={r.label} role="menuitemcheckbox" aria-checked={r.on} className="layout-row" onClick={r.toggle}>
              <span className="check" aria-hidden>{r.on && <I.check size={15} />}</span>
              <span>{r.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Slim rail shown when the chat column is collapsed; pulses while the agent is working. */
function ChatRail({ onOpen }: { onOpen: () => void }) {
  const running = useEditor((s) => s.chatRunning);
  const count = useEditor((s) => s.chat.length);
  return (
    <button className={`chat-rail ${running ? "busy" : ""}`} onClick={onOpen} aria-label={t("editor.shell.chatExpand")} title={t("editor.shell.chatExpand")}>
      <I.sparkle size={16} />
      <span className="chat-rail-label">{t("editor.shell.panel.chat")}</span>
      {count > 0 && <em>{count}</em>}
    </button>
  );
}

function useMediaQuery(q: string): boolean {
  const [match, setMatch] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const m = matchMedia(q);
    const on = () => setMatch(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [q]);
  return match;
}
import { AudioPanel } from "./panels/AudioPanel.tsx";
import { CaptionsPanel } from "./panels/CaptionsPanel.tsx";
import { ChatPanel } from "./panels/ChatPanel.tsx";
import { GenerationDock } from "./generate/GenerationDock.tsx";
import { Inspector } from "./panels/Inspector.tsx";
import { MediaPanel } from "./panels/MediaPanel.tsx";
import { TranscriptPanel } from "./panels/TranscriptPanel.tsx";
import { TransitionsPanel } from "./transitions/TransitionsPanel.tsx";
import { useTransitionUi } from "./transitions/state.ts";
import { respelledVoiceovers, untimedVoiceovers } from "./panels/transcript-model.ts";
import { LeftExtraPanels, LeftExtraTabs, isLeftExtra } from "./preview/LeftExtra.tsx";
import { Preview } from "./preview/Preview.tsx";
import { CanvasView } from "./canvas/CanvasView.tsx";
import { AssetLibrary, AssetsButton } from "./canvas/AssetLibrary.tsx";
import { StoryboardView } from "./storyboard/StoryboardView.tsx";
import { useEditorView } from "./storyboard/view.ts";
import { ViewSwitch } from "./storyboard/ViewSwitch.tsx";
import { Timeline } from "./timeline/Timeline.tsx";

const TABS: Array<{ id: LeftTab; label: string; icon: keyof typeof I; tip: string }> = [
  { id: "transcript", label: t("editor.shell.tab.transcript"), icon: "text", tip: t("editor.shell.tab.transcriptTip") },
  { id: "media", label: t("editor.shell.tab.media"), icon: "film", tip: t("editor.shell.tab.mediaTip") },
  { id: "audio", label: t("editor.shell.tab.audio"), icon: "music", tip: t("editor.shell.tab.audioTip") },
  { id: "captions", label: t("editor.shell.tab.captions"), icon: "caption", tip: t("editor.shell.tab.captionsTip") },
];

/** How long a split waits for the new project before leaving the selection as it is. */
const RIGHT_PARTS_WAIT_MS = 3000;

/** voiceovers already sent for timing in this window (projectId:assetId) */
const timingAsked = new Set<string>();

const cutState = (): CutState => {
  const s = useEditor.getState();
  return { project: s.project!, playhead: s.playhead, selection: s.selection };
};

/** The new project arrives over the socket, before or after the request ends: the parts are selected once they are there. */
function selectRightParts(parents: readonly string[], at: number): void {
  const found = () => {
    const p = useEditor.getState().project;
    const ids = p ? rightParts(p, parents, at) : [];
    return ids.length === parents.length ? ids : null;
  };
  const ready = found();
  if (ready) { useEditor.getState().select(ready); return; }
  const stop = useEditor.subscribe(() => {
    const ids = found();
    if (!ids) return;
    stop();
    clearTimeout(timer);
    useEditor.getState().select(ids);
  });
  const timer = setTimeout(stop, RIGHT_PARTS_WAIT_MS);
}

export function Editor({ projectId }: { projectId: string }) {
  const open = useEditor((s) => s.open);
  const close = useEditor((s) => s.close);
  const project = useEditor((s) => s.project);
  const surface = useEditor((s) => s.surface);
  // the window title names the project, so several editor windows are easy to tell apart (Window menu, Dock)
  const projectName = project?.name;
  useEffect(() => {
    if (projectName) document.title = `${projectName} · ${BRAND}`;
    return () => { document.title = BRAND; };
  }, [projectName]);
  const leftTab = useEditor((s) => s.leftTab);
  const setLeftTab = useEditor((s) => s.setLeftTab);
  const [settings, setSettings] = useState<{ tab?: SettingsTab } | null>(null);
  const [palette, setPalette] = useState(false);
  const [seed, setSeed] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // 时间线 or 分镜 (the storyboard view: src/web/storyboard/)
  const [view, setView] = useEditorView(projectId);
  const viewRef = useRef(view);
  viewRef.current = view;
  const [chatW, chatHandle] = useResizable("chat", 340, 280, 520);
  const [leftW, leftHandle] = useResizable("left", 380, 300, 640);
  const [tlH, tlHandle] = useResizable("timeline", 300, 180, 560, "y", true);
  const [inspW, inspHandle] = useResizable("inspector", 248, 200, 420, "x", true);
  // which panels are shown (persisted); the chat has its own collapse state
  const [panels, setPanels] = useState<{ left: boolean; inspector: boolean; timeline: boolean }>(() => {
    try { return { left: true, inspector: true, timeline: true, ...JSON.parse(localStorage.getItem("aicut-panels") ?? "{}") }; } catch { return { left: true, inspector: true, timeline: true }; }
  });
  // AI voiceovers made before they were timed get their script's timings when the project opens
  useEffect(() => {
    if (!project) return;
    const notAsked = (a: { id: string }) => !timingAsked.has(`${project.id}:${a.id}`);
    const ids = untimedVoiceovers(project).filter(notAsked).map((a) => a.id);
    // and respelled ones (eel MEE-oh teh-ZOH-roh) get their names back as written
    const respelled = respelledVoiceovers(project).filter(notAsked).map((a) => a.id).filter((id) => !ids.includes(id));
    for (const id of [...ids, ...respelled]) timingAsked.add(`${project.id}:${id}`);
    // (an untimed one that is also respelled is written back once its timing is done)
    if (ids.length) api.transcribe(project.id, ids).catch((e: unknown) => console.warn("配音文字没能补上", e));
    if (respelled.length) api.restoreWritten(project.id, respelled).catch((e: unknown) => console.warn("配音稿没能换回原写法", e));
  }, [project]);
  const focusCaption = useEditor((s) => s.focusCaption);
  // editing a caption from the preview needs the edit panel
  useEffect(() => {
    if (focusCaption) setPanels((p) => (p.left ? p : { ...p, left: true }));
  }, [focusCaption]);
  // 「在素材里看」 from the generation dock (src/web/generate/locate.ts) needs the media panel showing
  useEffect(() => {
    const open = () => setPanels((p) => (p.left ? p : { ...p, left: true }));
    addEventListener("aicut:reveal-asset", open);
    return () => removeEventListener("aicut:reveal-asset", open);
  }, []);
  // a tab behind the ⋯ opened from elsewhere (⌘K, the inspector's 换转场) needs the edit panel too
  useEffect(() => {
    if (isLeftExtra(leftTab)) setPanels((p) => (p.left ? p : { ...p, left: true }));
  }, [leftTab]);
  const togglePanel = useCallback((k: "left" | "inspector" | "timeline") => {
    setPanels((p) => {
      const next = { ...p, [k]: !p[k] };
      try { localStorage.setItem("aicut-panels", JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, []);
  const showChat = surface === "app";
  // chat either sits in the top row next to the panels, or takes the whole left column beside the timeline too
  const [chatLayout, setChatLayout] = useState<"top" | "full">(() => {
    try { return localStorage.getItem("aicut-chat-layout") === "full" ? "full" : "top"; } catch { return "top"; }
  });
  const [chatCollapsed, setChatCollapsed] = useState(() => { try { return localStorage.getItem("aicut-chat-collapsed") === "1"; } catch { return false; } });
  const setCollapsed = useCallback((v: boolean) => { setChatCollapsed(v); try { localStorage.setItem("aicut-chat-collapsed", v ? "1" : "0"); } catch { /* ignore */ } }, []);
  // the generation dock has words for the chat while it is folded away (src/web/generate/chat.ts): unfold it
  useEffect(() => {
    const show = () => setCollapsed(false);
    addEventListener("aicut:chat-show", show);
    return () => removeEventListener("aicut:chat-show", show);
  }, [setCollapsed]);
  const chatFull = showChat && chatLayout === "full" && !chatCollapsed;
  const toggleChatLayout = useCallback(() => {
    setChatLayout((l) => {
      const next = l === "full" ? "top" : "full";
      try { localStorage.setItem("aicut-chat-layout", next); } catch { /* ignore */ }
      return next;
    });
  }, []);
  const compact = useMediaQuery("(max-width: 1240px)");
  const clipSelected = useEditor((s) => s.selection.length > 0);
  // a selected transition opens the inspector too (src/web/transitions)
  const transitionSelected = useTransitionUi((s) => s.selected !== null);
  const hasSelection = clipSelected || transitionSelected;
  const [dropping, setDropping] = useState(false);
  const dragDepth = useRef(0);

  /** Files dragged in from Finder are imported (footage is laid out when the timeline is still empty). */
  const dropFiles = useCallback(async (files: FileList) => {
    const s = useEditor.getState();
    const p = s.project;
    if (!p) return;
    try {
      const r = await droppedPaths(files);
      if (!r.paths.length) {
        s.toast({ tone: "info", text: r.skipped.length && !r.missing.length ? t("editor.shell.drop.onlyMedia") : t("editor.shell.drop.notFound") });
        return;
      }
      const res = await api.importMedia(p.id, r.paths, !p.tracks.some((t) => t.clips.length));
      s.toast({ tone: "ok", text: res.assets.length ? t("editor.shell.drop.imported", { n: res.assets.length, transcribing: Boolean(res.jobId), missing: r.missing.length }) : t("editor.shell.drop.already") });
      if (res.assets.length) s.setLeftTab("media");
    } catch (e) { s.toast({ tone: "error", text: errText(e) }); }
  }, []);

  useEffect(() => {
    open(projectId).catch((e) => setLoadError(errText(e)));
    return () => close();
  }, [projectId, open, close]);

  const doSplit = useCallback((all = false) => {
    const state = cutState();
    const ops = splitOps(state, all);
    if (!ops.length) return;
    const parents = selectAfterSplit(state, ops);
    void useEditor.getState().edit(ops, t("editor.shell.edit.split")).then((ok) => { if (ok) selectRightParts(parents, state.playhead); });
  }, []);
  const doTrim = useCallback((side: "left" | "right") => {
    const state = cutState();
    const ops = trimOps(state, side);
    if (!ops.length) return;
    void useEditor.getState().edit(ops, side === "left" ? t("editor.shell.edit.trimLeft") : t("editor.shell.edit.trimRight")).then((ok) => { if (ok) useEditor.getState().seek(playheadAfterTrim(ops, state.playhead)); });
  }, []);
  const doDelete = useCallback((invert = false) => {
    const ops = deleteOps(cutState(), invert);
    if (ops.length) void useEditor.getState().edit(ops, t("editor.shell.edit.delete")).then((ok) => ok && useEditor.getState().select([]));
  }, []);

  useEffect(() => {
    const onSplit = () => doSplit();
    const onDelete = () => doDelete();
    addEventListener("aicut:split", onSplit);
    addEventListener("aicut:delete", onDelete);
    return () => { removeEventListener("aicut:split", onSplit); removeEventListener("aicut:delete", onDelete); };
  }, [doSplit, doDelete]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const typing = el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable;
      const s = useEditor.getState();
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((v) => !v); return; }
      if (typing || !s.project) return;
      const fps = s.project.settings.fps;
      if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); void (e.shiftKey ? s.redo() : s.undo()); return; }
      // the 分镜 and 画布 views have no timeline: its keys would act on clips the user cannot see (the canvas has its own)
      if (viewRef.current !== "timeline") return;
      if (mod && e.key.toLowerCase() === "b") { e.preventDefault(); doSplit(e.shiftKey); return; }
      // the single-key shortcuts below are plain keys: ⌘L, ⌘S… belong to other commands
      if (mod || e.altKey) return;
      switch (e.key) {
        case " ": e.preventDefault(); s.setPlaying(!s.playing); break;
        case "k": case "K": s.setPlaying(false); break;
        case "l": case "L": s.setPlaying(true); break;
        case "j": case "J": s.seek(s.playhead - 5e6); break;
        case "s": case "S": doSplit(); break;
        case "q": case "Q": doTrim("left"); break;
        case "w": case "W": doTrim("right"); break;
        case "ArrowUp": case "ArrowDown": {
          // a menu or a dialog uses these keys itself; a radio group only when the keyboard reached it, and then
          // src/web/ui/radio-keys.ts has already taken the key (capture phase): a radio the mouse picked keeps the cut points
          if (el.closest('[role="menu"], [role="listbox"], [role="dialog"]')) break;
          e.preventDefault();
          const to = cutPoint(s.project, s.playhead, e.key === "ArrowUp" ? -1 : 1);
          if (to !== null) s.seek(to);
          break;
        }
        case "ArrowLeft": e.preventDefault(); s.seek(s.playhead - (e.shiftKey ? 1e6 : 1e6 / fps)); break;
        case "ArrowRight": e.preventDefault(); s.seek(s.playhead + (e.shiftKey ? 1e6 : 1e6 / fps)); break;
        case "Home": s.seek(0); break;
        case "End": s.seek(projectDuration(s.project)); break;
        case "Delete": case "Backspace": e.preventDefault(); doDelete(e.shiftKey); break;
        case "Escape": s.select([]); break;
        case "=": case "+": s.setZoom(s.zoom * 1.25); break;
        case "-": s.setZoom(s.zoom / 1.25); break;
        default:
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [doSplit, doTrim, doDelete]);

  const ask = useCallback((text: string) => {
    if (surface !== "app") return;
    setSeed(text);
  }, [surface]);

  const commands = useMemo<Command[]>(() => {
    const s = () => useEditor.getState();
    const pid = projectId;
    return [
      { id: "play", title: t("editor.shell.cmd.play"), keys: "Space", run: () => s().setPlaying(!s().playing) },
      { id: "split", title: t("editor.shell.cmd.split"), keys: "S", run: () => doSplit() },
      { id: "split-all", title: t("editor.shell.cmd.splitAll"), keys: "⇧⌘B", run: () => doSplit(true) },
      { id: "trim-left", title: t("editor.shell.edit.trimLeft"), keys: "Q", run: () => doTrim("left") },
      { id: "trim-right", title: t("editor.shell.edit.trimRight"), keys: "W", run: () => doTrim("right") },
      { id: "delete", title: t("editor.shell.cmd.delete"), keys: "Del", run: () => doDelete() },
      { id: "undo", title: t("editor.shell.undo"), keys: "⌘Z", run: () => void s().undo() },
      { id: "redo", title: t("editor.shell.redo"), keys: "⇧⌘Z", run: () => void s().redo() },
      { id: "clean", title: t("editor.shell.cmd.clean"), hint: t("editor.shell.cmd.cleanHint"), run: () => s().setLeftTab("transcript") },
      { id: "captions", title: t("editor.shell.edit.regenCaptions"), run: () => void s().edit([{ type: "generateCaptions", maxChars: 16 }], t("editor.shell.edit.regenCaptions")) },
      { id: "import", title: t("editor.shell.cmd.import"), run: () => s().setLeftTab("media") },
      { id: "music", title: t("editor.shell.cmd.music"), run: () => s().setLeftTab("audio") },
      { id: "render", title: t("editor.shell.cmd.render"), run: () => void startExport(pid, "final") },
      { id: "jianying", title: t("editor.shell.cmd.jianying"), run: () => void startExport(pid, "draft") },
      { id: "chat-collapse", title: t("editor.shell.cmd.chatCollapse"), run: () => setCollapsed(!chatCollapsed) },
      { id: "panel-left", title: t("editor.shell.cmd.panelLeft"), hint: t("editor.shell.panel.leftHint"), run: () => togglePanel("left") },
      { id: "panel-inspector", title: t("editor.shell.cmd.panelInspector"), run: () => togglePanel("inspector") },
      { id: "panel-timeline", title: t("editor.shell.cmd.panelTimeline"), run: () => togglePanel("timeline") },
      { id: "chat-layout", title: t("editor.shell.cmd.chatLayout"), hint: t("editor.shell.cmd.chatLayoutHint"), run: toggleChatLayout },
      { id: "settings", title: t("editor.shell.settings"), keys: "⌘,", hint: t("editor.shell.cmd.settingsHint"), run: () => setSettings({}) },
      { id: "shortcuts", title: t("editor.shell.cmd.shortcuts"), keys: "⌘/", run: () => setSettings({ tab: "keys" }) },
      { id: "new-window", title: t("editor.shell.cmd.newWindow"), hint: t("editor.shell.cmd.newWindowHint"), run: () => openWindow() },
      { id: "this-in-window", title: t("editor.shell.cmd.thisInWindow"), hint: t("editor.shell.cmd.thisInWindowHint"), run: () => openWindow({ project: projectId }) },
    ];
  }, [projectId, doSplit, doTrim, doDelete, toggleChatLayout, chatCollapsed, setCollapsed, togglePanel]);

  useAppCommands({
    settings: () => setSettings({}),
    shortcuts: () => setSettings({ tab: "keys" }),
    "focus-chat": () => {
      if (!showChat) return;
      setCollapsed(false);
      requestAnimationFrame(() => dispatchEvent(new Event("aicut:focus-chat")));
    },
    "stop-ai": () => {
      const s = useEditor.getState();
      if (s.chatRunning && s.projectId) void api.stop(s.projectId);
    },
  });

  const storyboard = view === "storyboard";
  const canvasView = view === "canvas";
  // 分镜 and 画布 fill the area next to the chat, without the timeline
  const fullView = storyboard || canvasView;
  const chatPanel = <ChatPanel seed={seed} onSeedUsed={() => setSeed(null)} layout={chatFull || fullView ? "full" : "top"} onToggleLayout={toggleChatLayout} onCollapse={() => setCollapsed(true)} />;
  const chatRail = <ChatRail onOpen={() => setCollapsed(false)} />;
  /** the collapsed rail is not resizable, but it keeps the same 5px gap to the next panel as every other panel */
  const panelGap = <div className="panel-gap" aria-hidden="true" />;
  const inspectorDocked = panels.inspector && !compact;
  const workspace = (withChat: boolean) => {
    const cols = [
      ...(withChat ? (chatCollapsed ? ["40px", "5px"] : [`minmax(250px, ${chatW}px)`, "5px"]) : []),
      ...(panels.left ? [`minmax(240px, ${leftW}px)`, "5px"] : []),
      "minmax(320px, 1fr)",
      ...(inspectorDocked ? ["5px", `${inspW}px`] : []),
    ];
    return (
      <div className="workspace" style={{ gridTemplateColumns: cols.join(" ") }}>
        {withChat && (chatCollapsed ? chatRail : chatPanel)}
        {withChat && (chatCollapsed ? panelGap : <div className="resizer x" aria-label={t("editor.shell.resize.chat")} {...chatHandle} />)}
        {panels.left && (
          <>
            <section className="leftpane" aria-label={t("editor.shell.editPanel")}>
              <div className="tabs" role="tablist">
                {TABS.map((t) => {
                  const Icon = I[t.icon];
                  return (
                    <button key={t.id} role="tab" aria-selected={leftTab === t.id} className={leftTab === t.id ? "on" : ""} onClick={() => setLeftTab(t.id)} title={t.tip}>
                      <Icon size={14} /><span>{t.label}</span>
                    </button>
                  );
                })}
                <LeftExtraTabs />
                <button className="tabs-hide icon-btn ghost" aria-label={t("editor.shell.hideEditPanel")} title={t("editor.shell.hideEditPanel")} onClick={() => togglePanel("left")}><I.back size={14} /></button>
              </div>
              <div className="tab-body" role="tabpanel">
                {leftTab === "transcript" && <TranscriptPanel onAsk={ask} />}
                {leftTab === "media" && <MediaPanel />}
                {leftTab === "audio" && <AudioPanel />}
                {leftTab === "captions" && <CaptionsPanel />}
                {leftTab === "transitions" && <TransitionsPanel />}
                <LeftExtraPanels />
              </div>
            </section>
            <div className="resizer x" aria-label={t("editor.shell.resize.panel")} {...leftHandle} />
          </>
        )}
        <div className="center-col">
          <Preview />
          {(!inspectorDocked && hasSelection && panels.inspector) && <div className="inspector-float"><Inspector /></div>}
          {!panels.left && <button className="reopen-left" onClick={() => togglePanel("left")} title={t("editor.shell.showEditPanel")}><I.text size={14} />{t("editor.shell.reopenLeft")}</button>}
        </div>
        {inspectorDocked && <div className="resizer x" aria-label={t("editor.shell.resize.inspector")} {...inspHandle} />}
        {inspectorDocked && <Inspector />}
      </div>
    );
  };
  const layoutMenu = <LayoutMenu panels={panels} chatVisible={showChat ? !chatCollapsed : undefined} onToggle={togglePanel} onToggleChat={() => setCollapsed(!chatCollapsed)} />;
  // 资产: the same button in all three views, last in the slot (the bar is right-aligned) so it never moves;
  // the library is a drawer of the editor (src/web/canvas/AssetLibrary.tsx), dragging into the canvas only in 画布
  const topExtra = fullView ? <AssetsButton /> : <>{layoutMenu}<AssetsButton /></>;

  if (loadError) return <div className="center-msg"><strong>{t("editor.shell.loadError")}</strong><span className="muted">{loadError}</span><button className="btn" onClick={() => navigate(null)}>{t("editor.shell.backToList")}</button></div>;
  if (!project) return <div className="center-msg"><i className="spin lg" /></div>;

  return (
    <div className={`editor surface-${surface}`} style={{ gridTemplateRows: fullView || chatFull || !panels.timeline ? "48px minmax(0, 1fr)" : `48px minmax(0, 1fr) 5px ${tlH}px` }}
      onDragEnter={(e) => { if (!dragHasFiles(e)) return; dragDepth.current++; setDropping(true); }}
      onDragOver={(e) => { if (dragHasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } }}
      onDragLeave={(e) => { if (!dragHasFiles(e)) return; dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDropping(false); }}
      onDrop={(e) => { if (!dragHasFiles(e)) return; e.preventDefault(); dragDepth.current = 0; setDropping(false); void dropFiles(e.dataTransfer.files); }}>
      <TopBar onSettings={() => setSettings({})} onPalette={() => setPalette(true)} lead={<ViewSwitch view={view} onChange={setView} />} extra={topExtra} chatOpen={showChat && !chatCollapsed} />
      {/* AI 生成: the round button in the bottom-right corner (with the chat or opened from Codex) */}
      <GenerationDock projectId={project.id} />
      <AssetLibrary pid={project.id} canDrag={canvasView} />
      {fullView ? (
        <div className="body-full" style={{ gridTemplateColumns: !showChat ? "minmax(0, 1fr)" : chatCollapsed ? "40px 5px minmax(0, 1fr)" : `minmax(260px, ${chatW}px) 5px minmax(0, 1fr)` }}>
          {showChat && (chatCollapsed ? chatRail : chatPanel)}
          {showChat && (chatCollapsed ? panelGap : <div className="resizer x" aria-label={t("editor.shell.resize.chat")} {...chatHandle} />)}
          {canvasView ? <CanvasView projectId={project.id} /> : <StoryboardView projectId={project.id} onSay={ask} onTimeline={() => setView("timeline")} />}
        </div>
      ) : chatFull ? (
        <div className="body-full" style={{ gridTemplateColumns: `minmax(260px, ${chatW}px) 5px minmax(0, 1fr)` }}>
          {chatPanel}
          <div className="resizer x" aria-label={t("editor.shell.resize.chat")} {...chatHandle} />
          <div className="main-col" style={{ gridTemplateRows: panels.timeline ? `minmax(0, 1fr) 5px ${tlH}px` : "minmax(0, 1fr)" }}>
            {workspace(false)}
            {panels.timeline && <div className="resizer y" aria-label={t("editor.shell.resize.timeline")} {...tlHandle} />}
            {panels.timeline && <Timeline />}
          </div>
        </div>
      ) : (
        <>
          {workspace(showChat)}
          {panels.timeline && <div className="resizer y" aria-label={t("editor.shell.resize.timeline")} {...tlHandle} />}
          {panels.timeline && <Timeline />}
        </>
      )}
      {settings && <SettingsDialog tab={settings.tab} onClose={() => setSettings(null)} />}
      <ExportPanel />
      {palette && <CommandPalette commands={commands} onClose={() => setPalette(false)} onAsk={ask} />}
      {dropping && <div className="drop-veil" aria-hidden="true"><div><I.download size={28} /><b>{t("editor.shell.dropTitle")}</b><span>{t("editor.shell.dropHint")}</span></div></div>}
      <TooltipLayer />
    </div>
  );
}
