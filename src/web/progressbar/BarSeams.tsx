import type { PointerEvent as ReactPointerEvent } from "react";
import { BAR_TRACK } from "../../core/progressbar/model.ts";
import { moveSeamOps } from "../../core/progressbar/ops.ts";
import { applyOps, type OpInput } from "../../core/ops.ts";
import type { Track } from "../../core/model.ts";
import { useEditor } from "../lib/store.ts";
import "./progressbar.css";

interface Props {
  track: Track;
  /** px per second */
  zoom: number;
  height: number;
}

/** The boundaries of the bar's segments on its timeline lane: drag one and both neighbours follow, the bar keeps its length. */
export function BarSeams({ track, zoom, height }: Props) {
  if (track.id !== BAR_TRACK || track.locked) return null;
  const clips = [...track.clips].sort((a, b) => a.start - b.start).slice(1);
  const begin = (e: ReactPointerEvent, clipId: string, start: number) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const master = useEditor.getState().project!;
    const sx = e.clientX;
    let ops: OpInput[] = [];
    const move = (ev: PointerEvent) => {
      ops = moveSeamOps(master, clipId, start + ((ev.clientX - sx) / zoom) * 1e6);
      useEditor.setState({ project: ops.length ? applyOps(master, ops) : master });
    };
    const stop = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", cancel);
    };
    const up = () => {
      stop();
      if (ops.length) void useEditor.getState().edit(ops, "移动进度条分界").then((saved) => { if (!saved) useEditor.setState({ project: master }); });
    };
    const cancel = () => {
      stop();
      useEditor.setState({ project: master });
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", cancel);
  };
  return <>{clips.map((c) => <i key={c.id} className="pb-seam" style={{ left: (c.start / 1e6) * zoom, height }} title="拖动：改这两段的分界" onPointerDown={(e) => begin(e, c.id, c.start)} />)}</>;
}
