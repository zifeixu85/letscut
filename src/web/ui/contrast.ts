/**
 * Colour maths for the design rules (docs/design-system.md): text on a solid colour must reach 4.5:1 (WCAG 2),
 * and the fill under white text must be dark enough for that. Only `oklch(L C H [/ a])` and `#rrggbb` are
 * parsed: those are the two forms tokens.css uses.
 */

export type Rgb = readonly [number, number, number];

/** OKLCH (L as 0–1 or a percentage) → linear sRGB, unclamped */
export function oklchToLinear(l: number, c: number, h: number): Rgb {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.291485548 * b;
  const [L, M, S] = [l_ ** 3, m_ ** 3, s_ ** 3];
  return [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
  ];
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const toLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** linear sRGB (0–1) of a colour literal, or null when the form is not one we read */
export function parseColor(text: string): Rgb | null {
  const s = text.trim();
  const ok = s.match(/^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?\s*(?:\/\s*[\d.]+%?)?\s*\)$/i);
  if (ok) {
    const l = Number(ok[1]) / (ok[2] ? 100 : 1);
    const [r, g, b] = oklchToLinear(l, Number(ok[3]), Number(ok[4]));
    return [clamp01(r), clamp01(g), clamp01(b)];
  }
  const hex = s.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = parseInt(hex[1]!, 16);
    return [toLinear(((n >> 16) & 255) / 255), toLinear(((n >> 8) & 255) / 255), toLinear((n & 255) / 255)];
  }
  return null;
}

export const luminance = ([r, g, b]: Rgb): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** WCAG 2 contrast ratio of two colours (order does not matter) */
export function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** OKLCH lightness of a literal (0–1), for the「白字」rule: ink on a solid fill must be light */
export function oklchLightness(text: string): number | null {
  const m = text.trim().match(/^oklch\(\s*([\d.]+)(%?)/i);
  return m ? Number(m[1]) / (m[2] ? 100 : 1) : null;
}
