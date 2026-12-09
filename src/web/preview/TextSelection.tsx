import { useLayoutEffect, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { t } from "../../core/i18n/index.ts";
import { clipEnd, findClip, type Project } from "../../core/model.ts";
import { useEditor } from "../lib/store.ts";
import type { Box } from "./snap.ts";
import { startTextDrag, textBox, type TextHandle } from "./textDrag.ts";

interface Props { view: Project; format: string | null; frameRef: RefObject<HTMLDivElement | null>; k: number }

/**
 * The selected text layer's frame in the preview: drag it to move, its side handles to set the box width (the size
 * stays), its corners to set the size. Drawn over the text as the preview lays it out. Subtitles are placed by the
 * subtitle rules and get no frame.
 */
export function TextSelection({ view, format, frameRef, k }: Props) {
  const selection = useEditor((s) => s.selection);
  const playhead = useEditor((s) => s.playhead);
  const [box, setBox] = useState<Box | null>(null);
  const [dragging, setDragging] = useState(false);
  const hit = selection.length === 1 ? findClip(view, selection[0]!) : null;
  const shown = hit && hit.track.kind === "text" && !hit.track.hidden && hit.clip.text && playhead >= hit.clip.start && playhead < clipEnd(hit.clip) ? hit : null;
  // measured after the preview has drawn the text: its box depends on the font, the wrap and the box width
  useLayoutEffect(() => {
    const frame = frameRef.current;
    const next = shown && frame ? textBox(frame, shown.clip.id, k) : null;
    setBox((b) => (next && b && Math.abs(b.x - next.x) + Math.abs(b.y - next.y) + Math.abs(b.w - next.w) + Math.abs(b.h - next.h) < 0.1 ? b : next));
  });
  if (!shown || !box || !frameRef.current) return null;
  const begin = (e: ReactPointerEvent, handle: TextHandle) => {
    if (e.button !== 0) return;
    setDragging(true);
    startTextDrag(e, { view, format, clip: shown.clip, track: shown.track, frame: frameRef.current!, k, handle, onEnd: () => setDragging(false) });
  };
  const sides = !format;
  return (
    <div className="pv-overlay">
      <div className={`pv-sel text ${dragging ? "dragging" : ""}`} style={{ left: box.x * k, top: box.y * k, width: box.w * k, height: box.h * k }}
        onPointerDown={(e) => begin(e, "move")} onClick={(e) => e.stopPropagation()}
        title={format ? t("editor.visual.dragFormatTip", { format }) : t("editor.text.selTip")}>
        {sides && (["ml", "mr"] as const).map((s) => <i key={s} className={`pv-handle side ${s}`} onPointerDown={(e) => begin(e, s === "ml" ? "left" : "right")} title={t("editor.text.selSideTip")} />)}
        {sides && (["tl", "tr", "bl", "br"] as const).map((c) => <i key={c} className={`pv-handle ${c}`} onPointerDown={(e) => begin(e, "corner")} title={t("editor.text.selCornerTip")} />)}
        <span className="pv-sel-tag">{format ? t("editor.text.selTagFormat", { format }) : t("editor.text.title")}</span>
      </div>
    </div>
  );
}
