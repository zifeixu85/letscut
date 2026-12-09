import { useRef, useState } from "react";
import { tc } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { t } from "../../core/i18n/index.ts";

/**
 * Seek bar of the preview: click or drag anywhere on it to move the playhead (playback pauses while
 * dragging and resumes after), hover shows the time there. Arrow keys step 1 s (Shift: 5 s). It is the
 * only way to move through the video in fullscreen, where the timeline is out of sight.
 */
export function Scrubber({ duration }: { duration: number }) {
  const playhead = useEditor((s) => s.playhead);
  const seek = useEditor((s) => s.seek);
  const setPlaying = useEditor((s) => s.setPlaying);
  const rail = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ x: number; us: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const resume = useRef(false);
  const at = (clientX: number) => {
    const r = rail.current!.getBoundingClientRect();
    const k = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return { x: k * r.width, us: Math.round(k * duration) };
  };
  const p = duration ? Math.min(1, playhead / duration) : 0;
  return (
    <div
      className={`pv-scrub ${dragging ? "dragging" : ""}`}
      role="slider"
      tabIndex={0}
      aria-label={t("editor.preview.scrubber")}
      aria-valuemin={0}
      aria-valuemax={Math.round(duration / 1e6)}
      aria-valuenow={Math.round(playhead / 1e6)}
      aria-valuetext={`${tc(playhead)} / ${tc(duration)}`}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => {
        if (e.button !== 0 || !duration) return;
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        resume.current = useEditor.getState().playing;
        if (resume.current) setPlaying(false);
        setDragging(true);
        seek(at(e.clientX).us);
      }}
      onPointerMove={(e) => {
        if (!duration) return;
        const h = at(e.clientX);
        setHover(h);
        if (dragging) seek(h.us);
      }}
      onPointerUp={(e) => {
        if (!dragging) return;
        e.currentTarget.releasePointerCapture(e.pointerId);
        setDragging(false);
        if (resume.current) setPlaying(true);
      }}
      onPointerLeave={() => { if (!dragging) setHover(null); }}
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
        e.preventDefault();
        e.stopPropagation();
        const step = (e.shiftKey ? 5 : 1) * 1e6;
        // the store's playhead, not this render's: key repeats can outrun re-renders
        const now = useEditor.getState().playhead;
        const next = e.key === "Home" ? 0 : e.key === "End" ? duration : now + (e.key === "ArrowLeft" ? -step : step);
        seek(Math.min(duration, Math.max(0, next)));
      }}
    >
      <div className="pv-scrub-rail" ref={rail}>
        <div className="pv-scrub-track">
          <div className="pv-scrub-fill" style={{ transform: `scaleX(${p})` }} />
          {hover && <div className="pv-scrub-ghost" style={{ transform: `scaleX(${hover.x / (rail.current?.clientWidth || 1)})` }} />}
        </div>
        <div className="pv-scrub-thumb" style={{ left: `${p * 100}%` }} />
        {hover && <span className="pv-scrub-time" style={{ left: hover.x }}>{tc(hover.us)}</span>}
      </div>
    </div>
  );
}
