import type { PointerEvent as ReactPointerEvent } from "react";
import { coverRect, type Cover, type Rect } from "../../core/cover.ts";
import { findClip, type Project } from "../../core/model.ts";
import { applyOps, type OpInput } from "../../core/ops.ts";
import { useEditor } from "../lib/store.ts";
import { SNAP_PX, snapEdge, snapMove, type Lines } from "./snap.ts";
import { layerLines, showGuides } from "./snapTargets.ts";
import { t } from "../../core/i18n/index.ts";

/**
 * Moving and resizing a cover in the preview, the way pictures and texts move (snapping, guide lines, Option to move
 * freely); one edit on release. Handles: the corners and the middle of each side.
 */
export type CoverHandle = "move" | "tl" | "t" | "tr" | "r" | "br" | "b" | "bl" | "l";

const MIN = 8;
const round = (v: number) => Math.round(v * 10_000) / 10_000;

/** The cover's box after the hand moved (dx, dy) canvas px with this handle, kept in the canvas. */
export function draggedBox(r0: Rect, handle: CoverHandle, dx: number, dy: number, canvas: { width: number; height: number }, lines: Lines | null, tol: number): { box: Rect; guides: Lines } {
  if (handle === "move") {
    const moved = { ...r0, x: r0.x + dx, y: r0.y + dy };
    const s = lines ? snapMove(moved, lines, tol) : { dx: 0, dy: 0, guides: { x: [], y: [] } };
    const x = Math.min(canvas.width - r0.w, Math.max(0, moved.x + s.dx));
    const y = Math.min(canvas.height - r0.h, Math.max(0, moved.y + s.dy));
    return { box: { ...r0, x, y }, guides: s.guides };
  }
  const guides: Lines = { x: [], y: [] };
  const edge = (at: number, axis: "x" | "y") => {
    if (!lines) return at;
    const s = snapEdge(at, lines[axis], tol);
    if (s.guide !== null) guides[axis].push(s.guide);
    return s.at;
  };
  let left = r0.x;
  let right = r0.x + r0.w;
  let top = r0.y;
  let bottom = r0.y + r0.h;
  if (handle.includes("l")) left = Math.min(right - MIN, Math.max(0, edge(r0.x + dx, "x")));
  if (handle.includes("r")) right = Math.max(left + MIN, Math.min(canvas.width, edge(r0.x + r0.w + dx, "x")));
  if (handle.includes("t")) top = Math.min(bottom - MIN, Math.max(0, edge(r0.y + dy, "y")));
  if (handle.includes("b")) bottom = Math.max(top + MIN, Math.min(canvas.height, edge(r0.y + r0.h + dy, "y")));
  return { box: { x: left, y: top, w: right - left, h: bottom - top }, guides };
}

interface Drag { view: Project; clipId: string; cover: Cover; frame: HTMLElement | null; k: number; handle: CoverHandle; onEnd?: (moved: boolean) => void }

export function startCoverDrag(e: ReactPointerEvent, d: Drag) {
  if (e.button !== 0) return;
  e.stopPropagation();
  e.preventDefault();
  const sx = e.clientX;
  const sy = e.clientY;
  const canvas = { width: d.view.settings.width, height: d.view.settings.height };
  const r0 = coverRect(d.cover, canvas);
  const master = useEditor.getState().project!;
  const lines = layerLines(d.view, useEditor.getState().playhead, d.frame, d.k, d.clipId);
  let op: OpInput | null = null;
  let moved = false;
  const move = (ev: PointerEvent) => {
    if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return;
    moved = true;
    const s = useEditor.getState();
    if (s.playing) s.setPlaying(false);
    const r = draggedBox(r0, d.handle, (ev.clientX - sx) / d.k, (ev.clientY - sy) / d.k, canvas, ev.altKey ? null : lines, SNAP_PX / d.k);
    showGuides(r.guides);
    if (!findClip(master, d.clipId)) return;
    const cover: Cover = { ...d.cover, x: round(r.box.x / canvas.width), y: round(r.box.y / canvas.height), w: round(r.box.w / canvas.width), h: round(r.box.h / canvas.height) };
    const next: OpInput = { type: "updateClip", clipId: d.clipId, patch: { cover } };
    // only a change the project accepts is shown and saved
    try { useEditor.setState({ project: applyOps(master, [next]) }); op = next; } catch { /* keep the last good state */ }
  };
  const up = () => {
    removeEventListener("pointermove", move);
    removeEventListener("pointerup", up);
    showGuides(null);
    d.onEnd?.(moved);
    if (!moved || !op) { useEditor.setState({ project: master }); return; }
    void useEditor.getState().edit([op], d.handle === "move" ? t("editor.cover.move") : t("editor.cover.resize")).then((ok) => { if (!ok) useEditor.setState({ project: master }); });
  };
  addEventListener("pointermove", move);
  addEventListener("pointerup", up);
}
