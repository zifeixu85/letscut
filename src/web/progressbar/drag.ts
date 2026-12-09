import type { PointerEvent as ReactPointerEvent } from "react";
import { ANCHORS } from "../../core/progressbar/catalog.ts";
import { barRect, barSnaps, placeFromDrag, type BarRect } from "../../core/progressbar/layout.ts";
import type { BarAnchor, ProgressBar } from "../../core/progressbar/model.ts";
import { setBarSpecOps } from "../../core/progressbar/ops.ts";
import { barSpec } from "../../core/progressbar/timeline.ts";
import type { Project } from "../../core/model.ts";
import { applyOps, type OpInput } from "../../core/ops.ts";
import { isTall, platformZones } from "../../core/safe-area.ts";
import { masterFormatId } from "../../core/visuals/formats.ts";
import { create } from "zustand";
import { useEditor } from "../lib/store.ts";
import { useVisual } from "../preview/visualState.ts";

export type BarDragMode = "move" | "left" | "right";

/** Narrower than this a bar has no room to show anything, as a share of the canvas width. */
const MIN_WIDTH = 0.2;

/** While a drag is on: what it would be called if dropped here, for the frame to show. */
export const useBarDrag = create<{ note: string | null }>(() => ({ note: null }));

/** Where the drag puts the bar; pulling one end stops at the picture's edge and leaves the other end where it is. */
function dragged(view: Project, r0: BarRect, mode: BarDragMode, dx: number, dy: number): BarRect {
  if (mode === "move") return { ...r0, x: r0.x + dx, y: r0.y + dy };
  const { width: W } = view.settings;
  const min = W * MIN_WIDTH;
  if (mode === "right") return { ...r0, w: Math.min(W - r0.x, Math.max(min, r0.w + dx)) };
  const right = r0.x + r0.w;
  const w = Math.min(right, Math.max(min, r0.w - dx));
  return { ...r0, x: right - w, w };
}

/** A position picked from the list: in a size version it stays in that size, in the main version it is the rule for all. */
export function anchorSpec(view: Project, master: Project, anchor: BarAnchor): Partial<ProgressBar> {
  const key = masterFormatId(view.settings);
  const { [key]: _old, ...others } = barSpec(master).places ?? {};
  if (key === masterFormatId(master.settings)) return { anchor, places: others };
  const rect = barSnaps(view).find((s) => s.anchor === anchor)?.rect;
  if (!rect) return { places: others };
  const { width: W, height: H } = view.settings;
  return { places: { ...others, [key]: { x: rect.x / W, y: rect.y / H, w: rect.w / W, h: rect.h / H } } };
}

/** A rule for one size version must not touch the others: there the drop is always a place of its own. */
function nextSpec(view: Project, master: Project, rect: BarRect): { spec: Partial<ProgressBar>; note: string } {
  const spec = barSpec(master);
  const key = masterFormatId(view.settings);
  const isMain = key === masterFormatId(master.settings);
  const r = placeFromDrag(view, rect);
  const { [key]: _old, ...others } = spec.places ?? {};
  const name = r.anchor ? ANCHORS.find((a) => a.id === r.anchor)?.name : undefined;
  if (r.anchor && isMain) return { spec: { anchor: r.anchor, places: others }, note: name! };
  const { width: W, height: H } = view.settings;
  const place = r.place ?? { x: r.rect.x / W, y: r.rect.y / H, w: r.rect.w / W };
  const covered = isTall(view.settings) && platformZones(view.settings).some(({ box: [l, t, rr, b] }) => r.rect.x < rr && r.rect.x + r.rect.w > l && r.rect.y < b && r.rect.y + r.rect.h > t);
  return { spec: { places: { ...others, [key]: place } }, note: name ?? (covered ? "这里会被平台按钮或文案挡住" : "自由位置") };
}

/** Drag the bar as one piece, or its ends: the picture follows the hand, one edit on release. `onEnd` hears whether it moved. */
export function startBarDrag(e: ReactPointerEvent, view: Project, k: number, mode: BarDragMode, onEnd?: (moved: boolean) => void): void {
  e.preventDefault();
  const master = useEditor.getState().project!;
  const r0 = barRect(view);
  const sx = e.clientX;
  const sy = e.clientY;
  let op: OpInput[] | null = null;
  let moved = false;
  const move = (ev: PointerEvent) => {
    if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return;
    moved = true;
    const st = useEditor.getState();
    if (st.playing) st.setPlaying(false);
    const next = nextSpec(view, master, dragged(view, r0, mode, (ev.clientX - sx) / k, (ev.clientY - sy) / k));
    op = setBarSpecOps(master, next.spec);
    useEditor.setState({ project: applyOps(master, op) });
    useBarDrag.setState({ note: next.note });
  };
  const stop = () => {
    removeEventListener("pointermove", move);
    removeEventListener("pointerup", up);
    removeEventListener("pointercancel", cancel);
    useBarDrag.setState({ note: null });
  };
  const up = (ev: PointerEvent) => {
    stop();
    onEnd?.(moved);
    if (!moved) return;
    // the drag ends in a click where the pointer came up: on the picture it must not also start the video
    useVisual.setState({ eatClick: ev.target instanceof Element && Boolean(ev.target.closest(".preview-stage")) });
    if (op) void useEditor.getState().edit(op, "移动进度条").then((saved) => { if (!saved) useEditor.setState({ project: master }); });
  };
  const cancel = () => {
    stop();
    if (moved) useEditor.setState({ project: master });
  };
  addEventListener("pointermove", move);
  addEventListener("pointerup", up);
  addEventListener("pointercancel", cancel);
}
