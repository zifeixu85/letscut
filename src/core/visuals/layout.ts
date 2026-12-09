import { Mask, Transform, type Asset, type Clip, type Focus, type TrackKind } from "../model.ts";

/**
 * Where a visual clip sits on the canvas. Preview, FFmpeg export and 剪映 export all place pictures with this
 * one function so a layout looks the same everywhere and in every output size.
 *
 * Conventions kept from v2.0: the main track and full-frame graphics are fitted inside the canvas (contain);
 * other overlay pictures are 40 % of the canvas width; `transform.scale` multiplies that size and
 * `transform.x / y` move the centre by a fraction of the canvas width / height.
 */

export interface Size { width: number; height: number }
export interface Rect { x: number; y: number; w: number; h: number }

export interface ResolvedMask {
  shape: Mask["shape"];
  /** corner radius in canvas px (circle: half the box) */
  radius: number;
  /** border width in canvas px, drawn outside the box */
  border: number;
  borderColor: string;
  shadow: number;
}

export interface ClipGeometry {
  /** the displayed picture in canvas px, before rotation; may extend past the canvas */
  box: Rect;
  /** part of the source (source px) shown in the box; absent = the whole frame */
  crop?: Rect;
  source: Size;
  rotation: number;
  opacity: number;
  mask?: ResolvedMask;
  backdrop?: "blur";
}

export const DEFAULT_FOCUS: Focus = { x: 0.5, y: 0.42 };
export const OVERLAY_WIDTH = 0.4;

const isFullFrame = (kind: TrackKind, asset: Pick<Asset, "role">) => kind === "video" || asset.role === "graphic";

export function sourceSize(asset: Pick<Asset, "width" | "height">, canvas: Size): Size {
  return { width: asset.width || canvas.width, height: asset.height || canvas.height };
}

/**
 * The window of the source a shape shows: the largest one of aspect `ar` inside the source, divided by `zoom`, centred
 * near (cx, cy). The shape on the canvas keeps its size, so `zoom` scales the picture in it. Above 1 the window stays
 * inside the source; below 1 it can be larger than the source, which then stays inside the window.
 */
export function maskWindow(src: Size, mask: Pick<Mask, "shape" | "aspect" | "cx" | "cy" | "zoom">): Rect {
  const ar = mask.shape === "circle" ? 1 : mask.aspect ?? src.width / src.height;
  let w = src.width;
  let h = w / ar;
  if (h > src.height) { h = src.height; w = h * ar; }
  w /= mask.zoom;
  h /= mask.zoom;
  const place = (at: number, size: number, whole: number) => Math.min(Math.max(Math.min(0, whole - size), at), Math.max(0, whole - size));
  return { x: place(mask.cx * src.width - w / 2, w, src.width), y: place(mask.cy * src.height - h / 2, h, src.height), w, h };
}

/** Does this window reach past the source (a picture smaller than its shape)? */
export const pastSource = (crop: Rect, src: Size): boolean => crop.x < -0.5 || crop.y < -0.5 || crop.x + crop.w > src.width + 0.5 || crop.y + crop.h > src.height + 0.5;

/** Size of the picture before `transform.scale` (canvas px). */
export function baseSize(kind: TrackKind, clip: Pick<Clip, "fit">, asset: Pick<Asset, "role">, content: Size, canvas: Size): Size {
  const ar = content.width / content.height;
  if (clip.fit === "cover") {
    const k = Math.max(canvas.width / content.width, canvas.height / content.height);
    return { width: content.width * k, height: content.height * k };
  }
  if (isFullFrame(kind, asset) || clip.fit === "contain") {
    const k = Math.min(canvas.width / content.width, canvas.height / content.height);
    return { width: content.width * k, height: content.height * k };
  }
  const width = canvas.width * OVERLAY_WIDTH;
  return { width, height: width / ar };
}

export function resolveMask(m: Mask | undefined, box: Rect, canvas: Size): ResolvedMask | undefined {
  if (!m) return undefined;
  const mask = Mask.parse(m);
  const short = Math.min(box.w, box.h);
  const unit = Math.min(canvas.width, canvas.height) / 1080;
  return {
    shape: mask.shape,
    radius: mask.shape === "circle" ? short / 2 : mask.shape === "rounded" ? mask.radius * short : 0,
    border: mask.border * unit,
    borderColor: mask.borderColor,
    shadow: mask.shadow,
  };
}

/** Layout of one visual clip on a canvas. */
export function clipGeometry(canvas: Size, kind: TrackKind, clip: Clip, asset: Pick<Asset, "role" | "width" | "height">): ClipGeometry {
  const src = sourceSize(asset, canvas);
  const tr = Transform.parse(clip.transform ?? {});
  const crop = clip.mask ? maskWindow(src, Mask.parse(clip.mask)) : undefined;
  const content = crop ? { width: crop.w, height: crop.h } : src;
  const base = baseSize(kind, clip, asset, content, canvas);
  const w = base.width * tr.scale;
  const h = base.height * tr.scale;
  let cx = canvas.width / 2;
  let cy = canvas.height / 2;
  if (clip.fit === "cover" && !crop) {
    // keep the subject in view: centre it as far as the picture still covers the canvas
    const f = clip.focus ?? DEFAULT_FOCUS;
    const roomX = Math.max(0, (w - canvas.width) / 2);
    const roomY = Math.max(0, (h - canvas.height) / 2);
    cx += Math.max(-roomX, Math.min(roomX, (0.5 - f.x) * w));
    cy += Math.max(-roomY, Math.min(roomY, (0.5 - f.y) * h));
  }
  cx += tr.x * canvas.width;
  cy += tr.y * canvas.height;
  const box = { x: cx - w / 2, y: cy - h / 2, w, h };
  return { box, crop, source: src, rotation: tr.rotation, opacity: tr.opacity, mask: resolveMask(clip.mask, box, canvas), backdrop: clip.backdrop };
}

/**
 * The visible part of an unrotated, unmasked picture: the box clipped to the canvas and the source window it
 * shows. Renderers scale only what is seen (a cover crop of 16:9 footage into 9:16 is 3× wider than the frame).
 */
export function visiblePart(g: ClipGeometry, canvas: Size): { box: Rect; crop: Rect } | null {
  const full = g.crop ?? { x: 0, y: 0, w: g.source.width, h: g.source.height };
  if (g.rotation || g.mask) return { box: g.box, crop: full };
  const x0 = Math.max(0, g.box.x);
  const y0 = Math.max(0, g.box.y);
  const x1 = Math.min(canvas.width, g.box.x + g.box.w);
  const y1 = Math.min(canvas.height, g.box.y + g.box.h);
  if (x1 - x0 < 1 || y1 - y0 < 1) return null;
  const kx = full.w / g.box.w;
  const ky = full.h / g.box.h;
  return {
    box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 },
    crop: { x: full.x + (x0 - g.box.x) * kx, y: full.y + (y0 - g.box.y) * ky, w: (x1 - x0) * kx, h: (y1 - y0) * ky },
  };
}

/** Transform that puts a picture of base size `base` at `box` (inverse of clipGeometry for contain / overlay pictures). */
export function transformFor(box: Rect, base: Size, canvas: Size, keep: Partial<Transform> = {}): Transform {
  const scale = Math.max(0.01, box.w / base.width);
  return Transform.parse({
    ...keep,
    scale: Math.round(scale * 10_000) / 10_000,
    x: Math.round(((box.x + box.w / 2 - canvas.width / 2) / canvas.width) * 10_000) / 10_000,
    y: Math.round(((box.y + box.h / 2 - canvas.height / 2) / canvas.height) * 10_000) / 10_000,
  });
}

export type Corner = "tl" | "tr" | "bl" | "br";

/** Box of a corner picture: `size` is the width as a fraction of the canvas short side, `margin` likewise. */
export function cornerBox(canvas: Size, corner: Corner, size: number, aspect = 1, margin = 0.045): Rect {
  const short = Math.min(canvas.width, canvas.height);
  const w = short * size;
  const h = w / aspect;
  const m = short * margin;
  const x = corner.endsWith("l") ? m : canvas.width - m - w;
  const y = corner.startsWith("t") ? m : canvas.height - m - h;
  return { x, y, w, h };
}

const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
/** Integer, even-sized rect for encoders. */
export function evenRect(r: Rect): Rect {
  return { x: Math.round(r.x), y: Math.round(r.y), w: even(r.w), h: even(r.h) };
}
