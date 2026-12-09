import { useEffect, useRef } from "react";
import type { Direction } from "../../core/transitions/model.ts";
import { layerOpacities, transitionLook } from "../../core/transitions/looks.ts";
import { lookStyle, type Size } from "./css.ts";

interface Props {
  /** the frames either side of the cut (data or media URLs) */
  a: string | null;
  b: string | null;
  type: string;
  direction?: Direction;
  /** µs */
  duration: number;
  /** loop the transition (on hover); still shows its middle */
  playing: boolean;
  canvas: Size;
  className?: string;
}

const HOLD = 0.5;

/**
 * A transition played on two still frames with the preview's own CSS (css.ts), so a tile shows what the editor
 * and the export will. Driven frame by frame through refs, not React state.
 */
export function TransitionThumb({ a, b, type, direction, duration, playing, canvas, className }: Props) {
  const frame = useRef<HTMLDivElement>(null);
  const la = useRef<HTMLDivElement>(null);
  const lb = useRef<HTMLDivElement>(null);
  const lf = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const d = duration / 1e6;
    const draw = (q: number) => {
      const k = el.clientWidth / canvas.width;
      const look = transitionLook(type, direction, q);
      const o = layerOpacities(look);
      const box = { x: 0, y: 0, w: canvas.width, h: canvas.height };
      const apply = (node: HTMLDivElement | null, style: React.CSSProperties) => {
        if (!node) return;
        node.removeAttribute("style");
        Object.assign(node.style, style);
      };
      apply(la.current, lookStyle(look.a, o.a, box, canvas, k));
      apply(lb.current, lookStyle(look.b, o.b, box, canvas, k));
      apply(lf.current, { background: look.flash ?? "transparent", opacity: o.flash });
    };
    if (!playing) {
      draw(0.5);
      return;
    }
    const total = HOLD * 2 + d;
    const t0 = performance.now();
    let raf = 0;
    const tick = () => {
      const t = ((performance.now() - t0) / 1000) % total;
      draw(Math.min(1, Math.max(0, (t - HOLD) / d)));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [type, direction, duration, playing, canvas, a, b]);

  return (
    <div ref={frame} className={`tx-thumb ${className ?? ""}`} style={{ aspectRatio: `${canvas.width} / ${canvas.height}` }}>
      <div ref={lf} className="tx-thumb-layer" />
      <div ref={la} className="tx-thumb-layer">{a && <img src={a} alt="" draggable={false} />}</div>
      <div ref={lb} className="tx-thumb-layer">{b && <img src={b} alt="" draggable={false} />}</div>
    </div>
  );
}
