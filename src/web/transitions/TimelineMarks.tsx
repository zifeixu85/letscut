import { useEffect, useState } from "react";
import type { Track } from "../../core/model.ts";
import { transitionLabel, transitionType } from "../../core/transitions/catalog.ts";
import { addTransitionOps, removeTransitionOps } from "../../core/transitions/ops.ts";
import { trackCuts, trackTransitions, visualTrack } from "../../core/transitions/timing.ts";
import { useEditor } from "../lib/store.ts";
import { TransitionIcon } from "./icons.tsx";
import { TRANSITION_MIME, playAround, useTransitionUi } from "./state.ts";
import "./transitions.css";

/** px either side of a cut that still counts as dropping on it */
const DROP_REACH = 24;

interface Props {
  track: Track;
  /** px per second */
  zoom: number;
  /** clip height in the lane */
  height: number;
}

/**
 * Transitions on one lane of the timeline: a pill on the cut (click to select, Delete removes) over a striped
 * band as long as the transition. While a card from the 「转场」 tab is dragged the lane takes the drop on the
 * nearest cut. Nothing to edit here: the inspector does that.
 */
export function TransitionMarks({ track, zoom, height }: Props) {
  const fps = useEditor((s) => s.project?.settings.fps ?? 30);
  const edit = useEditor((s) => s.edit);
  const selected = useTransitionUi((s) => s.selected);
  const select = useTransitionUi((s) => s.select);
  const dragging = useTransitionUi((s) => s.dragging);
  const setDragging = useTransitionUi((s) => s.setDragging);
  const [over, setOver] = useState<string | null>(null);
  // switched-off ones (停用) too: they stay on the cut, faded
  const pairs = visualTrack(track) ? trackTransitions(track, fps, { withDisabled: true }) : [];
  const mine = pairs.find((x) => x.a.id === selected);

  // Delete / Backspace removes the selected transition (not while typing)
  useEffect(() => {
    if (!mine) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if ((e.key !== "Delete" && e.key !== "Backspace") || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable) return;
      e.preventDefault();
      select(null);
      void edit(removeTransitionOps([mine.a.id]), `删除转场：${mine.type.name}`);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [mine, edit, select]);

  if (!visualTrack(track)) return null;
  const x = (us: number) => (us / 1e6) * zoom;
  const cuts = dragging ? trackCuts(track, fps) : [];
  const nearest = (clientX: number, el: HTMLElement) => {
    const left = el.getBoundingClientRect().left;
    let best: (typeof cuts)[number] | null = null;
    for (const c of cuts) if (Math.abs(left + x(c.at) - clientX) <= DROP_REACH && (!best || Math.abs(left + x(c.at) - clientX) < Math.abs(left + x(best.at) - clientX))) best = c;
    return best;
  };

  return (
    <>
      {pairs.map((p) => {
        const on = p.a.id === selected;
        const label = `${transitionLabel(p.type, p.direction)} · ${(p.duration / 1e6).toFixed(1)} 秒${p.disabled ? " · 已停用" : ""}`;
        return (
          <div key={p.a.id}>
            <div className={`tx-band ${on ? "on" : ""} ${p.disabled ? "off" : ""}`} style={{ left: x(p.from), width: Math.max(2, x(p.to) - x(p.from)), height }} aria-hidden="true" />
            <button className={`tx-pill ${on ? "on" : ""} ${p.disabled ? "off" : ""}`} style={{ left: x(p.at), top: 3 + height / 2 }} aria-label={`转场：${label}`}
              title={p.disabled ? `${label}：不播放、不导出（选中后按 V 启用）` : `${label}（点一下在右侧调，Delete 删除）`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); select(on ? null : p.a.id); }}
              onDoubleClick={(e) => { e.stopPropagation(); playAround(p.at); }}>
              <TransitionIcon type={p.type.id} size={12} />
            </button>
          </div>
        );
      })}
      {dragging && (
        <div className="tx-drop" style={{ height: height + 6 }}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes(TRANSITION_MIME)) return;
            const c = nearest(e.clientX, e.currentTarget);
            setOver(c ? c.a.id : null);
            if (c) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; }
          }}
          onDragLeave={() => setOver(null)}
          onDrop={(e) => {
            const type = e.dataTransfer.getData(TRANSITION_MIME);
            const c = nearest(e.clientX, e.currentTarget);
            setOver(null);
            setDragging(null);
            if (!c || !transitionType(type)) return;
            e.preventDefault();
            void edit(addTransitionOps(c, { type }), `加转场：${transitionType(type)!.name}`).then((ok) => { if (ok) select(c.a.id); });
          }}>
          {cuts.map((c) => <div key={c.a.id} className={`tx-cut ${over === c.a.id ? "on" : ""}`} style={{ left: x(c.at) }} title="松手加到这里" />)}
        </div>
      )}
    </>
  );
}
