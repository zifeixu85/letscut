import { memo } from "react";
import { clipEnd, type Clip } from "../../core/model.ts";
import { duckPoints, type Span } from "../../core/speech-spans.ts";

interface Props { clip: Clip; spans: readonly Span[]; duckTo: number; zoom: number; width: number; height: number }

const PAD = 3;

/**
 * The music level over a music clip: a line at the top that dips to `duckTo` while someone speaks (the same curve
 * the preview plays and the export writes), the lowered part shaded, the level written on wide enough dips.
 */
export const DuckEnvelope = memo(function DuckEnvelope({ clip, spans, duckTo, zoom, width, height }: Props) {
  const points = duckPoints(spans, clip.start, clipEnd(clip), duckTo);
  if (!points.length) return null;
  const x = (t: number) => ((t - clip.start) / 1e6) * zoom;
  const y = (gain: number) => PAD + (1 - gain) * (height - 2 * PAD);
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)} ${y(p.gain).toFixed(1)}`).join("");
  const shade = `${line}L${x(points[points.length - 1]!.t).toFixed(1)} ${PAD}L${x(points[0]!.t).toFixed(1)} ${PAD}Z`;
  // the level on dips wide enough to carry it
  const floors: Array<{ at: number; w: number }> = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (Math.abs(a.gain - duckTo) < 1e-6 && Math.abs(b.gain - duckTo) < 1e-6) floors.push({ at: x(a.t), w: x(b.t) - x(a.t) });
  }
  const label = `${Math.round(duckTo * 100)}%`;
  return (
    <svg className="clip-duck" width={width} height={height} aria-hidden="true">
      <path className="clip-duck-shade" d={shade} />
      <path className="clip-duck-line" d={line} />
      {floors.filter((f) => f.w > 34).map((f) => (
        <text key={f.at} x={f.at + 4} y={Math.min(height - PAD - 2, y(duckTo) + 11)}>{label}</text>
      ))}
    </svg>
  );
});
