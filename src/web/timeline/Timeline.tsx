import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { clipEnd, findClip, projectDuration, type Clip, type Track, type TrackKind } from "../../core/model.ts";
import { duckLevel, ducks, speechSpans } from "../../core/speech-spans.ts";
import { ContextMenu, type MenuEntry } from "../components/ContextMenu.tsx";
import { I } from "../components/icons.tsx";
import { tc } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { isMac } from "../lib/shortcuts.ts";
import { tipOr } from "../lib/read-only.ts";
import { ClipView } from "./ClipView.tsx";
import { GenerationMenu } from "../generate/ClipGeneration.tsx";
import { MIN_PAST, pastFile, type PastFile } from "../../core/generate/extend.ts";
import { ExtendMenu, PastFileMark } from "../generate/ExtendMenu.tsx";
import { BarSeams } from "../progressbar/BarSeams.tsx";
import { TransitionMarks } from "../transitions/TimelineMarks.tsx";
import { useTransitionUi } from "../transitions/state.ts";
import { toggleTransitionOps } from "../../core/transitions/ops.ts";
import { useGenerationVersions } from "../generate/hooks.ts";
import { ASSET_MIME, placeAssetOps } from "../panels/MediaPanel.tsx";
import { talkMenu } from "../preview/talkMenu.tsx";
import { HScrollbar } from "./HScrollbar.tsx";
import { TrackHead } from "./TrackHead.tsx";
import { family, shownTracks } from "./track-order.ts";
import { useTrackDrag } from "./useTrackDrag.ts";
import { t as tr } from "../../core/i18n/index.ts";
import "./tracks.css";

const LANE_H: Record<TrackKind, number> = { caption: 30, text: 30, overlay: 44, video: 58, voice: 40, music: 40, sfx: 34 };
const SNAP_PX = 8;
/** following the playhead like 剪映: the page turns this close to the right edge… */
const PAGE_EDGE = 24;
/** …and the playhead lands this far from the left edge */
const PAGE_LEAD = 48;
/** scrolling by hand pauses the following for this long, to look around while it plays */
const HAND_PAUSE_MS = 2500;

type DragMode = "move" | "trim-start" | "trim-end";
interface Drag { clipId: string; trackId: string; mode: DragMode; startX: number; deltaUs: number; targetTrackId: string; moved: boolean; past?: PastFile | null }

/**
 * The ruler: it stays at the top while the tracks scroll up and down (像表头一样固定在顶部), and moves
 * sideways with them. The playhead's handle is drawn in it; the playhead's line runs down through the tracks.
 */
function Ruler({ duration, zoom, onScrub }: { duration: number; zoom: number; onScrub: (e: React.PointerEvent) => void }) {
  const seconds = duration / 1e6 + 10;
  const step = zoom > 160 ? 1 : zoom > 60 ? 2 : zoom > 25 ? 5 : zoom > 10 ? 10 : 30;
  const ticks: number[] = [];
  for (let s = 0; s <= seconds; s += step) ticks.push(s);
  return (
    <div className="ruler" onPointerDown={onScrub} style={{ width: seconds * zoom }}>
      {ticks.map((s) => (
        <span key={s} className="tick" style={{ transform: `translateX(${s * zoom}px)` }}>
          <i>{s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : `${s}s`}</i>
        </span>
      ))}
      <PlayheadHandle zoom={zoom} />
    </div>
  );
}

function TimecodeLabel() {
  const playhead = useEditor((s) => s.playhead);
  return <span className="tl-tc">{tc(playhead)}</span>;
}

/** The playhead's line through the tracks (its handle is in the ruler, which stays on top). */
function Playhead({ zoom }: { zoom: number }) {
  const playhead = useEditor((s) => s.playhead);
  return <div className="playhead" style={{ transform: `translateX(${(playhead / 1e6) * zoom}px)` }} aria-hidden="true" />;
}

function PlayheadHandle({ zoom }: { zoom: number }) {
  const playhead = useEditor((s) => s.playhead);
  return <div className="playhead-handle" style={{ transform: `translateX(${(playhead / 1e6) * zoom}px)` }} aria-hidden="true"><span /></div>;
}

export function Timeline() {
  const project = useEditor((s) => s.project)!;
  const zoom = useEditor((s) => s.zoom);
  const setZoom = useEditor((s) => s.setZoom);
  const selection = useEditor((s) => s.selection);
  const readOnly = useEditor((s) => s.readOnly);
  const select = useEditor((s) => s.select);
  const seek = useEditor((s) => s.seek);
  const edit = useEditor((s) => s.edit);
  const flash = useEditor((s) => s.flash);
  const playing = useEditor((s) => s.playing);
  // the body scrolls both ways: the ruler sticks to its top, the track names to its left
  const scrollRef = useRef<HTMLDivElement>(null);
  const headsRef = useRef<HTMLDivElement>(null);
  /** How wide the lanes show: the body less the track names on its left. */
  const lanesWidth = (el: HTMLElement) => el.clientWidth - (headsRef.current?.offsetWidth ?? 0);
  const [drag, setDrag] = useState<Drag | null>(null);
  // generated clips: their version badge and right-click menu (src/web/generate)
  const gens = useGenerationVersions(project.id);
  const [genMenu, setGenMenu] = useState<{ x: number; y: number; clipId: string; assetId: string } | null>(null);
  const closeGenMenu = useCallback(() => setGenMenu(null), []);
  // a video clip's edge dragged past the end (or start) of its file: 「AI 接着生成 / 放慢补上」 (src/web/generate/ExtendMenu.tsx)
  const [extendAsk, setExtendAsk] = useState<{ clipId: string; side: "start" | "end"; extra: number; x: number; y: number } | null>(null);
  const closeExtend = useCallback(() => setExtendAsk(null), []);
  // any other clip with a file behind it: 让照片说话, split, delete (right-click, or ⋯ on the selected clip)
  const [clipMenu, setClipMenu] = useState<{ x: number; y: number; clip: Clip } | null>(null);
  const closeClipMenu = useCallback(() => setClipMenu(null), []);
  const genClip = genMenu ? findClip(project, genMenu.clipId)?.clip : undefined;
  const onClipMenu = useCallback((e: React.MouseEvent, clip: Clip) => {
    e.preventDefault();
    // a right-click inside a selection of several keeps them (停用 / 启用 acts on all of them)
    if (!useEditor.getState().selection.includes(clip.id)) select([clip.id]);
    if (clip.assetId && gens[clip.assetId]) setGenMenu({ x: e.clientX, y: e.clientY, clipId: clip.id, assetId: clip.assetId });
    else setClipMenu({ x: e.clientX, y: e.clientY, clip });
  }, [gens, select]);

  /**
   * 停用 / 启用 the selected clips (V, as in 剪映): a switched-off clip stays in place but is not played,
   * shown or exported, to compare the edit with and without it. Some on: all off; all off: all back on. One undo step.
   */
  const toggleDisabled = useCallback(() => {
    const s = useEditor.getState();
    // a selected transition (it and a clip selection never go together): its own switch (core/transitions/ops.ts)
    const transition = useTransitionUi.getState().selected;
    if (transition && s.project) {
      const ops = toggleTransitionOps(s.project, transition);
      const was = findClip(s.project, transition)?.clip.transition?.disabled;
      if (ops.length) void s.edit(ops, was ? tr("editor.timeline.undo.transitionOn") : tr("editor.timeline.undo.transitionOff"));
      return;
    }
    const clips = s.project ? s.selection.map((id) => findClip(s.project!, id)?.clip).filter((c): c is Clip => Boolean(c)) : [];
    if (!clips.length) return;
    const off = clips.some((c) => !c.disabled);
    void s.edit([{ type: "setClipsDisabled", clipIds: clips.map((c) => c.id), disabled: off }], tr(off ? "editor.timeline.undo.disableClips" : "editor.timeline.undo.enableClips", { n: clips.length }));
  }, []);
  useEffect(() => {
    // the timeline is only there in the timeline view, so V never acts on clips out of sight
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== "v" && e.key !== "V") || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement;
      if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable) return;
      e.preventDefault();
      toggleDisabled();
    };
    const onAsk = () => toggleDisabled();
    addEventListener("keydown", onKey);
    addEventListener("aicut:toggle-disabled", onAsk);
    return () => { removeEventListener("keydown", onKey); removeEventListener("aicut:toggle-disabled", onAsk); };
  }, [toggleDisabled]);
  /** The 停用 / 启用 menu entry for what is selected. */
  const disableEntry = (): MenuEntry => {
    const s = useEditor.getState();
    const clips = s.project ? s.selection.map((id) => findClip(s.project!, id)?.clip).filter((c): c is Clip => Boolean(c)) : [];
    const off = clips.some((c) => !c.disabled);
    return { label: off ? tr("editor.timeline.disableClip") : tr("editor.timeline.enableClip"), icon: off ? <I.eyeOff size={14} /> : <I.eye size={14} />, hint: "V", onSelect: toggleDisabled };
  };
  const [snap, setSnap] = useState(true);
  const [snapLine, setSnapLine] = useState<number | null>(null);
  const duration = projectDuration(project);
  const assets = useMemo(() => new Map(project.assets.map((a) => [a.id, a])), [project.assets]);
  /** the part of a trim that goes past the clip's file (video only): drawn striped, then the clip stops at the file */
  const beyondFile = (clip: Clip, track: Track, side: "start" | "end", to: number): PastFile | null => {
    const a = clip.assetId ? assets.get(clip.assetId) : undefined;
    return a?.kind === "video" ? pastFile(track, clip, a.duration, side, to) : null;
  };
  const sel = useMemo(() => new Set(selection), [selection]);
  const [flashOn, setFlashOn] = useState(false);

  useEffect(() => {
    if (!flash) return;
    setFlashOn(true);
    const t = setTimeout(() => setFlashOn(false), 1800);
    return () => clearTimeout(t);
  }, [flash]);

  // The playhead stays in view, as in 剪映. While playing: when it reaches the right edge the timeline turns a
  // page at once (no smooth scrolling: restarted every few frames it never caught up), so it walks across the
  // view again from the left. When it jumps out of view while paused (preview seek bar, a caption line, ←/→):
  // it comes back to the middle. Scrolling by hand pauses the following for a moment.
  const follow = useRef({ expected: 0, handAt: -Infinity, scrubbing: false });
  const scrollTimeline = useCallback((left: number) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollLeft = Math.max(0, left);
    follow.current.expected = el.scrollLeft;
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // any scroll we did not make ourselves is the user's (wheel, trackpad, the scrollbar)
    const onScroll = () => {
      if (Math.abs(el.scrollLeft - follow.current.expected) <= 1) return;
      follow.current.expected = el.scrollLeft;
      follow.current.handAt = performance.now();
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const el = scrollRef.current;
      if (el && performance.now() - follow.current.handAt > HAND_PAUSE_MS) {
        const { playhead, zoom: z } = useEditor.getState();
        const x = (playhead / 1e6) * z;
        if (x > el.scrollLeft + lanesWidth(el) - PAGE_EDGE || x < el.scrollLeft) scrollTimeline(x - PAGE_LEAD);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, scrollTimeline]);

  useEffect(() => useEditor.subscribe((s, prev) => {
    const el = scrollRef.current;
    if (!el || s.playing || s.playhead === prev.playhead || follow.current.scrubbing) return;
    const x = (s.playhead / 1e6) * s.zoom;
    if (x < el.scrollLeft || x > el.scrollLeft + lanesWidth(el)) scrollTimeline(x - lanesWidth(el) / 2);
  }), [scrollTimeline]);

  // Zooming keeps the playhead where it is on screen (the middle when it was out of view), as 剪映 does; the
  // ctrl-wheel zooms around the pointer and 「适应」 starts from 0 instead (they set the anchor).
  const zoomAnchor = useRef<{ us: number; at: number } | null>(null);
  const zoomBefore = useRef(zoom);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const before = zoomBefore.current;
    zoomBefore.current = zoom;
    if (!el || before === zoom) return;
    let anchor = zoomAnchor.current;
    zoomAnchor.current = null;
    if (!anchor) {
      const us = useEditor.getState().playhead;
      // where the lanes were before this zoom (reading scrollLeft now may already be clamped to the new width)
      const at = (us / 1e6) * before - follow.current.expected;
      anchor = { us, at: at >= 0 && at <= lanesWidth(el) ? at : lanesWidth(el) / 2 };
    }
    scrollTimeline((anchor.us / 1e6) * zoom - anchor.at);
  }, [zoom, scrollTimeline]);
  const zoomAround = (value: number, anchor: { us: number; at: number }) => {
    const next = Math.max(8, Math.min(600, value)); // the store's limits
    if (next === zoom) return;
    zoomAnchor.current = anchor;
    setZoom(next);
  };

  /** Where the lanes start on screen: right of the track names. */
  const lanesLeft = () => scrollRef.current!.getBoundingClientRect().left + (headsRef.current?.offsetWidth ?? 0);
  const timeAt = useCallback((clientX: number) => {
    const el = scrollRef.current!;
    return Math.max(0, ((clientX - lanesLeft() + el.scrollLeft) / zoom) * 1e6);
  }, [zoom]); // eslint-disable-line react-hooks/exhaustive-deps

  const scrub = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const target = e.currentTarget as HTMLElement;
    try { target.setPointerCapture(e.pointerId); } catch { /* synthetic events have no active pointer */ }
    follow.current.scrubbing = true;
    seek(timeAt(e.clientX));
    const move = (ev: PointerEvent) => seek(timeAt(ev.clientX));
    const up = () => {
      follow.current.scrubbing = false;
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  const snapPoints = useCallback((exclude: string) => {
    const pts = [0, useEditor.getState().playhead];
    for (const t of project.tracks) for (const c of t.clips) if (c.id !== exclude) pts.push(c.start, clipEnd(c));
    return pts;
  }, [project.tracks]);

  const snapUs = (us: number, exclude: string): number => {
    if (!snap) return us;
    let best = us;
    let bestPx = SNAP_PX;
    for (const p of snapPoints(exclude)) {
      const d = Math.abs(((p - us) / 1e6) * zoom);
      if (d < bestPx) { bestPx = d; best = p; }
    }
    setSnapLine(best !== us ? best : null);
    return best;
  };

  const onClipDown = (e: React.PointerEvent, clip: Clip, mode: DragMode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const track = project.tracks.find((t) => t.clips.some((c) => c.id === clip.id))!;
    if (e.altKey && clip.group) select(project.tracks.flatMap((t) => t.clips).filter((c) => c.group === clip.group).map((c) => c.id)); // the whole packaging set
    // add to the selection: Shift, ⌘ on a Mac, Ctrl elsewhere (on a Mac Ctrl-click is the context menu)
    else if (e.shiftKey || e.metaKey || (!isMac && e.ctrlKey)) select(sel.has(clip.id) ? selection.filter((x) => x !== clip.id) : [...selection, clip.id]);
    else if (!sel.has(clip.id)) select([clip.id]);
    if (track.locked) return;
    const startX = e.clientX;
    const d: Drag = { clipId: clip.id, trackId: track.id, mode, startX, deltaUs: 0, targetTrackId: track.id, moved: false };
    setDrag(d);
    const el = e.currentTarget as HTMLElement;
    try { el.setPointerCapture(e.pointerId); } catch { /* synthetic events have no active pointer */ }
    const move = (ev: PointerEvent) => {
      const rawDelta = ((ev.clientX - startX) / zoom) * 1e6;
      if (!d.moved && Math.abs(ev.clientX - startX) < 3) return;
      d.moved = true;
      if (mode === "move") {
        const snappedStart = snapUs(Math.max(0, clip.start + rawDelta), clip.id);
        const snappedEnd = snapUs(clip.start + rawDelta + clip.duration, clip.id);
        d.deltaUs = Math.abs(snappedStart - (clip.start + rawDelta)) <= Math.abs(snappedEnd - (clip.start + rawDelta + clip.duration))
          ? snappedStart - clip.start
          : snappedEnd - clip.duration - clip.start;
        d.deltaUs = Math.max(-clip.start, d.deltaUs);
        const hit = document.elementsFromPoint(ev.clientX, ev.clientY).find((n) => (n as HTMLElement).dataset?.track) as HTMLElement | undefined;
        const targetKind = project.tracks.find((t) => t.id === hit?.dataset.track)?.kind;
        if (hit?.dataset.track && targetKind && family(targetKind) === family(track.kind)) d.targetTrackId = hit.dataset.track;
      } else if (mode === "trim-start") {
        const to = snapUs(Math.max(0, clip.start + rawDelta), clip.id);
        d.deltaUs = Math.min(to - clip.start, clip.duration - 33_000);
        d.past = beyondFile(clip, track, "start", clip.start + d.deltaUs);
      } else {
        const to = snapUs(clipEnd(clip) + rawDelta, clip.id);
        d.deltaUs = Math.max(to - clipEnd(clip), 33_000 - clip.duration);
        d.past = beyondFile(clip, track, "end", clipEnd(clip) + d.deltaUs);
      }
      setDrag({ ...d });
    };
    const cancel = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", cancel);
      setDrag(null);
      setSnapLine(null);
    };
    const up = async (ev: PointerEvent) => {
      cancel();
      if (!d.moved) { seek(timeAt(startX)); return; }
      if (d.past && mode !== "move") {
        // as far as the file goes, then the menu for the rest (a slip of the mouse past the end just reaches it)
        const { side, reach, extra } = d.past;
        if (reach !== (side === "end" ? clipEnd(clip) : clip.start)) await edit([{ type: "trimClip", clipId: clip.id, side, to: reach }], side === "end" ? tr("editor.timeline.undo.trimEnd") : tr("editor.timeline.undo.trimStart"));
        if (extra >= MIN_PAST) setExtendAsk({ clipId: clip.id, side, extra, x: ev.clientX, y: ev.clientY });
        return;
      }
      const delta = Math.round(d.deltaUs);
      if (mode === "move" && (delta !== 0 || d.targetTrackId !== d.trackId)) {
        await edit([{ type: "moveClip", clipId: clip.id, start: clip.start + delta, trackId: d.targetTrackId !== d.trackId ? d.targetTrackId : undefined }], tr("editor.timeline.undo.moveClip"));
      } else if (mode === "trim-start" && delta !== 0) {
        await edit([{ type: "trimClip", clipId: clip.id, side: "start", to: clip.start + delta }], tr("editor.timeline.undo.trimStart"));
      } else if (mode === "trim-end" && delta !== 0) {
        await edit([{ type: "trimClip", clipId: clip.id, side: "end", to: clipEnd(clip) + delta }], tr("editor.timeline.undo.trimEnd"));
      }
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", cancel);
  };

  const virtualClip = (c: Clip): Clip => {
    if (!drag || drag.clipId !== c.id || !drag.moved) return c;
    // past the file the clip stops at its end; the rest is drawn striped
    const delta = drag.past ? (drag.mode === "trim-start" ? drag.past.reach - c.start : drag.past.reach - clipEnd(c)) : drag.deltaUs;
    if (drag.mode === "trim-start") return { ...c, start: c.start + delta, duration: c.duration - delta, in: c.in + delta * c.speed };
    if (drag.mode === "trim-end") return { ...c, duration: c.duration + delta };
    return c;
  };

  // the music ducking curve drawn on music clips; follows the 「说话时音乐降到」 slider while it is dragged
  const spans = useMemo(() => speechSpans(project), [project.tracks, project.assets]); // eslint-disable-line react-hooks/exhaustive-deps
  const duckTo = duckLevel(project.settings);
  const duckOf = useMemo(() => ({ spans, to: duckTo }), [spans, duckTo]);
  const visibleTracks = shownTracks(project.tracks);
  const trackDrag = useTrackDrag(visibleTracks);
  // where a dragged track would land: under the ruler, after the shown tracks above the slot
  const dropTop = trackDrag.drag?.slot != null ? 26 + visibleTracks.slice(0, trackDrag.drag.slot).reduce((h, t) => h + LANE_H[t.kind], 0) : null;
  const contentW = (duration / 1e6 + 10) * zoom;

  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    zoomAround(zoom * (e.deltaY < 0 ? 1.12 : 0.89), { us: timeAt(e.clientX), at: e.clientX - lanesLeft() });
  };

  // React wheel listeners are passive; pinch/ctrl-zoom needs preventDefault, so attach natively
  const wheelRef = useRef(onWheel);
  wheelRef.current = onWheel;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const h = (e: WheelEvent) => wheelRef.current(e);
    el.addEventListener("wheel", h, { passive: false });
    return () => el.removeEventListener("wheel", h);
  }, []);

  const fit = () => {
    const el = scrollRef.current;
    if (!el || !duration) return;
    zoomAround((lanesWidth(el) - 40) / (duration / 1e6), { us: 0, at: 0 });
    scrollTimeline(0);
  };

  return (
    <div className="timeline" aria-label={tr("editor.timeline.title")}>
      <div className="tl-toolbar">
        <button className="icon-btn" aria-label={tr("editor.timeline.splitAria")} disabled={Boolean(readOnly)} title={tipOr(readOnly, tr("editor.timeline.split"), tr("editor.timeline.splitTip"))} onClick={() => dispatchEvent(new CustomEvent("aicut:split"))}><I.split /></button>
        <button className="icon-btn" aria-label={tr("editor.timeline.deleteAria")} title={tipOr(readOnly, tr("editor.timeline.delete"), tr("editor.timeline.deleteTip"))} disabled={!selection.length || Boolean(readOnly)} onClick={() => dispatchEvent(new CustomEvent("aicut:delete"))}><I.trash /></button>
        <button className={`icon-btn ${snap ? "on" : ""}`} aria-pressed={snap} title={tr("editor.timeline.snap")} aria-label={tr("editor.timeline.snap")} onClick={() => setSnap(!snap)}><I.magnet /></button>
        <TimecodeLabel />
        <span className="spacer" />
        <button className="icon-btn ghost" aria-label={tr("editor.timeline.zoomOut")} onClick={() => setZoom(zoom / 1.4)}><I.zoomOut /></button>
        <input className="zoom" type="range" min={8} max={600} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} aria-label={tr("editor.timeline.zoom")} />
        <button className="icon-btn ghost" aria-label={tr("editor.timeline.zoomIn")} onClick={() => setZoom(zoom * 1.4)}><I.zoomIn /></button>
        <button className="btn sm ghost" onClick={fit}>{tr("editor.timeline.fit")}</button>
      </div>
      <div className="tl-body" ref={scrollRef}>
        <div className="tl-heads" ref={headsRef}>
          <div className="tl-head-spacer" />
          {visibleTracks.map((t) => (
            <TrackHead key={t.id} track={t} height={LANE_H[t.kind]} shown={visibleTracks} dragging={trackDrag.drag?.trackId === t.id} onDragStart={trackDrag.start} />
          ))}
          {dropTop !== null && <div className="tl-drop-line" style={{ top: dropTop }} aria-hidden="true" />}
        </div>
        <div className="tl-scroll">
          <div className="tl-content" style={{ width: contentW }}>
            <Ruler duration={duration} zoom={zoom} onScrub={scrub} />
            {visibleTracks.map((t) => (
              <div key={t.id} className={`lane k-${t.kind} ${trackDrag.drag?.trackId === t.id ? "lifting" : ""} ${t.locked ? "locked" : ""} ${t.hidden || t.muted ? "dim" : ""} ${drag && drag.targetTrackId === t.id && drag.trackId !== t.id ? "drop" : ""}`} style={{ height: LANE_H[t.kind] }} data-track={t.id} onPointerDown={(e) => { select([]); scrub(e); }}
                onDragOver={(e) => { if (e.dataTransfer.types.includes(ASSET_MIME)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } }}
                onDrop={(e) => {
                  const id = e.dataTransfer.getData(ASSET_MIME);
                  const a = id ? assets.get(id) : undefined;
                  if (!a) return;
                  e.preventDefault();
                  const fits = family(t.kind) === (a.kind === "audio" ? "audio" : "visual");
                  void edit(placeAssetOps(a, Math.round(snapUs(timeAt(e.clientX), "")), fits ? t.id : undefined), tr("editor.timeline.undo.addAsset", { name: a.name }));
                  setSnapLine(null);
                }}>
                {t.clips.map((c) => {
                  const vc = virtualClip(c);
                  const isFlash = flashOn && flash?.ids.has(c.id) ? (flash.ai ? "ai" : "user") : null;
                  return (
                    <ClipView key={c.id} clip={vc} track={t} asset={c.assetId ? assets.get(c.assetId) : undefined} projectId={project.id} zoom={zoom} height={LANE_H[t.kind] - 6}
                      selected={sel.has(c.id)} flash={isFlash} dragOffset={drag?.clipId === c.id && drag.mode === "move" && drag.moved ? (drag.deltaUs / 1e6) * zoom : 0} onPointerDown={onClipDown}
                      gen={c.assetId ? gens[c.assetId] : undefined} onContextMenu={onClipMenu} duck={duckTo < 1 && ducks(t, c) ? duckOf : undefined} />
                  );
                })}
                {drag?.past && drag.trackId === t.id && <PastFileMark past={drag.past} zoom={zoom} height={LANE_H[t.kind] - 6} />}
                <TransitionMarks track={t} zoom={zoom} height={LANE_H[t.kind] - 6} />
                <BarSeams track={t} zoom={zoom} height={LANE_H[t.kind] - 6} />
              </div>
            ))}
            {dropTop !== null && <div className="tl-drop-line" style={{ top: dropTop }} aria-hidden="true" />}
            {snapLine !== null && <div className="snap-line" style={{ transform: `translateX(${(snapLine / 1e6) * zoom}px)` }} />}
            <Playhead zoom={zoom} />
          </div>
        </div>
      </div>
      <HScrollbar target={scrollRef} contentWidth={contentW} />
      {genMenu && <GenerationMenu projectId={project.id} {...genMenu} onClose={closeGenMenu} extra={[...(genClip ? talkMenu(project, genClip) : []), disableEntry()]} />}
      {clipMenu && <ContextMenu x={clipMenu.x} y={clipMenu.y} onClose={closeClipMenu} items={[
        ...(clipMenu.clip.assetId ? [...talkMenu(project, clipMenu.clip), "divider" as const] : []),
        disableEntry(),
        { label: tr("editor.timeline.split"), icon: <I.split size={14} />, onSelect: () => dispatchEvent(new CustomEvent("aicut:split")) },
        { label: tr("editor.timeline.delete"), icon: <I.trash size={14} />, danger: true, onSelect: () => dispatchEvent(new CustomEvent("aicut:delete")) },
      ]} />}
      {extendAsk && <ExtendMenu projectId={project.id} {...extendAsk} onClose={closeExtend} />}
    </div>
  );
}
