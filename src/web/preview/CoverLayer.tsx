import { useEffect, useRef, useState } from "react";
import { COVER_BLUR, coverRect, edgeStrip, type Cover, type Rect } from "../../core/cover.ts";
import type { Clip } from "../../core/model.ts";

interface Props { clip: Clip & { cover: Cover }; zIndex: number; canvas: { width: number; height: number }; background?: string; /** screen px per canvas px */ k: number }

const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`.toUpperCase();

/**
 * The average colour of a strip of the picture under a cover, read off the preview (the layer right under it, video or
 * picture), so the preview fills the cover like the export does. `strip` is in canvas pixels. Null when nothing is under.
 */
function sampleUnder(frame: HTMLElement, strip: Rect, below: number, canvas: Props["canvas"], ctx: CanvasRenderingContext2D): string | null {
  const f = frame.getBoundingClientRect();
  const k = f.width / canvas.width;
  const sx = f.left + strip.x * k;
  const sy = f.top + strip.y * k;
  const sw = strip.w * k;
  const sh = strip.h * k;
  const cx = sx + sw / 2;
  const cy = sy + sh / 2;
  let best: { z: number; media: HTMLVideoElement | HTMLImageElement; r: DOMRect } | null = null;
  for (const box of frame.querySelectorAll<HTMLElement>(".pv-layer-box")) {
    const z = Number(box.style.zIndex || 0);
    if (z >= below || (best && z <= best.z)) continue;
    const media = box.querySelector<HTMLVideoElement | HTMLImageElement>("video, img");
    if (!media) continue;
    const r = media.getBoundingClientRect();
    if (cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) continue;
    best = { z, media, r };
  }
  if (!best) return null;
  const { media, r } = best;
  const w = media instanceof HTMLVideoElement ? media.videoWidth : media.naturalWidth;
  const h = media instanceof HTMLVideoElement ? media.videoHeight : media.naturalHeight;
  if (!w || !h || (media instanceof HTMLVideoElement && media.readyState < 2)) return null;
  const kx = w / r.width;
  const ky = h / r.height;
  try {
    ctx.drawImage(media, (sx - r.left) * kx, (sy - r.top) * ky, Math.max(1, sw * kx), Math.max(1, sh * ky), 0, 0, 8, 2);
    const d = ctx.getImageData(0, 0, 8, 2).data;
    let red = 0, green = 0, blue = 0;
    for (let i = 0; i < d.length; i += 4) { red += d[i]!; green += d[i + 1]!; blue += d[i + 2]!; }
    const n = d.length / 4;
    return hex(red / n, green / n, blue / n);
  } catch {
    return null;
  }
}

/** A cover in the preview (core/cover.ts): its colour, or the colour along one side read from the picture under it. */
export function CoverLayer({ clip, zIndex, canvas, background, k }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState<string | null>(null);
  const c = clip.cover;
  const side = c.fill.mode === "edge" ? c.fill.side : null;
  useEffect(() => {
    if (!side) return;
    const frame = ref.current?.closest<HTMLElement>(".pv-frame");
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    if (!frame || !ctx) return;
    ctx.canvas.width = 8;
    ctx.canvas.height = 2;
    const strip = edgeStrip(coverRect(c, canvas), side, canvas);
    let raf = 0;
    let last = 0;
    // about ten times a second: enough to follow the picture, cheap enough to play smoothly
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (now - last < 90) return;
      last = now;
      const colour = sampleUnder(frame, strip, zIndex, canvas, ctx) ?? background ?? "#000000";
      setEdge((prev) => (prev === colour ? prev : colour));
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [side, c.x, c.y, c.w, c.h, zIndex, canvas, background]); // eslint-disable-line react-hooks/exhaustive-deps
  // a blur fill blurs what the preview draws under it, as the export blurs the picture under it
  const blur = c.fill.mode === "blur" ? `blur(${(Math.min(canvas.width, canvas.height) * COVER_BLUR * k).toFixed(1)}px)` : undefined;
  const fill = c.fill.mode === "solid" ? c.fill.color : c.fill.mode === "blur" ? "transparent" : edge ?? background ?? "#000000";
  return (
    <div ref={ref} className="pv-cover" data-clip={clip.id} aria-hidden="true"
      style={{ zIndex, left: `${c.x * 100}%`, top: `${c.y * 100}%`, width: `${c.w * 100}%`, height: `${c.h * 100}%`, background: fill, backdropFilter: blur, WebkitBackdropFilter: blur }} />
  );
}
