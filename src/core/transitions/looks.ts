import type { Direction } from "./model.ts";

/**
 * What each transition looks like at a point of its progress, in canvas terms, so the preview (CSS) draws
 * what the export (FFmpeg) renders. The curves of the xfade-based ones are the ones xfade uses (FFmpeg 7.1
 * vf_xfade.c: its progress runs from 1 to 0, here `q` runs from 0 to 1); pull-out and blur are our own and
 * server/transitions/ffmpeg.ts renders the same curves.
 */

export interface LayerLook {
  /** share of this layer in the mix (0–1) */
  weight: number;
  /** zoom around the canvas centre */
  scale: number;
  /** offset as a fraction of the canvas width / height */
  x: number;
  y: number;
  /** gaussian blur, sigma as a fraction of the canvas height */
  blur: number;
  /** a soft wipe: the layer shows where `alpha(u)` > 0, u running 0–1 across the canvas */
  wipe?: { axis: "x" | "y"; reverse: boolean; progress: number };
}

export interface TransitionLook {
  /** "mix": A and B are blended by weight; "cover": both are drawn whole and B covers A where it is (推移, 擦除) */
  mode: "mix" | "cover";
  a: LayerLook;
  b: LayerLook;
  /** a solid colour mixed in (闪黑 / 闪白), its weight is what A and B leave */
  flash?: string;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
/** GLSL / xfade smoothstep */
export const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

const layer = (weight: number, extra: Partial<LayerLook> = {}): LayerLook => ({ weight, scale: 1, x: 0, y: 0, blur: 0, ...extra });

/** Blur at the middle of 模糊, as a fraction of the canvas height. */
export const BLUR_SIGMA = 0.045;
/** Most a layer is magnified by 推近 (xfade goes on to infinity, which shows one flat colour). */
const MAX_ZOOM = 64;

export function transitionLook(type: string, direction: Direction | undefined, q: number): TransitionLook {
  const p = 1 - clamp01(q); // xfade's progress
  const t = clamp01(q);
  switch (type) {
    case "dip-black":
    case "dip-white": {
      // xfade fadeblack / fadewhite: A is gone into the colour by a fifth of the way, B comes out of it over the rest
      const a = smoothstep(0.8, 1, p) * p;
      const b = (1 - smoothstep(0.2, 1, p)) * (1 - p);
      return { mode: "mix", a: layer(a), b: layer(b), flash: type === "dip-black" ? "#000000" : "#FFFFFF" };
    }
    case "push-in": {
      // xfade zoomin: A is magnified towards the centre in the first half, then B fades in
      const zf = smoothstep(0.5, 1, p);
      const wa = smoothstep(0, 0.5, p);
      return { mode: "mix", a: layer(wa, { scale: Math.min(MAX_ZOOM, 1 / Math.max(zf, 1 / MAX_ZOOM)) }), b: layer(1 - wa) };
    }
    case "pull-out":
      return { mode: "mix", a: layer(1 - t, { scale: 1 + 0.12 * t }), b: layer(t, { scale: 1 + 0.35 * (1 - t) ** 3 }) };
    case "blur":
      return { mode: "mix", a: layer(1 - t, { blur: BLUR_SIGMA * t ** 0.8 }), b: layer(t, { blur: BLUR_SIGMA * (1 - t) ** 0.8 }) };
    case "slide": {
      // xfade slide*: both move a whole canvas, A out and B in, at an even speed
      const d = direction ?? "left";
      const sign = d === "left" || d === "up" ? -1 : 1;
      const at = (v: number): Partial<LayerLook> => (d === "left" || d === "right" ? { x: v || 0 } : { y: v || 0 });
      return { mode: "cover", a: layer(1, at(sign * t)), b: layer(1, at(-sign * (1 - t))) };
    }
    case "wipe": {
      // xfade smooth*: B over A behind a soft edge one canvas wide; 向左 uncovers from the right edge
      const d = direction ?? "left";
      return { mode: "cover", a: layer(1), b: layer(1, { wipe: { axis: d === "left" || d === "right" ? "x" : "y", reverse: d === "right" || d === "down", progress: p } }) };
    }
    default:
      // fade (and anything unknown): xfade fade, an even mix
      return { mode: "mix", a: layer(1 - t), b: layer(t) };
  }
}

/** Where the soft wipe lets B through at `u` (0–1 across the canvas): xfade smoothleft and its turns. */
export function wipeAlpha(wipe: NonNullable<LayerLook["wipe"]>, u: number): number {
  const v = wipe.reverse ? 1 - u : u;
  return smoothstep(0, 1, 1 + v - 2 * wipe.progress);
}

/**
 * Opacities that reproduce the mix with ordinary layering (the flash colour, then A, then B on top, over the
 * picture below): B at its weight, A at what B leaves of its weight, the colour at what A and B leave of its.
 * Exact wherever A and B are opaque; where A is see-through the picture below still shows at the start, as in
 * the export.
 */
export function layerOpacities(look: TransitionLook): { a: number; b: number; flash: number } {
  if (look.mode === "cover") return { a: 1, b: 1, flash: 0 };
  const b = clamp01(look.b.weight);
  const a = b >= 1 ? 0 : clamp01(look.a.weight / (1 - b));
  if (!look.flash) return { a, b, flash: 0 };
  const colour = 1 - clamp01(look.a.weight) - b;
  const left = (1 - a) * (1 - b);
  return { a, b, flash: colour <= 1e-4 || left <= 1e-4 ? 0 : clamp01(colour / left) };
}
