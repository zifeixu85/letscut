import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { nanoid } from "nanoid";
import { pastSource, type Rect, type ResolvedMask, type Size } from "../../core/visuals/layout.ts";
import { CACHE_DIR } from "../config.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";

/**
 * Static images for shaped pictures, made once with FFmpeg and cached: an anti-aliased grey alpha mask of
 * the shape, and a "plate" (drop shadow + border ring) that the masked picture is laid on.
 */

const DIR = join(CACHE_DIR, "masks");

const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

/**
 * FFmpeg filters that turn a frame of size `src` into the window `crop` at `w` × `h` px. FFmpeg cannot crop past the
 * frame, so a window larger than the source (a picture smaller than its shape) is what the source covers, scaled to
 * its place, with black around it.
 */
export function windowFilters(crop: Rect, src: Size, w: number, h: number): string[] {
  const x0 = Math.max(0, crop.x);
  const y0 = Math.max(0, crop.y);
  const seen = { w: Math.min(src.width, crop.x + crop.w) - x0, h: Math.min(src.height, crop.y + crop.h) - y0 };
  const whole = x0 < 0.5 && y0 < 0.5 && seen.w > src.width - 0.5 && seen.h > src.height - 0.5;
  const cut = whole ? [] : [`crop=w=iw*${(seen.w / src.width).toFixed(6)}:h=ih*${(seen.h / src.height).toFixed(6)}:x=iw*${(x0 / src.width).toFixed(6)}:y=ih*${(y0 / src.height).toFixed(6)}`];
  if (!pastSource(crop, src)) return [...cut, `scale=${w}:${h}`];
  const sw = Math.min(w, even((seen.w * w) / crop.w));
  const sh = Math.min(h, even((seen.h * h) / crop.h));
  const x = Math.min(w - sw, Math.round(((x0 - crop.x) * w) / crop.w));
  const y = Math.min(h - sh, Math.round(((y0 - crop.y) * h) / crop.h));
  return [...cut, `scale=${sw}:${sh}`, `pad=${w}:${h}:${x}:${y}:color=black`];
}

/** Signed distance to a rounded rectangle of size W×H and radius R, as an FFmpeg expression (uses st/ld 0–1). */
function roundedRectAlpha(r: number): string {
  return `st(0,abs(X+0.5-W/2)-(W/2-${r}));st(1,abs(Y+0.5-H/2)-(H/2-${r}));255*clip(0.5-(hypot(max(ld(0),0),max(ld(1),0))+min(max(ld(0),ld(1)),0)-${r}),0,1)`;
}

/** Same shape offset by (dx, dy) inside a larger canvas, for the shadow and border layers. */
function shapeAt(w: number, h: number, r: number, dx: number, dy: number, alpha: number): string {
  return `st(0,abs(X+0.5-W/2-${dx})-(${w / 2}-${r}));st(1,abs(Y+0.5-H/2-${dy})-(${h / 2}-${r}));${alpha.toFixed(1)}*clip(0.5-(hypot(max(ld(0),0),max(ld(1),0))+min(max(ld(0),ld(1)),0)-${r}),0,1)`;
}

async function cachedPng(key: string, make: (out: string) => Promise<void>): Promise<string> {
  await mkdir(DIR, { recursive: true });
  const out = join(DIR, `${createHash("sha1").update(key).digest("hex").slice(0, 16)}.png`);
  if (existsSync(out)) return out;
  const tmp = join(DIR, `.${nanoid(6)}.png`);
  try {
    await make(tmp);
    await rename(tmp, out);
  } finally {
    await rm(tmp, { force: true });
  }
  return out;
}

/** Grey alpha mask (white inside) of a w×h box with corner radius r (r = w/2 on a square box = circle). */
export function maskPng(w: number, h: number, r: number): Promise<string> {
  const radius = Math.max(0, Math.min(r, Math.min(w, h) / 2));
  return cachedPng(`mask|${w}|${h}|${radius.toFixed(2)}`, (out) => run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", `color=c=black:s=${w}x${h}`, "-vf", `format=gray,geq=lum='${roundedRectAlpha(radius)}'`, "-frames:v", "1", out]).then(() => undefined));
}

export interface Plate { path: string; pad: number }

/** Shadow + border plate for a w×h picture; the picture goes at (pad, pad). Null when there is neither. */
export async function platePng(w: number, h: number, m: ResolvedMask): Promise<Plate | null> {
  const b = Math.round(m.border);
  if (b < 1 && m.shadow <= 0.01) return null;
  const short = Math.min(w, h);
  const blur = m.shadow > 0 ? Math.max(2, short * 0.035) : 0;
  const drop = m.shadow > 0 ? short * 0.025 : 0;
  const pad = Math.ceil(b + blur * 3 + drop);
  const PW = w + 2 * pad;
  const PH = h + 2 * pad;
  const ow = w + 2 * b;
  const oh = h + 2 * b;
  const r = Math.min(Math.min(ow, oh) / 2, m.radius + b);
  const [cr, cg, cb] = hex(m.borderColor);
  const key = `plate|${w}|${h}|${b}|${r.toFixed(2)}|${m.borderColor}|${m.shadow.toFixed(2)}`;
  const path = await cachedPng(key, async (out) => {
    const layers: string[] = [];
    let last = "";
    if (m.shadow > 0) {
      layers.push(`[0:v]format=rgba,geq=r=0:g=0:b=0:a='${shapeAt(ow, oh, r, 0, drop, 255 * 0.6 * m.shadow)}',gblur=sigma=${blur.toFixed(1)}[sh]`);
      last = "[sh]";
    }
    if (b >= 1) {
      layers.push(`[1:v]format=rgba,geq=r=${cr}:g=${cg}:b=${cb}:a='${shapeAt(ow, oh, r, 0, 0, 255)}'[bd]`);
      if (last) { layers.push(`${last}[bd]overlay=0:0:format=auto[pl]`); last = "[pl]"; } else last = "[bd]";
    }
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", `color=c=black@0:s=${PW}x${PH}`, "-f", "lavfi", "-i", `color=c=black@0:s=${PW}x${PH}`,
      "-filter_complex", layers.join(";"), "-map", last, "-frames:v", "1", out]);
  });
  return { path, pad };
}

function hex(c: string): [number, number, number] {
  const h = /^#?([0-9a-f]{6})$/i.exec(c.trim())?.[1] ?? "ffffff";
  const n = Number.parseInt(h, 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}
