import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { isCoverTrack } from "../../core/cover.ts";
import { playable } from "../../core/playable.ts";
import { clipEnd, projectDuration, type Asset, type Clip, type Track } from "../../core/model.ts";
import { duckGain, duckLevel, speechSpans } from "../../core/speech-spans.ts";
import { formatById, masterFormatId, projectFormats, projectForFormat } from "../../core/visuals/formats.ts";
import { I } from "../components/icons.tsx";
import { CaptionLayer, TextLayer } from "../captions/CaptionView.tsx";
import { tc } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import "../styles/visuals.css";
import { MediaLayer } from "./MediaLayer.tsx";
import { BarLayer } from "../progressbar/BarLayer.tsx";
import { BarTools } from "../progressbar/BarTools.tsx";
import { TransitionFlashes } from "../transitions/preview.tsx";
import { FormatShape, OutputVersions } from "./OutputVersions.tsx";
import { Popover } from "./Popover.tsx";
import { Scrubber } from "./Scrubber.tsx";
import { CoverSelection } from "./CoverControls.tsx";
import { startCoverDrag } from "./coverDrag.ts";
import { CoverLayer } from "./CoverLayer.tsx";
import { SnapGuides } from "./SnapGuides.tsx";
import { showTalkTask, useTalkTask } from "./talkTask.ts";
import { startTextDrag } from "./textDrag.ts";
import { TextSelection } from "./TextSelection.tsx";
import { VisualOverlay, hitTest, startDrag } from "./VisualControls.tsx";
import { V } from "./vicons.tsx";
import { previewFormat, useVisual } from "./visualState.ts";
import { t as tr } from "../../core/i18n/index.ts";

// a clip in a transition stays up to 1 s past its end (src/web/transitions)
const PRELOAD_BEFORE = 1_100_000;
const PRELOAD_AFTER = 2_500_000;

/**
 * The transport row never pushes its last button (fullscreen) past the preview's edge: when its
 * buttons do not fit, the 多尺寸 label drops (icon only) until there is room again. A fixed width could not
 * tell — the row's length depends on the frame number and how many sizes the project has.
 */
function useCompactRow(ref: RefObject<HTMLDivElement | null>, deps: readonly unknown[]): boolean {
  const [compact, setCompact] = useState(false);
  // the row's width with its labels, and what dropping them saves (the buttons narrow too): measured, not guessed,
  // so the row cannot flip back and forth around the limit
  const full = useRef(0);
  const saved = useRef(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => {
      // every item in the row takes a gap, even the spacer and the size note that shrink to nothing
      const items = [...el.children].filter((k): k is HTMLElement => k instanceof HTMLElement && getComputedStyle(k).display !== "none");
      const fixed = items.filter((k) => !k.matches(".spacer, .pv-meta"));
      const s = getComputedStyle(el);
      const need = fixed.reduce((n, k) => n + k.offsetWidth, 0) + (items.length - 1) * parseFloat(s.columnGap || "0") + parseFloat(s.paddingLeft) + parseFloat(s.paddingRight);
      const labelled = [...el.querySelectorAll<HTMLElement>(".vz-btn-label")].some((l) => l.offsetWidth > 0);
      if (labelled) full.current = need;
      else if (full.current > need) saved.current = full.current - need;
      // a few pixels to spare, so the last button never sits on the edge
      setCompact((labelled ? need : need + saved.current) > el.clientWidth - 4);
    };
    check();
    const grow = new ResizeObserver(check);
    grow.observe(el);
    for (const k of el.children) grow.observe(k);
    return () => grow.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, ...deps]);
  return compact;
}

export function Preview() {
  const project = useEditor((s) => s.project)!;
  const playhead = useEditor((s) => s.playhead);
  const playing = useEditor((s) => s.playing);
  const setPlaying = useEditor((s) => s.setPlaying);
  const seek = useEditor((s) => s.seek);
  const flash = useEditor((s) => s.flash);
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [fullscreen, setFullscreen] = useState(false);
  // the 「AI 生成」 dock is not shown in fullscreen: a talking photo waiting for the user is said here
  const talk = useTalkTask(project.id);
  const talkWaits = talk.task?.status === "waiting" && !talk.job;
  const duration = projectDuration(project);
  // the previewed size version (null = the main version): a derived layout of the same edit
  const format = useVisual((s) => previewFormat(s, project.id));
  const setFormat = useVisual((s) => s.setFormat);
  const formats = projectFormats(project.settings);
  const transportRef = useRef<HTMLDivElement>(null);
  const compactRow = useCompactRow(transportRef, [formats.length, fullscreen]);
  const activeFormat = format && formats.includes(format) ? format : null;
  // what plays: switched-off clips are not drawn or heard (core/playable.ts)
  const view = useMemo(() => playable(activeFormat ? projectForFormat(project, activeFormat) : project), [project, activeFormat]);
  const { width: W, height: H, fps } = view.settings;
  const canvas = useMemo(() => ({ width: W, height: H }), [W, H]);
  const suppressClick = useRef(false);

  // master clock: external seeks while playing (timeline, transcript, keys) re-anchor the clock
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let anchorWall = performance.now();
    let anchorHead = useEditor.getState().playhead;
    let written = anchorHead;
    const tick = () => {
      const current = useEditor.getState().playhead;
      if (current !== written) { anchorWall = performance.now(); anchorHead = current; }
      const t = anchorHead + (performance.now() - anchorWall) * 1000;
      if (t >= duration) { seek(duration); setPlaying(false); return; }
      written = Math.round(t);
      useEditor.setState({ playhead: written });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, duration, seek, setPlaying]);

  useEffect(() => {
    // leaving fullscreen through the window (green button, swipe) may not send fullscreenchange: re-check on resize too
    const onChange = () => requestAnimationFrame(() => setFullscreen(document.fullscreenElement === rootRef.current));
    // F toggles fullscreen (plain key, not while typing)
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key.toLowerCase() !== "f" || e.metaKey || e.ctrlKey || e.altKey || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable) return;
      e.preventDefault();
      toggleFullscreenRef.current();
    };
    document.addEventListener("fullscreenchange", onChange);
    addEventListener("resize", onChange);
    addEventListener("keydown", onKey);
    return () => { document.removeEventListener("fullscreenchange", onChange); removeEventListener("resize", onChange); removeEventListener("keydown", onKey); };
  }, []);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const pad = document.fullscreenElement === rootRef.current ? 0 : 24;
      const s = Math.min((r.width - pad) / W, (r.height - pad) / H);
      setBox({ w: Math.max(0, W * s), h: Math.max(0, H * s) });
    };
    // the stage can be measured mid-transition (entering / leaving fullscreen animates the window): measure again
    // once the layout has settled, and on every window resize and fullscreen change
    const settle = () => requestAnimationFrame(() => { measure(); setTimeout(measure, 300); });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    addEventListener("resize", settle);
    document.addEventListener("fullscreenchange", settle);
    return () => { ro.disconnect(); removeEventListener("resize", settle); document.removeEventListener("fullscreenchange", settle); };
  }, [W, H]);

  const assets = useMemo(() => new Map(view.assets.map((a) => [a.id, a])), [view.assets]);
  const windowKey = Math.floor(playhead / 500_000);
  const mounted = useMemo(() => {
    const out: Array<{ clip: Clip; track: Track; asset: Asset; z: number }> = [];
    const n = view.tracks.length;
    view.tracks.forEach((t, i) => {
      if (t.kind === "caption" || t.kind === "text") return;
      for (const c of t.clips) {
        const a = c.assetId ? assets.get(c.assetId) : undefined;
        if (!a) continue;
        if (clipEnd(c) < playhead - PRELOAD_BEFORE || c.start > playhead + PRELOAD_AFTER) continue;
        out.push({ clip: c, track: t, asset: a, z: (n - i) * 10 });
      }
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, assets, windowKey]);

  // music ducking: the same curve as the export (core/speech-spans), from the speech that can be heard
  const spans = useMemo(() => speechSpans(playable(project)), [project.tracks, project.assets]); // eslint-disable-line react-hooks/exhaustive-deps
  const duck = duckGain(spans, playhead, duckLevel(project.settings));

  const scale = box.w / W || 0;
  const [dragHint, setDragHint] = useState<string | null>(null);

  /**
   * Click a caption to edit it in the captions panel, drag captions (all of them) to move them; a text layer moves like
   * a picture, with snapping and guide lines (textDrag), a click selects it.
   */
  const grab = (e: React.PointerEvent, clip: Clip, track: Track) => {
    if (e.button !== 0 || !frameRef.current) return;
    if (track.kind === "text") {
      startTextDrag(e, { view, format: activeFormat, clip, track, frame: frameRef.current, k: scale, handle: "move", onEnd: (moved) => { if (!moved) useEditor.getState().select([clip.id]); } });
      return;
    }
    e.stopPropagation();
    const frame = frameRef.current.getBoundingClientRect();
    const sx = e.clientX;
    const sy = e.clientY;
    const start = useEditor.getState().project!;
    const y0 = view.settings.captionStyle.y;
    let moved = false;
    let y = y0;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
      moved = true;
      if (playing) setPlaying(false);
      const p = useEditor.getState().project!;
      y = Math.round(Math.min(0.98, Math.max(0.08, y0 + (ev.clientY - sy) / frame.height)) * 1000) / 1000;
      useEditor.setState({ project: activeFormat
        ? { ...p, settings: { ...p.settings, formats: (p.settings.formats ?? []).map((f) => (f.id === activeFormat ? { ...f, captionY: y } : f)) } }
        : { ...p, settings: { ...p.settings, captionStyle: { ...p.settings.captionStyle, y } } } });
      setDragHint(tr("editor.preview.captionPos", { pct: Math.round(y * 100) }));
    };
    const up = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      setDragHint(null);
      const st = useEditor.getState();
      if (!moved) { st.revealCaption(clip.id); return; }
      if (activeFormat) {
        // size version: only this size's caption position changes
        const fmts = st.project!.settings.formats ?? [];
        void st.edit([{ type: "updateSettings", patch: { formats: fmts.map((f) => (f.id === activeFormat ? { ...f, captionY: y } : f)) } }], tr("editor.preview.captionMoveFormat", { format: activeFormat }));
        useEditor.setState({ project: start });
        return;
      }
      void st.edit([{ type: "setCaptionStyle", style: { y } }], tr("editor.preview.captionMove"));
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };
  // covers over what is burned into the picture (core/cover.ts), at their track's place among the pictures
  const covers = view.tracks.flatMap((t, i) => (isCoverTrack(t) && !t.hidden ? t.clips.filter((c) => c.cover && playhead >= c.start && playhead < clipEnd(c)).map((c) => ({ c, z: (view.tracks.length - i) * 10 })) : []));
  const texts = view.tracks.flatMap((t, i) => (t.kind === "caption" || t.kind === "text") && !t.hidden ? t.clips.filter((c) => playhead >= c.start && playhead < clipEnd(c)).map((c) => ({ c, t, z: (view.tracks.length - i) * 10 + 5 })) : []);
  const frame = Math.round((playhead / 1e6) * fps);
  const empty = !project.tracks.some((t) => t.clips.length);

  // the whole preview goes fullscreen (picture + transport): the stage grows and the picture is re-fitted to it
  const toggleFullscreenRef = useRef(() => {});
  const toggleFullscreen = () => {
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else el.requestFullscreen().catch((e: unknown) => useEditor.getState().toast({ tone: "error", text: tr("editor.preview.fullscreenFail", { reason: e instanceof Error ? e.message : String(e) }) }));
  };
  toggleFullscreenRef.current = toggleFullscreen;

  return (
    <div className={`preview ${fullscreen ? "is-fullscreen" : ""}`} ref={rootRef}>
      <div className="preview-stage" ref={stageRef} onClick={() => {
        if (suppressClick.current) { suppressClick.current = false; return; }
        if (useVisual.getState().eatClick) { useVisual.setState({ eatClick: false }); return; }
        setPlaying(!playing);
      }}>
        <div className="pv-holder" style={{ width: box.w, height: box.h }}>
          <div className="pv-frame" ref={frameRef} style={{ width: box.w, height: box.h, ...(project.settings.background ? { background: project.settings.background } : {}) }} onPointerDown={(e) => {
            // a click on a picture-in-picture selects it (and can drag it); elsewhere the click plays / pauses
            if (e.button !== 0 || !frameRef.current || !scale) return;
            const r = frameRef.current.getBoundingClientRect();
            const px = (e.clientX - r.left) / scale;
            const py = (e.clientY - r.top) / scale;
            const hit = hitTest(view, playhead, px, py);
            if (!hit) {
              // a cover under the hand (the topmost): select it and move it
              const cv = [...covers].sort((a, b) => b.z - a.z).find(({ c }) => px >= c.cover!.x * W && px <= (c.cover!.x + c.cover!.w) * W && py >= c.cover!.y * H && py <= (c.cover!.y + c.cover!.h) * H);
              if (!cv) return;
              suppressClick.current = true;
              useEditor.getState().select([cv.c.id]);
              startCoverDrag(e, { view, clipId: cv.c.id, cover: cv.c.cover!, frame: frameRef.current, k: scale, handle: "move" });
              return;
            }
            suppressClick.current = true;
            useEditor.getState().select([hit.clip.id]);
            startDrag(e, view, activeFormat, hit, "move", scale, (moved) => { if (!moved) useVisual.getState().setTools(true); });
          }}>
            {mounted.map(({ clip, track, asset, z }) => (
              <MediaLayer key={clip.id} clip={clip} asset={asset} track={track} projectId={project.id} zIndex={z} duck={duck} canvas={canvas} k={scale} />
            ))}
            {covers.map(({ c, z }) => <CoverLayer key={c.id} clip={c as Clip & { cover: NonNullable<Clip["cover"]> }} zIndex={z} canvas={canvas} background={view.settings.background} k={scale} />)}
            <TransitionFlashes project={view} playhead={playhead} z={(t) => (view.tracks.length - view.tracks.indexOf(t)) * 10} />
            <BarLayer view={view} playhead={playhead} k={scale} />
            {texts.map(({ c, t, z }) => {
              const isFlash = Boolean(flash?.ids.has(c.id) && Date.now() - flash.at < 1500);
              return t.kind === "caption"
                ? <CaptionLayer key={c.id} clip={c} project={view} t={playhead - c.start} scale={scale} zIndex={z} flash={isFlash} onGrab={(e) => grab(e, c, t)} />
                : <TextLayer key={c.id} clip={c} track={t} project={view} t={playhead - c.start} scale={scale} zIndex={z} flash={isFlash} onGrab={(e) => grab(e, c, t)} />;
            })}
            {dragHint && <div className="pv-drag-hint">{dragHint}</div>}
            {empty && <div className="pv-empty"><I.film size={28} /><span>{tr("editor.preview.empty")}</span></div>}
          </div>
          {activeFormat && <div className="pv-format-badge" title={tr("editor.preview.formatBadgeTip", { id: activeFormat })}><FormatShape f={formatById(activeFormat)!} size={12} />{tr("editor.preview.formatBadge", { id: activeFormat, name: formatById(activeFormat)!.name })}<button onClick={(e) => { e.stopPropagation(); setFormat(project.id, null); }} title={tr("editor.preview.backToMain")}>{tr("editor.preview.backToMain")}</button></div>}
          <VisualOverlay view={view} format={activeFormat} canvas={canvas} k={scale} frameW={box.w} frameH={box.h} />
          <TextSelection view={view} format={activeFormat} frameRef={frameRef} k={scale} />
          <CoverSelection view={view} frameRef={frameRef} k={scale} />
          <SnapGuides k={scale} />
          <BarTools view={view} k={scale} frameW={box.w} frameH={box.h} />
        </div>
      </div>
      <Scrubber duration={duration} />
      <div className={`transport ${compactRow ? "compact" : ""}`} ref={transportRef}>
        <button className="icon-btn play" aria-label={playing ? tr("editor.preview.pause") : tr("editor.preview.play")} onClick={() => setPlaying(!playing)}>
          {playing ? <I.pause size={18} /> : <I.play size={18} />}
        </button>
        <span className="tc"><b>{tc(playhead)}</b><i>/ {tc(duration)}</i></span>
        <span className="tc-frame" title={tr("editor.preview.frameTip")}>F{frame}</span>
        <span className="spacer" />
        {formats.length > 1 && (
          <div className="pv-formats" role="group" aria-label={tr("editor.preview.formatsGroup")}>
            {formats.map((id) => {
              const f = formatById(id)!;
              const on = (activeFormat ?? masterFormatId(project.settings)) === id;
              return <button key={id} className={on ? "on" : ""} aria-pressed={on} title={tr("editor.preview.formatTip", { id, name: f.name, main: id === masterFormatId(project.settings), platforms: f.platforms })} onClick={() => setFormat(project.id, id === masterFormatId(project.settings) ? null : id)}><FormatShape f={f} size={11} />{id}</button>;
            })}
          </div>
        )}
        {/* the size menu opens outside the preview: not available in fullscreen */}
        {!fullscreen && (
          <>
          <Popover title={tr("editor.preview.sizesTitle")} className="vz-pop-versions" align="right" button={({ open, toggle }) => (
            <button className={`btn sm ghost ${open ? "on" : ""}`} onClick={toggle} title={tr("editor.preview.sizesTip")}><V.formats size={15} /><span className="vz-btn-label">{formats.length > 1 ? tr("editor.preview.sizes") : tr("editor.preview.sizesMulti")}</span></button>
          )}>
            <OutputVersions projectId={project.id} />
          </Popover>
          </>
        )}
        {fullscreen && talkWaits && <button className="btn sm ai" title={tr("editor.preview.talkWaitingTip")} onClick={() => { void document.exitFullscreen(); showTalkTask(); }}><V.sparkle size={14} />{tr("editor.preview.talkWaiting")}</button>}
        <span className="muted small pv-meta">{W}×{H} · {fps}fps</span>
        <button className={`icon-btn ghost ${fullscreen ? "on" : ""}`} aria-pressed={fullscreen} aria-label={fullscreen ? tr("editor.preview.exitFullscreen") : tr("editor.preview.fullscreen")} title={fullscreen ? tr("editor.preview.exitFullscreenTip") : tr("editor.preview.fullscreenTip")} onClick={toggleFullscreen}><I.fullscreen /></button>
      </div>
    </div>
  );
}
