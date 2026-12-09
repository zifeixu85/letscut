import { useVisual } from "./visualState.ts";

/** The lines a dragged layer snapped to, over the preview (k = screen px per canvas px). */
export function SnapGuides({ k }: { k: number }) {
  const guides = useVisual((s) => s.guides);
  if (!guides) return null;
  return (
    <div className="pv-guides" aria-hidden="true">
      {guides.x.map((x) => <i key={`x${x}`} className="pv-guide v" style={{ left: x * k }} />)}
      {guides.y.map((y) => <i key={`y${y}`} className="pv-guide h" style={{ top: y * k }} />)}
    </div>
  );
}
