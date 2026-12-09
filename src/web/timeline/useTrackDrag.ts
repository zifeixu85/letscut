import { useState } from "react";
import type { Track } from "../../core/model.ts";
import { useEditor } from "../lib/store.ts";
import { dropSlots, moveIndex, nearestSlot, slotAnchor } from "./track-order.ts";
import { t as tr } from "../../core/i18n/index.ts";

export interface TrackDrag { trackId: string; slot: number | null }

/** Drag a track head up or down to change the stacking order; drops only where its group allows (track-order.ts). */
export function useTrackDrag(shown: Track[]) {
  const edit = useEditor((s) => s.edit);
  const [drag, setDrag] = useState<TrackDrag | null>(null);

  const start = (e: React.PointerEvent, track: Track) => {
    if (e.button !== 0) return;
    const el = e.currentTarget as HTMLElement;
    const column = el.parentElement;
    const sy = e.clientY;
    const here = shown.indexOf(track);
    const slots = dropSlots(shown, track);
    if (!column || here < 0 || !slots.length) return;
    let active = false;
    let slot: number | null = null;
    const edges = () => {
      const rects = shown.map((t) => column.querySelector(`[data-track-head="${CSS.escape(t.id)}"]`)?.getBoundingClientRect());
      return [...rects.map((r) => r?.top ?? Infinity), rects[rects.length - 1]?.bottom ?? Infinity];
    };
    const move = (ev: PointerEvent) => {
      if (!active && Math.abs(ev.clientY - sy) < 4) return;
      if (!active) {
        active = true;
        try { el.setPointerCapture(ev.pointerId); } catch { /* synthetic events have no active pointer */ }
      }
      // staying where it is (its own top edge) is one of the choices
      const nearest = nearestSlot([...slots, here], edges(), ev.clientY);
      slot = nearest === here ? null : nearest;
      setDrag({ trackId: track.id, slot });
    };
    const stop = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", stop);
      setDrag(null);
    };
    const up = () => {
      stop();
      if (!active || slot === null) return;
      const index = moveIndex(useEditor.getState().project!.tracks, track.id, slotAnchor(shown, slot));
      if (index !== null) void edit([{ type: "moveTrack", trackId: track.id, index }], tr("editor.timeline.undo.reorder", { name: track.name }));
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", stop);
  };

  return { drag, start };
}
