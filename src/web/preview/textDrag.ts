import type { PointerEvent as ReactPointerEvent } from "react";
import { t } from "../../core/i18n/index.ts";
import { followAt } from "../../core/follow.ts";
import { TextStyle, Transform, findClip, type Clip, type Project, type TextStylePatch, type Track } from "../../core/model.ts";
import { applyOps, type OpInput } from "../../core/ops.ts";
import { useEditor } from "../lib/store.ts";
import { SNAP_PX, snapEdge, snapMove, type Box, type Lines } from "./snap.ts";
import { layerLines, showGuides } from "./snapTargets.ts";

/**
 * Dragging a text layer in the preview (文字图层也要能拖拽挪动位置), the way pictures drag: the text
 * moves and snaps to the canvas and the other layers; its side handles set the text box width (the size stays, lines
 * wrap in the box); its corners set the size. The preview follows the hand and one edit is saved on release (undo).
 * Hold Option to move freely. In a size version only moving is offered (that size's own placement).
 */
export type TextHandle = "move" | "left" | "right" | "corner";

/** How the preview resolves a text clip's style (as TextLayer does). */
export const textStyleOf = (p: Project, track: Track, clip: Clip) =>
  TextStyle.parse({ ...p.settings.captionStyle, ...(track.kind === "text" ? { size: 96, y: 0.45 } : {}), ...clip.style });

/** The text's box as drawn, in canvas pixels. */
export function textBox(frame: HTMLElement, clipId: string, k: number): Box | null {
  const el = frame.querySelector<HTMLElement>(`.pv-text[data-clip="${CSS.escape(clipId)}"]`);
  if (!el || !k) return null;
  const f = frame.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  return { x: (r.left - f.left) / k, y: (r.top - f.top) / k, w: r.width / k, h: r.height / k };
}

const round = (v: number, places = 4) => Math.round(v * 10 ** places) / 10 ** places;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const MIN_WIDTH = 0.05;

interface Drag { view: Project; format: string | null; clip: Clip; track: Track; frame: HTMLElement; k: number; handle: TextHandle; onEnd?: (moved: boolean) => void }

/** What the drag changes, as a clip patch: the text moved by (dx, dy) canvas px, or its box / size changed. */
function patchFor(d: Drag, st: TextStyle, t0: Transform, box0: Box, lines: Lines, dx: number, dy: number, f: number, free: boolean, followX: number): { patch: { transform?: Transform; style?: TextStylePatch }; guides: { x: number[]; y: number[] } } {
  const W = d.view.settings.width;
  const H = d.view.settings.height;
  const tol = free ? 0 : SNAP_PX / d.k;
  // a text without a box width that is not centred stands at a fixed margin and cannot move sideways: it gets a box as
  // wide as it is drawn (it looks the same), centred where it stands. A size version only moves the text: there such a
  // text moves up and down. Positions read off the screen leave out what following something in the picture adds.
  const boxed = Boolean(st.width) || st.align === "center";
  const sideways = boxed || !d.format;
  const width0 = clamp(st.width ?? (box0.w + 1) / W, MIN_WIDTH, 1);
  const x0 = boxed || d.format ? t0.x : (box0.x + box0.w / 2) / W - 0.5 - followX;
  const asBox: TextStylePatch = boxed || d.format ? {} : { width: round(width0, 4) };
  if (d.handle === "move") {
    const s = snapMove({ ...box0, x: box0.x + (sideways ? dx : 0), y: box0.y + dy }, sideways ? lines : { x: [], y: lines.y }, tol);
    const x = sideways ? round(x0 + (dx + s.dx) / W) : t0.x;
    return { patch: { transform: { ...t0, x, y: round(t0.y + (dy + s.dy) / H) }, ...(Object.keys(asBox).length ? { style: asBox } : {}) }, guides: s.guides };
  }
  if (d.handle === "corner") {
    const size = Math.round(clamp(st.size * f, 12, 400));
    const k = size / st.size;
    return { patch: { style: { size, ...(st.width ? { width: round(clamp(st.width * k, MIN_WIDTH, 1)) } : {}) } }, guides: { x: [], y: [] } };
  }
  // a side: the other side stays where it is
  const right = d.handle === "right";
  const edge = snapEdge(right ? box0.x + box0.w + dx : box0.x + dx, lines.x, tol);
  const left = right ? box0.x : Math.min(edge.at, box0.x + box0.w - MIN_WIDTH * W);
  const width = clamp((right ? edge.at - box0.x : box0.x + box0.w - left) / W, MIN_WIDTH, 1);
  const centre = (right ? box0.x + (width * W) / 2 : box0.x + box0.w - (width * W) / 2) / W - 0.5 - followX;
  return { patch: { transform: { ...t0, x: round(centre) }, style: { width: round(width) } }, guides: { x: edge.guide === null ? [] : [edge.guide], y: [] } };
}

/** The edit for a patch, in the main version or (moving only) in one size version. */
function opFor(d: Drag, master: Project, patch: { transform?: Transform; style?: TextStylePatch }): OpInput | null {
  if (d.format) return patch.transform ? { type: "setClipFormat", clipId: d.clip.id, format: d.format, layout: { transform: patch.transform } } : null;
  const own = findClip(master, d.clip.id)?.clip;
  if (!own) return null;
  return { type: "updateClip", clipId: d.clip.id, patch: { ...(patch.transform ? { transform: patch.transform } : {}), ...(patch.style ? { style: { ...own.style, ...patch.style } } : {}) } };
}

const labelOf = (h: TextHandle): string => (h === "move" ? t("editor.text.undoMove") : h === "corner" ? t("editor.text.undoResize") : t("editor.text.undoWidth"));

export function startTextDrag(e: ReactPointerEvent, d: Drag) {
  if (e.button !== 0) return;
  e.stopPropagation();
  const box0 = textBox(d.frame, d.clip.id, d.k);
  if (!box0 || (d.format && d.handle !== "move")) return;
  const sx = e.clientX;
  const sy = e.clientY;
  const master = useEditor.getState().project!;
  const st = textStyleOf(d.view, d.track, d.clip);
  const t0 = Transform.parse(d.clip.transform ?? {});
  const f = d.frame.getBoundingClientRect();
  const cx = f.left + (box0.x + box0.w / 2) * d.k;
  const cy = f.top + (box0.y + box0.h / 2) * d.k;
  const r0 = Math.max(4, Math.hypot(sx - cx, sy - cy));
  // the other layers do not move while this one is dragged
  const playhead = useEditor.getState().playhead;
  const lines = layerLines(d.view, playhead, d.frame, d.k, d.clip.id);
  const followX = followAt(d.clip, playhead - d.clip.start).x;
  let op: OpInput | null = null;
  let moved = false;
  const move = (ev: PointerEvent) => {
    if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
    moved = true;
    const s = useEditor.getState();
    if (s.playing) s.setPlaying(false);
    const r = patchFor(d, st, t0, box0, lines, (ev.clientX - sx) / d.k, (ev.clientY - sy) / d.k, Math.hypot(ev.clientX - cx, ev.clientY - cy) / r0, ev.altKey, followX);
    const next = opFor(d, master, r.patch);
    showGuides(r.guides);
    if (!next) return;
    // only a change the project accepts is shown and saved (out of bounds keeps the last good one)
    try { useEditor.setState({ project: applyOps(master, [next]) }); op = next; } catch { /* keep the last good state */ }
  };
  const up = () => {
    removeEventListener("pointermove", move);
    removeEventListener("pointerup", up);
    showGuides(null);
    d.onEnd?.(moved);
    if (!moved || !op) { useEditor.setState({ project: master }); return; }
    // if the save fails, the preview goes back to what is saved
    void useEditor.getState().edit([op], d.format ? t("editor.text.undoInFormat", { format: d.format, what: labelOf(d.handle) }) : labelOf(d.handle)).then((ok) => { if (!ok) useEditor.setState({ project: master }); });
  };
  addEventListener("pointermove", move);
  addEventListener("pointerup", up);
}
