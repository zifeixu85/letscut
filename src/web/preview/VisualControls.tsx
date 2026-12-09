import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { t as tr } from "../../core/i18n/index.ts";
import { Mask, Transform, clipEnd, findClip, type Asset, type Clip, type Project, type Track } from "../../core/model.ts";
import { applyOps, type OpInput } from "../../core/ops.ts";
import type { Size } from "../../core/visuals/layout.ts";
import { formatById } from "../../core/visuals/formats.ts";
import { I } from "../components/icons.tsx";
import { useEditor } from "../lib/store.ts";
import { BackdropDimSlider } from "./BackdropDim.tsx";
import { useCutout } from "./cutout.ts";
import { geometryOf } from "./MediaLayer.tsx";
import { SNAP_PX, snapMove } from "./snap.ts";
import { layerLines, showGuides } from "./snapTargets.ts";
import { V } from "./vicons.tsx";
import { useVisual } from "./visualState.ts";

/**
 * Selection frame and contextual toolbar for the selected picture in the preview: drag to move, drag a
 * corner to resize, shape (circle / rounded / rectangle) with border and shadow, framing inside the shape,
 * fill the frame, blur fill. In a size-version view, moves and resizes only change that size's layout.
 * The toolbar comes when asked for — a click on the picture, its ⋯, a right-click — and goes on a click elsewhere or Esc
 * (点出来之后很难点掉). In framing the shape stays put: dragging moves the picture in it, the corners and
 * the slider scale it.
 */

const pct = (v: number) => `${(v * 100).toFixed(4)}%`;
const TB_W = 430;

export interface Hit { clip: Clip; track: Track; asset: Asset }

/** Visual clips on screen at `us`, topmost first (tracks are stored top-first). */
export function visualsAt(view: Project, us: number): Hit[] {
  const out: Hit[] = [];
  for (const t of view.tracks) {
    if ((t.kind !== "video" && t.kind !== "overlay") || t.hidden) continue;
    for (const c of t.clips) {
      if (us < c.start || us >= clipEnd(c)) continue;
      const a = view.assets.find((x) => x.id === c.assetId);
      if (a && a.kind !== "audio") out.push({ clip: c, track: t, asset: a });
    }
  }
  return out;
}

/** Topmost overlay picture under a canvas point (full-frame graphics and the main track are skipped). */
export function hitTest(view: Project, us: number, x: number, y: number): Hit | null {
  const canvas = { width: view.settings.width, height: view.settings.height };
  for (const h of visualsAt(view, us)) {
    if (h.track.kind !== "overlay" || h.asset.role === "graphic") continue;
    const g = geometryOf(canvas, h.track, h.clip, h.asset);
    if (x >= g.box.x && x <= g.box.x + g.box.w && y >= g.box.y && y <= g.box.y + g.box.h) return h;
  }
  return null;
}

type Mode = "move" | "scale" | "frame" | "zoom";

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 8;
const zoomed = (m: Mask, zoom: number): Mask => ({ ...m, zoom: Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom)) * 1000) / 1000 });

/** Edit op for a drag, in the main version or in one size version. */
function dragOp(view: Project, master: Project, format: string | null, h: Hit, mode: Mode, dx: number, dy: number, f: number): OpInput | null {
  const canvas = { width: view.settings.width, height: view.settings.height };
  const t0 = Transform.parse(h.clip.transform ?? {});
  if (mode === "zoom" && h.clip.mask) {
    const m = Mask.parse(h.clip.mask);
    return { type: "updateClip", clipId: h.clip.id, patch: { mask: zoomed(m, m.zoom * f) } };
  }
  if (mode === "frame" && h.clip.mask) {
    const g = geometryOf(canvas, h.track, h.clip, h.asset);
    const crop = g.crop!;
    const m = Mask.parse(h.clip.mask);
    const kx = crop.w / g.box.w / g.source.width;
    const ky = crop.h / g.box.h / g.source.height;
    const cx = Math.min(1, Math.max(0, m.cx - dx * kx));
    const cy = Math.min(1, Math.max(0, m.cy - dy * ky));
    return { type: "updateClip", clipId: h.clip.id, patch: { mask: { ...m, cx: Math.round(cx * 1000) / 1000, cy: Math.round(cy * 1000) / 1000 } } };
  }
  if (format && h.clip.fit === "cover" && mode === "move") {
    // a crop in this size: move the picture = move what stays in view
    const g = geometryOf(canvas, h.track, h.clip, h.asset);
    const f0 = h.clip.focus ?? { x: 0.5, y: 0.42 };
    const focus = { x: Math.round(Math.min(1, Math.max(0, f0.x - dx / g.box.w)) * 1000) / 1000, y: Math.round(Math.min(1, Math.max(0, f0.y - dy / g.box.h)) * 1000) / 1000 };
    return { type: "setClipFormat", clipId: h.clip.id, format, layout: { focus } };
  }
  const next = mode === "scale"
    ? { ...t0, scale: Math.round(Math.max(0.05, Math.min(8, t0.scale * f)) * 1000) / 1000 }
    : { ...t0, x: Math.round((t0.x + dx / canvas.width) * 10_000) / 10_000, y: Math.round((t0.y + dy / canvas.height) * 10_000) / 10_000 };
  if (format) return { type: "setClipFormat", clipId: h.clip.id, format, layout: { transform: next } };
  return findClip(master, h.clip.id) ? { type: "updateClip", clipId: h.clip.id, patch: { transform: next } } : null;
}

/** Start a drag on a picture; the preview follows locally and one edit is saved on release. `onEnd` hears if it moved: if not, it was a click. */
export function startDrag(e: ReactPointerEvent, view: Project, format: string | null, h: Hit, mode: Mode, k: number, onEnd?: (moved: boolean) => void) {
  if (e.button !== 0) return;
  e.stopPropagation();
  e.preventDefault();
  const sx = e.clientX;
  const sy = e.clientY;
  const master = useEditor.getState().project!;
  const canvas = { width: view.settings.width, height: view.settings.height };
  const g = geometryOf(canvas, h.track, h.clip, h.asset);
  const centre = (e.currentTarget as HTMLElement).closest(".pv-holder")?.getBoundingClientRect();
  const cx = (centre?.left ?? 0) + (g.box.x + g.box.w / 2) * k;
  const cy = (centre?.top ?? 0) + (g.box.y + g.box.h / 2) * k;
  const d0 = Math.max(4, Math.hypot(sx - cx, sy - cy));
  // moving the picture itself lines it up with the canvas and the other layers (hold Option to move freely)
  const snaps = mode === "move" && !(format && h.clip.fit === "cover");
  const lines = snaps ? layerLines(view, useEditor.getState().playhead, centre ? (e.currentTarget as HTMLElement).closest(".pv-holder")!.querySelector<HTMLElement>(".pv-frame") : null, k, h.clip.id) : null;
  let op: OpInput | null = null;
  let moved = false;
  const move = (ev: PointerEvent) => {
    if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return;
    moved = true;
    const st = useEditor.getState();
    if (st.playing) st.setPlaying(false);
    let dx = (ev.clientX - sx) / k;
    let dy = (ev.clientY - sy) / k;
    if (lines) {
      const s = snapMove({ ...g.box, x: g.box.x + dx, y: g.box.y + dy }, lines, ev.altKey ? 0 : SNAP_PX / k);
      dx += s.dx;
      dy += s.dy;
      showGuides(s.guides);
    }
    op = dragOp(view, master, format, h, mode, dx, dy, Math.hypot(ev.clientX - cx, ev.clientY - cy) / d0);
    if (op) {
      try { useEditor.setState({ project: applyOps(master, [op]) }); } catch { /* out of bounds: keep the last good state */ }
    }
  };
  const up = () => {
    removeEventListener("pointermove", move);
    removeEventListener("pointerup", up);
    showGuides(null);
    onEnd?.(moved);
    if (moved && op) {
      const label = mode === "frame" ? tr("editor.visual.undoMoveInside") : mode === "zoom" ? tr("editor.visual.undoZoomInside") : mode === "scale" ? (format ? tr("editor.visual.undoScaleFormat", { format }) : tr("editor.visual.undoScale")) : format ? tr("editor.visual.undoMoveFormat", { format }) : tr("editor.visual.undoMove");
      void useEditor.getState().edit([op], label);
    } else if (!moved) useEditor.setState({ project: master });
  };
  addEventListener("pointermove", move);
  addEventListener("pointerup", up);
}

interface OverlayProps { view: Project; format: string | null; canvas: Size; k: number; frameW: number; frameH: number }

/** The selected picture's frame and toolbar, drawn over the preview (outside its clipping). */
export function VisualOverlay({ view, format, canvas, k, frameW, frameH }: OverlayProps) {
  const selection = useEditor((s) => s.selection);
  const playhead = useEditor((s) => s.playhead);
  const project = useEditor((s) => s.project)!;
  const framing = useVisual((s) => s.framing);
  const setFraming = useVisual((s) => s.setFraming);
  const tools = useVisual((s) => s.tools);
  const setTools = useVisual((s) => s.setTools);
  const [dragging, setDragging] = useState(false);
  // a click on a selected picture: is it for the toolbar, or (a picture that fills the frame) for play / pause?
  const ownClick = useRef(false);
  const selected = selection.length === 1 ? selection[0] : null;
  // another picture starts with its toolbar away
  useEffect(() => { setTools(false); }, [selected, setTools]);
  useEffect(() => {
    if (!tools) return;
    const down = (e: PointerEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (t?.closest(".pv-toolbar, .pv-sel")) return;
      useVisual.setState({ eatClick: Boolean(t?.closest(".preview-stage")) });
      setTools(false);
    };
    // before the editor's own Esc, which clears the selection: that is the next Esc
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || (e.target instanceof Element && e.target.closest("textarea, [contenteditable]"))) return;
      e.stopPropagation();
      setTools(false);
    };
    addEventListener("pointerdown", down, true);
    addEventListener("keydown", key, true);
    return () => { removeEventListener("pointerdown", down, true); removeEventListener("keydown", key, true); };
  }, [tools, setTools]);
  if (selection.length !== 1) return null;
  const hit = findClip(view, selection[0]!);
  if (!hit || (hit.track.kind !== "video" && hit.track.kind !== "overlay") || hit.track.hidden) return null;
  const asset = view.assets.find((a) => a.id === hit.clip.assetId);
  if (!asset || asset.kind === "audio") return null;
  const onScreen = playhead >= hit.clip.start && playhead < clipEnd(hit.clip);
  const h: Hit = { clip: hit.clip, track: hit.track, asset };
  const g = geometryOf(canvas, hit.track, hit.clip, asset);
  const graphic = asset.role === "graphic";
  const box = { left: pct(g.box.x / canvas.width), top: pct(g.box.y / canvas.height), width: pct(g.box.w / canvas.width), height: pct(g.box.h / canvas.height) };
  const fullFrame = g.box.w >= canvas.width * 0.98 && g.box.h >= canvas.height * 0.98;
  const above = g.box.y * k > 52;
  const tbTop = above ? Math.max(4, g.box.y * k - 46) : Math.min(frameH - 44, (g.box.y + g.box.h) * k + 8);
  const tbLeft = Math.max(4, Math.min(frameW - TB_W - 4, g.box.x * k));
  const fmt = format ? formatById(format) : null;
  const inside = framing && Boolean(h.clip.mask);
  const begin = (e: ReactPointerEvent, mode: Mode) => {
    setDragging(true);
    ownClick.current = !fullFrame || tools;
    startDrag(e, view, format, h, inside ? (mode === "move" ? "frame" : "zoom") : mode, k, (moved) => {
      setDragging(false);
      if (moved || mode !== "move" || graphic || inside) return;
      setTools(!fullFrame && !tools);
    });
  };
  return (
    <div className="pv-overlay" aria-hidden={!onScreen}>
      {onScreen && (
        <div className={`pv-sel ${dragging ? "dragging" : ""} ${fullFrame ? "full" : ""} ${h.clip.mask?.shape === "circle" ? "round" : ""}`} style={box}
          onPointerDown={(e) => begin(e, "move")}
          onClick={(e) => { if (ownClick.current) e.stopPropagation(); }}
          onContextMenu={(e) => { if (graphic) return; e.preventDefault(); setTools(true); }}
          title={inside ? tr("editor.visual.dragInsideTip") : format ? tr("editor.visual.dragFormatTip", { format }) : tr("editor.visual.dragTip")}>
          {!graphic && ["tl", "tr", "bl", "br"].map((c) => <i key={c} className={`pv-handle ${c}`} onPointerDown={(e) => begin(e, "scale")} title={inside ? tr("editor.visual.cornerInsideTip") : tr("editor.visual.cornerTip")} />)}
          <span className="pv-sel-tag" data-user-content={inside ? undefined : true}>{inside ? tr("editor.visual.framingTag") : fmt ? tr("editor.visual.tagFormat", { format: fmt.id, name: h.clip.label ?? asset.name }) : (h.clip.label ?? asset.name)}</span>
          {!graphic && <button type="button" className="pv-sel-more" aria-label={tr("editor.visual.tools")} aria-expanded={tools} title={tr("editor.visual.toolsTip")} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); setTools(!tools); }}><I.more size={13} /></button>}
        </div>
      )}
      {tools && !graphic && !dragging && <Toolbar h={h} project={project} format={format} top={tbTop} left={tbLeft} framing={framing} setFraming={setFraming} />}
    </div>
  );
}

/** How big the picture is in its shape: follows the hand in the preview, one edit on release. */
function InsideZoom({ clipId, mask }: { clipId: string; mask: Mask }) {
  const edit = useEditor((s) => s.edit);
  const before = useRef<Project | null>(null);
  const op = (zoom: number): OpInput => ({ type: "updateClip", clipId, patch: { mask: zoomed(mask, zoom) } });
  const show = (zoom: number) => {
    before.current ??= useEditor.getState().project;
    useEditor.setState({ project: applyOps(before.current!, [op(zoom)]) });
  };
  const save = () => {
    if (!before.current) return;
    before.current = null;
    void edit([op(mask.zoom)], tr("editor.visual.undoZoomInside"));
  };
  return (
    <label className="pv-tb-zoom" title={tr("editor.visual.insideTip")}>
      <input type="range" min={MIN_ZOOM} max={4} step={0.01} value={Math.min(4, mask.zoom)} aria-label={tr("editor.visual.insideSize")} onChange={(e) => show(Number(e.target.value))} onPointerUp={save} onKeyUp={save} />
      <b>{Math.round(mask.zoom * 100)}%</b>
    </label>
  );
}

function Toolbar({ h, project, format, top, left, framing, setFraming }: { h: Hit; project: Project; format: string | null; top: number; left: number; framing: boolean; setFraming: (b: boolean) => void }) {
  const edit = useEditor((s) => s.edit);
  const select = useEditor((s) => s.select);
  const master = findClip(project, h.clip.id)?.clip ?? h.clip;
  const m = master.mask ? Mask.parse(master.mask) : null;
  const setMask = (patch: Partial<Mask> | null, label: string) => {
    if (!patch) { void edit([{ type: "unsetClipFields", clipId: master.id, fields: ["mask"] }], label); setFraming(false); return; }
    void edit([{ type: "updateClip", clipId: master.id, patch: { mask: Mask.parse({ ...(m ?? { shape: "rounded" }), ...patch }) } }], label);
  };
  const toggleFit = () => void edit(master.fit === "cover" ? [{ type: "unsetClipFields", clipId: master.id, fields: ["fit"] }] : [{ type: "updateClip", clipId: master.id, patch: { fit: "cover" } }], master.fit === "cover" ? tr("editor.visual.undoFit") : tr("editor.visual.undoCover"));
  const toggleBlur = () => void edit(master.backdrop ? [{ type: "unsetClipFields", clipId: master.id, fields: ["backdrop"] }] : [{ type: "updateClip", clipId: master.id, patch: { backdrop: "blur" } }], master.backdrop ? tr("editor.visual.undoBlurOff") : tr("editor.visual.undoBlurOn"));
  const cut = useCutout(project, master, project.assets.find((a) => a.id === master.assetId));
  const [dimming, setDimming] = useState(false);
  const groupIds = master.group ? project.tracks.flatMap((t) => t.clips).filter((c) => c.group === master.group).map((c) => c.id) : [];
  const override = format && master.formats?.[format];
  const shapes: Array<{ id: Mask["shape"] | "none"; icon: keyof typeof V; name: string; tip: string }> = [
    { id: "none", icon: "none", name: tr("editor.visual.shapeNone"), tip: tr("editor.visual.shapeNoneTip") },
    { id: "circle", icon: "circle", name: tr("editor.visual.shapeCircle"), tip: tr("editor.visual.shapeCircleTip") },
    { id: "rounded", icon: "rounded", name: tr("editor.visual.shapeRounded"), tip: tr("editor.visual.shapeRoundedTip") },
    { id: "rect", icon: "rect", name: tr("editor.visual.shapeRect"), tip: tr("editor.visual.shapeRectTip") },
  ];
  return (
    <div className="pv-toolbar" style={{ top, left }} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} role="toolbar" aria-label={tr("editor.visual.tools")}>
      <div className="pv-tb-group" role="group" aria-label={tr("editor.visual.shape")}>
        {shapes.map((s) => {
          const on = (m?.shape ?? "none") === s.id;
          const Icon = V[s.icon] as (p: { size?: number }) => React.ReactElement;
          return <button key={s.id} className={on ? "on" : ""} aria-pressed={on} title={s.tip} onClick={() => (s.id === "none" ? m && setMask(null, tr("editor.visual.undoShapeNone")) : setMask({ shape: s.id }, tr("editor.visual.undoShape", { name: s.name })))}><Icon size={15} /></button>;
        })}
      </div>
      {m && (
        <div className="pv-tb-group">
          <button className={m.border > 0 ? "on" : ""} aria-pressed={m.border > 0} title={tr("editor.visual.borderTip")} onClick={() => setMask({ border: m.border > 0 ? 0 : 6 }, m.border > 0 ? tr("editor.visual.undoBorderOff") : tr("editor.visual.undoBorderOn"))}><V.border size={15} /></button>
          {m.border > 0 && <label className="pv-tb-color" title={tr("editor.visual.borderColorTip")}><input type="color" value={m.borderColor} onChange={(e) => setMask({ borderColor: e.target.value.toUpperCase() }, tr("editor.visual.undoBorderColor"))} /></label>}
          <button className={m.shadow > 0 ? "on" : ""} aria-pressed={m.shadow > 0} title={tr("editor.visual.shadowTip")} onClick={() => setMask({ shadow: m.shadow > 0 ? 0 : 0.55 }, m.shadow > 0 ? tr("editor.visual.undoShadowOff") : tr("editor.text.undoShadowOn"))}><V.shadow size={15} /></button>
          <button className={framing ? "on" : ""} aria-pressed={framing} title={tr("editor.visual.framingTip")} onClick={() => setFraming(!framing)}><V.framing size={15} /></button>
          {framing && <InsideZoom clipId={master.id} mask={m} />}
        </div>
      )}
      <div className="pv-tb-group">
        <button className={master.fit === "cover" ? "on" : ""} aria-pressed={master.fit === "cover"} title={tr("editor.visual.coverTip")} onClick={toggleFit}><V.cover size={15} /></button>
        <button className={master.backdrop ? "on" : ""} aria-pressed={Boolean(master.backdrop)} title={tr("editor.visual.blurTip")} onClick={toggleBlur}><V.blur size={15} /></button>
        {/* 背景压暗 for the fill shown here (also the one a size version adds); it is the clip's, in every size */}
        {h.clip.backdrop && <button className={dimming ? "on" : ""} aria-pressed={dimming} title={tr("editor.visual.dimTip")} onClick={() => setDimming(!dimming)}><V.dim size={15} /></button>}
        {h.clip.backdrop && dimming && <BackdropDimSlider clip={master} />}
      </div>
      {cut.shown && (
        <div className="pv-tb-group">
          <button className={cut.on ? "on" : ""} aria-pressed={cut.on} disabled={cut.busy !== null} title={cut.busy !== null ? tr("editor.visual.cutBusy", { n: cut.busy }) : cut.on ? tr("editor.visual.cutOffTip") : tr("editor.visual.cutOnTip")} onClick={cut.toggle}>
            <V.person size={15} />{cut.busy !== null && <small className="pv-tb-busy">{cut.busy}%</small>}
          </button>
        </div>
      )}
      {(groupIds.length > 1 || override) && (
        <div className="pv-tb-group">
          {groupIds.length > 1 && <button title={tr("editor.visual.groupTip", { n: groupIds.length })} onClick={() => select(groupIds)}><V.group size={15} /></button>}
          {override && <button className="txt" title={tr("editor.visual.autoTip", { format: format! })} onClick={() => void edit([{ type: "setClipFormat", clipId: master.id, format: format!, layout: null }], tr("editor.visual.undoAuto", { format: format! }))}>{tr("editor.visual.auto")}</button>}
        </div>
      )}
    </div>
  );
}
