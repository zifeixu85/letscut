import { COVER_BLUR, coverRect, edgeStrip, type Cover, type Rect } from "../core/cover.ts";

/**
 * A cover in the export (core/cover.ts), drawn over the picture built so far (`base`): a filled box, or the average
 * colour of the strip along one side, worked out for every frame. `k` is output pixels per canvas pixel. Returns the
 * filters and the label of the picture with the cover on it.
 */
export function coverFilters(cover: Cover, i: number, base: string, opts: { canvas: { width: number; height: number }; k: number; from: number; to: number }): { filters: string[]; out: string } {
  const px = (r: Rect): Rect => {
    const x = Math.max(0, Math.round(r.x * opts.k));
    const y = Math.max(0, Math.round(r.y * opts.k));
    return { x, y, w: Math.max(1, Math.round((r.x + r.w) * opts.k) - x), h: Math.max(1, Math.round((r.y + r.h) * opts.k) - y) };
  };
  const r = coverRect(cover, opts.canvas);
  const box = px(r);
  const on = `enable='between(t,${(opts.from / 1e6).toFixed(3)},${((opts.to - 1) / 1e6).toFixed(3)})'`;
  const out = `[cv${i}]`;
  if (cover.fill.mode === "solid") {
    return { filters: [`${base}drawbox=x=${box.x}:y=${box.y}:w=${box.w}:h=${box.h}:color=0x${cover.fill.color.slice(1)}@1:t=fill:${on}${out}`], out };
  }
  if (cover.fill.mode === "blur") {
    // blurred with some picture around it (inside the frame) and cut back, so its edges do not darken
    const W = Math.round(opts.canvas.width * opts.k);
    const H = Math.round(opts.canvas.height * opts.k);
    const sigma = Math.max(1, Math.round(Math.min(W, H) * COVER_BLUR * 10) / 10);
    const m = Math.ceil(sigma * 2);
    const x0 = Math.max(0, box.x - m);
    const y0 = Math.max(0, box.y - m);
    const w0 = Math.min(W, box.x + box.w + m) - x0;
    const h0 = Math.min(H, box.y + box.h + m) - y0;
    return {
      filters: [
        `${base}split[cva${i}][cvb${i}]`,
        `[cvb${i}]crop=${w0}:${h0}:${x0}:${y0},gblur=sigma=${sigma},crop=${box.w}:${box.h}:${box.x - x0}:${box.y - y0},setsar=1[cvf${i}]`,
        `[cva${i}][cvf${i}]overlay=${box.x}:${box.y}:${on}${out}`,
      ],
      out,
    };
  }
  const strip = px(edgeStrip(r, cover.fill.side, opts.canvas));
  return {
    filters: [
      `${base}split[cva${i}][cvb${i}]`,
      // the strip averaged to one pixel (area scaling), then stretched over the cover
      `[cvb${i}]crop=${strip.w}:${strip.h}:${strip.x}:${strip.y},format=rgb24,scale=1:1:flags=area,scale=${box.w}:${box.h}:flags=neighbor,setsar=1[cvf${i}]`,
      `[cva${i}][cvf${i}]overlay=${box.x}:${box.y}:${on}${out}`,
    ],
    out,
  };
}
