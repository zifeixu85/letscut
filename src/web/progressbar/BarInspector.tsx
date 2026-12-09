import { barLayout } from "../../core/progressbar/timeline.ts";
import type { Project } from "../../core/model.ts";
import { tc } from "../lib/format.ts";
import { SegmentList } from "./pickers.tsx";

/**
 * A segment picked on the timeline: the right panel lists the segments, not the settings of a picture. How the bar looks
 * stays where it is chosen, on the bar itself and under 包装.
 */
export function BarInspector({ project, clipId }: { project: Project; clipId: string }) {
  const bar = barLayout(project);
  const segment = bar?.segments.find((s) => s.clipId === clipId);
  if (!bar || !segment) return null;
  return (
    <div className="inspector pb-inspector">
      <header className="insp-head">
        <span className="swatch k-overlay" />
        <strong>进度条</strong>
        <span className="muted small">{tc(segment.start)} · 第 {bar.segments.indexOf(segment) + 1} 段</span>
      </header>
      <SegmentList project={project} />
      <p className="vz-hint">拖时间线上的分界能改分段，点画面里的进度条能换样式和位置。</p>
    </div>
  );
}
