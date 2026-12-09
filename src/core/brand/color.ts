/**
 * Colour arithmetic for 事实与自检: hex ↔ sRGB ↔ CIELAB and the CIEDE2000 difference, so "is this the brand colour"
 * is a number, not a look. ΔE00 ≈ 1 is the smallest difference people notice side by side; video encoding alone
 * moves flat colours by about 1–3.
 */

export type Rgb = readonly [number, number, number];
export type Lab = readonly [number, number, number];

const HEX = /^#?([0-9a-f]{6})$/i;

export function isHex(s: string): boolean {
  return HEX.test(s.trim());
}

/** "#f08a3c" / "F08A3C" → "#F08A3C"; anything else → null */
export function normalizeHex(s: string): string | null {
  const m = HEX.exec(s.trim());
  return m ? `#${m[1]!.toUpperCase()}` : null;
}

export function hexToRgb(hex: string): Rgb {
  const h = normalizeHex(hex);
  if (!h) throw new Error(`不是颜色值：${hex}`);
  const n = Number.parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(rgb: Rgb): string {
  return `#${rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

const linear = (v: number) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

export function rgbToLab(rgb: Rgb): Lab {
  const [r, g, b] = rgb.map(linear) as [number, number, number];
  // D65
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** CIEDE2000 colour difference. */
export function deltaE(a: Lab, b: Lab): number {
  const [L1, a1, b1] = a;
  const [L2, a2, b2] = b;
  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cm = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)));
  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);
  const h = (x: number, y: number) => {
    if (x === 0 && y === 0) return 0;
    const v = deg(Math.atan2(y, x));
    return v < 0 ? v + 360 : v;
  };
  const h1p = h(a1p, b1);
  const h2p = h(a2p, b2);
  const dL = L2 - L1;
  const dC = C2p - C1p;
  let dh = 0;
  if (C1p * C2p !== 0) {
    dh = h2p - h1p;
    if (dh > 180) dh -= 360;
    else if (dh < -180) dh += 360;
  }
  const dH = 2 * Math.sqrt(C1p * C2p) * Math.sin(rad(dh / 2));
  const Lm = (L1 + L2) / 2;
  const Cmp = (C1p + C2p) / 2;
  let hm = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) > 180) hm = h1p + h2p < 360 ? (h1p + h2p + 360) / 2 : (h1p + h2p - 360) / 2;
    else hm = (h1p + h2p) / 2;
  }
  const T = 1 - 0.17 * Math.cos(rad(hm - 30)) + 0.24 * Math.cos(rad(2 * hm)) + 0.32 * Math.cos(rad(3 * hm + 6)) - 0.2 * Math.cos(rad(4 * hm - 63));
  const dTheta = 30 * Math.exp(-(((hm - 275) / 25) ** 2));
  const Rc = 2 * Math.sqrt(Cmp ** 7 / (Cmp ** 7 + 25 ** 7));
  const Sl = 1 + (0.015 * (Lm - 50) ** 2) / Math.sqrt(20 + (Lm - 50) ** 2);
  const Sc = 1 + 0.045 * Cmp;
  const Sh = 1 + 0.015 * Cmp * T;
  const Rt = -Math.sin(rad(2 * dTheta)) * Rc;
  return Math.sqrt((dL / Sl) ** 2 + (dC / Sc) ** 2 + (dH / Sh) ** 2 + Rt * (dC / Sc) * (dH / Sh));
}

export const hexDelta = (a: string, b: string): number => deltaE(rgbToLab(hexToRgb(a)), rgbToLab(hexToRgb(b)));

/** Relative luminance 0–1 (WCAG). */
export function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map(linear) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export interface Swatch { hex: string; /** share of the sampled pixels, 0–1 */ share: number }

/**
 * The main colours of RGB pixels (rgb24, 3 bytes each), most common first. Pixels fall into 4-bit-per-channel
 * boxes; boxes whose average colours are closer than `merge` ΔE are counted together. Deterministic: same pixels,
 * same answer.
 */
export function paletteOf(pixels: Uint8Array, opts: { max?: number; merge?: number; minShare?: number } = {}): Swatch[] {
  const { max = 6, merge = 8, minShare = 0.01 } = opts;
  const n = Math.floor(pixels.length / 3);
  if (!n) return [];
  const count = new Uint32Array(4096);
  const sum = new Float64Array(4096 * 3);
  for (let i = 0; i < n; i++) {
    const r = pixels[i * 3]!;
    const g = pixels[i * 3 + 1]!;
    const b = pixels[i * 3 + 2]!;
    const k = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    count[k] = count[k]! + 1;
    sum[k * 3] = sum[k * 3]! + r;
    sum[k * 3 + 1] = sum[k * 3 + 1]! + g;
    sum[k * 3 + 2] = sum[k * 3 + 2]! + b;
  }
  const boxes = Array.from(count.entries()).filter(([, c]) => c > 0)
    .map(([k, c]) => ({ c, rgb: [sum[k * 3]! / c, sum[k * 3 + 1]! / c, sum[k * 3 + 2]! / c] as Rgb }))
    .sort((a, b) => b.c - a.c);
  const groups: Array<{ c: number; r: number; g: number; b: number; lab: Lab }> = [];
  for (const box of boxes) {
    const lab = rgbToLab(box.rgb);
    const near = groups.find((g) => deltaE(g.lab, lab) < merge);
    if (near) {
      near.r += box.rgb[0] * box.c;
      near.g += box.rgb[1] * box.c;
      near.b += box.rgb[2] * box.c;
      near.c += box.c;
    } else {
      groups.push({ c: box.c, r: box.rgb[0] * box.c, g: box.rgb[1] * box.c, b: box.rgb[2] * box.c, lab });
    }
  }
  return groups.sort((a, b) => b.c - a.c).filter((g) => g.c / n >= minShare).slice(0, max)
    .map((g) => ({ hex: rgbToHex([g.r / g.c, g.g / g.c, g.b / g.c]), share: Math.round((g.c / n) * 1000) / 1000 }));
}

/** The swatch closest to `hex`, with its difference. */
export function nearestSwatch(hex: string, swatches: readonly Swatch[]): { swatch: Swatch; delta: number } | null {
  let best: { swatch: Swatch; delta: number } | null = null;
  for (const s of swatches) {
    const d = hexDelta(hex, s.hex);
    if (!best || d < best.delta) best = { swatch: s, delta: d };
  }
  return best;
}
