import { useMemo, type PointerEvent as ReactPointerEvent } from "react";
import { BAR_TRACK } from "../../core/progressbar/model.ts";
import { barRect } from "../../core/progressbar/layout.ts";
import { barPreviewPage, barScene } from "../../core/progressbar/scene.ts";
import { barTimeline } from "../../core/progressbar/timeline.ts";
import type { Project } from "../../core/model.ts";
import { LiveGraphic } from "../preview/LiveGraphic.tsx";
import { useVisual } from "../preview/visualState.ts";
import { startBarDrag } from "./drag.ts";
import { useBar } from "./state.ts";
import "./progressbar.css";

const pct = (v: number) => `${(v * 100).toFixed(4)}%`;
/** A thin bar still has to be easy to take hold of. */
const HIT_MIN = 22;

interface Props {
  view: Project;
  playhead: number;
  /** CSS px per canvas px */
  k: number;
}

/**
 * The bar in the picture, drawn live from the same layers as the export. It sits in the picture like any overlay, under
 * the captions; one piece to take hold of and drag, however many segments it has.
 */
export function BarLayer({ view, playhead, k }: Props) {
  const timeline = barTimeline(view);
  const scene = useMemo(() => barScene(view), [view]);
  const page = useMemo(() => (scene ? barPreviewPage(scene) : ""), [scene]);
  if (!scene || !timeline || !k) return null;
  const r = barRect(view);
  const { width: W, height: H } = view.settings;
  const on = playhead >= timeline.start && playhead < timeline.end;
  const z = (view.tracks.length - view.tracks.findIndex((t) => t.id === BAR_TRACK)) * 10;
  const grab = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    startBarDrag(e, view, k, "move", (moved) => { if (!moved) useBar.getState().setActive(true); });
  };
  const hit = Math.max(r.h * k, HIT_MIN);
  return (
    <>
      <div className="pb-layer" style={{ left: pct(r.x / W), top: pct(r.y / H), width: pct(r.w / W), height: pct(r.h / H), zIndex: z, visibility: on ? "visible" : "hidden" }}>
        <LiveGraphic html={page} width={scene.width} height={scene.height} t={(playhead - timeline.start) / 1e6} scale={k} title="进度条" />
      </div>
      {on && <div className="pb-hit" style={{ left: pct(r.x / W), top: `calc(${pct((r.y + r.h / 2) / H)} - ${hit / 2}px)`, width: pct(r.w / W), height: hit, zIndex: z + 1 }} title="进度条：点一下换样式，拖动换位置" onPointerDown={grab} onClick={(e) => { e.stopPropagation(); useVisual.setState({ eatClick: false }); }} />}
    </>
  );
}
