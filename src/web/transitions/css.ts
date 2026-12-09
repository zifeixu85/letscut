import type { CSSProperties } from "react";
import { wipeAlpha, type LayerLook } from "../../core/transitions/looks.ts";

/**
 * A layer's look (core/transitions/looks.ts, canvas terms) as CSS for an element showing that layer. The box
 * is where the layer sits on the canvas (canvas px), k the CSS px per canvas px. Zoom and offsets are about the
 * canvas, like the export, which mixes whole canvases; a rotated layer still turns about its own centre.
 */
export interface Box { x: number; y: number; w: number; h: number }
export interface Size { width: number; height: number }

const px = (v: number) => `${v.toFixed(2)}px`;

export function lookStyle(look: LayerLook, opacity: number, box: Box, canvas: Size, k: number, rotation = 0): CSSProperties {
  const style: CSSProperties = { opacity };
  const parts: string[] = [];
  if (look.x || look.y) parts.push(`translate(${px(look.x * canvas.width * k)}, ${px(look.y * canvas.height * k)})`);
  if (look.scale !== 1) parts.push(`scale(${look.scale.toFixed(4)})`);
  if (rotation) {
    // about the layer's own centre, given from the canvas centre
    const cx = (box.x + box.w / 2 - canvas.width / 2) * k;
    const cy = (box.y + box.h / 2 - canvas.height / 2) * k;
    parts.push(`translate(${px(cx)}, ${px(cy)}) rotate(${rotation}deg) translate(${px(-cx)}, ${px(-cy)})`);
  }
  if (parts.length) {
    style.transform = parts.join(" ");
    style.transformOrigin = `${px((canvas.width / 2 - box.x) * k)} ${px((canvas.height / 2 - box.y) * k)}`;
  }
  if (look.blur > 0.0005) style.filter = `blur(${px(look.blur * canvas.height * k)})`;
  if (look.wipe) {
    const w = look.wipe;
    const horizontal = w.axis === "x";
    const size = horizontal ? canvas.width : canvas.height;
    const start = horizontal ? box.x : box.y;
    const length = horizontal ? box.w : box.h;
    // sample the soft edge across the canvas, placed in the element's own box
    const stops = Array.from({ length: 21 }, (_, i) => {
      const u = i / 20;
      return `rgba(0,0,0,${wipeAlpha(w, u).toFixed(3)}) ${(((u * size - start) / length) * 100).toFixed(2)}%`;
    });
    const image = `linear-gradient(${horizontal ? "to right" : "to bottom"}, ${stops.join(", ")})`;
    style.maskImage = image;
    style.WebkitMaskImage = image;
  }
  return style;
}
