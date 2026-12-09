import { z } from "zod";
import { clipEnd, type Project } from "../model.ts";
import { clipGeometry, type Rect, type Size } from "./layout.ts";
import type { Theme } from "./themes.ts";

/**
 * What a chart sits on. Charts used to be solid cards pasted on the picture; now they sit straight on it: on a
 * black gradient scrim from the nearest edge of the frame (readable on any footage), or with no scrim at all
 * when the picture behind them was measured clean enough (dark text on a light wall, light text on a dark one).
 * A full-frame takeover draws the chart on the dark stage. The solid card stays available on request.
 */

export const Surface = z.enum(["auto", "scrim", "clear", "card"]);
export type Surface = z.infer<typeof Surface>;

/**
 * The picture behind a chart when it was added, for one canvas size ("1080x1920"): the relative luminance of
 * the darkest and the brightest 10 % under the panel over a few frames, in its worst region (a patch of hair
 * under one row counts), and the face box (canvas fractions).
 * Measured for the placement it had then; another placement counts as not measured.
 */
export const Behind = z.object({
  place: z.string().max(12),
  lo: z.number().min(0).max(1),
  hi: z.number().min(0).max(1),
  face: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).optional(),
});
export type Behind = z.infer<typeof Behind>;

export const sizeKey = (s: Size) => `${s.width}x${s.height}`;

/**
 * The speaker's head on the project's canvas at `us` (fractions, like faceBox), from the subject found in the
 * main clip, through that clip's layout on this canvas (a size version crops it differently).
 */
export function faceOnCanvas(p: Project, us: number): Rect | undefined {
  const track = p.tracks.find((t) => t.kind === "video");
  const c = track?.clips.find((x) => x.start <= us && clipEnd(x) > us);
  const f = c?.focus;
  const a = c && p.assets.find((x) => x.id === c.assetId);
  if (!track || !c || !f?.size || f.person === false || !a) return undefined;
  const W = p.settings.width;
  const H = p.settings.height;
  const g = clipGeometry({ width: W, height: H }, track.kind, c, a);
  const crop = g.crop ?? { x: 0, y: 0, w: g.source.width, h: g.source.height };
  const sx = g.box.w / crop.w;
  const sy = g.box.h / crop.h;
  const cx = g.box.x + (f.x * g.source.width - crop.x) * sx;
  const cy = g.box.y + (f.y * g.source.height - crop.y) * sy;
  const face = f.size * g.source.height;
  const w = face * 1.1 * sx;
  const h = face * 1.2 * sy;
  return { x: (cx - w / 2) / W - 0.01, y: (cy - h / 2) / H - 0.01, w: w / W + 0.02, h: h / H + 0.02 };
}

export type Look =
  | { kind: "card" }
  /** full frame without a card: on the dark stage ("solid") or on the video dimmed well below the text */
  | { kind: "stage" }
  /**
   * a scrim: full-canvas gradient layers (each with an optional CSS mask), or a soft dark box around the panel
   * (`halo`, px)
   */
  | { kind: "scrim"; layers?: Array<{ background: string; mask?: string }>; halo?: Rect & { blur: number } }
  | { kind: "clear"; ink: "dark" | "light" };

/** Text needs 4.5:1 against the worst 10 % behind it; large numbers and bars 3:1. */
export const TEXT_CONTRAST = 4.5;
export const MARK_CONTRAST = 3;
/** Scrim strength at the frame edge and at the panel's far side (black alpha). */
export const SCRIM_EDGE = 0.74;
export const SCRIM_FAR = 0.62;
/** A full-frame takeover on the video (not the solid stage): dimmed this much. */
export const STAGE_DIM = 0.66;
/** Luminance of the solid stage's brightest part (stageOf: the accent-tinted top corner). */
const STAGE_SOLID = 0.03;
/** Secondary text is the ink at this opacity. */
const SUB = 0.9;

const channels = (hex: string): [number, number, number] => {
  const n = Number.parseInt(hex.replace("#", ""), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
};
/** sRGB channel (0–255) to linear light. */
export const lin = (c: number) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const fromLin = (l: number) => Math.round(255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055));
const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`.toUpperCase();

/** WCAG relative luminance of #RRGGBB. */
export function luminance(c: string): number {
  const [r, g, b] = channels(c);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
export const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
/** `a` with `k` of `b` mixed in (sRGB, the way CSS color-mix and compositing do it). */
export function mixHex(a: string, b: string, k: number): string {
  const x = channels(a);
  const y = channels(b);
  return hex(x[0] * (1 - k) + y[0] * k, x[1] * (1 - k) + y[1] * k, x[2] * (1 - k) + y[2] * k);
}
/** Grey with this luminance. */
export const greyOf = (l: number) => { const v = fromLin(l); return hex(v, v, v); };
/** Luminance of white under a black layer of this alpha: the brightest a scrim can leave the picture. */
export const underBlack = (alpha: number, under = 1) => lin(fromLin(under) * (1 - alpha));

export interface Ink { text: string; sub: string; muted: string; grid: string }

/** The style's text colours on the picture: light on dark footage or a scrim, dark on light footage. */
export function inkOf(theme: Theme, tone: "light" | "dark"): Ink {
  const text = theme.over?.[tone] ?? (tone === "light" ? "#FFFFFF" : "#1A1A1A");
  const a = (pct: number) => `color-mix(in srgb, ${text} ${pct}%, transparent)`;
  return { text, sub: a(SUB * 100), muted: a(tone === "light" ? 34 : 26), grid: a(tone === "light" ? 22 : 18) };
}

/** Contrast of the ink's weakest text (the secondary text, partly transparent) on a background of luminance `bg`. */
export function inkContrast(theme: Theme, tone: "light" | "dark", bg: number): number {
  const text = inkOf(theme, tone).text;
  return contrast(luminance(mixHex(greyOf(bg), text, SUB)), bg);
}

/**
 * The accent toned toward white (on dark) or black (on light), as little as needed for 3:1 on `bg`, keeping
 * its hue; null when even a strong toning does not get there.
 */
export function readableAccent(accent: string, bg: number, toward: "#FFFFFF" | "#000000"): string | null {
  for (let k = 0; k <= 0.6001; k += 0.05) {
    const c = mixHex(accent, toward, k);
    if (contrast(luminance(c), bg) >= MARK_CONTRAST) return c;
  }
  return null;
}

/** Text colour that reads on the measured picture without a scrim, or null (it needs a scrim). */
export function clearInk(theme: Theme, b: Pick<Behind, "lo" | "hi">): "dark" | "light" | null {
  const options = (["dark", "light"] as const).map((tone) => {
    // dark text loses on the darkest part of the picture, light text on the brightest
    const bg = tone === "dark" ? b.lo : b.hi;
    const ok = inkContrast(theme, tone, bg) >= TEXT_CONTRAST && readableAccent(theme.accent, bg, tone === "dark" ? "#000000" : "#FFFFFF") !== null;
    return { tone, ok, score: contrast(luminance(inkOf(theme, tone).text), bg) };
  });
  return options.filter((o) => o.ok).sort((a, b) => b.score - a.score)[0]?.tone ?? null;
}

/** The theme as drawn straight on the picture: ink colours, the accent toned for `bg`, other items in the ink. */
export function overTheme(theme: Theme, tone: "light" | "dark", bg: number): Theme {
  const ink = inkOf(theme, tone);
  const toward = tone === "dark" ? "#000000" : "#FFFFFF";
  const accent = readableAccent(theme.accent, bg, toward) ?? mixHex(theme.accent, toward, 0.6);
  return { ...theme, ...ink, accent, accent2: ink.text, panel: tone === "light" ? "#161616" : "#FFFFFF", border: "none", shadow: "none" };
}

type Side = "left" | "right" | "top" | "bottom";

/** Interval [from, to] along the axis that starts at `side` (px from that edge). */
function along(side: Side, r: Rect, W: number, H: number): [number, number] {
  switch (side) {
    case "left": return [r.x, r.x + r.w];
    case "right": return [W - (r.x + r.w), W - r.x];
    case "top": return [r.y, r.y + r.h];
    case "bottom": return [H - (r.y + r.h), H - r.y];
  }
}

const OPPOSITE: Record<Side, string> = { left: "to right", right: "to left", top: "to bottom", bottom: "to top" };

/** Fade length beyond the panel's far side, as a fraction of the frame: long enough not to read as an edge. */
const FADE = 0.14;
/** Shortest fade, over the head only (it may run over the hair line). */
const SHORT_FADE = 0.045;

/** Eased stops from SCRIM_FAR at `from` to nothing at `to` (px along the gradient): 1 − smoothstep, no visible band. */
function fadeStops(from: number, to: number): string {
  return [0, 0.15, 0.3, 0.45, 0.6, 0.75, 0.9, 1]
    .map((t) => `rgba(0,0,0,${(SCRIM_FAR * (1 - t * t * (3 - 2 * t))).toFixed(3)}) ${(from + t * (to - from)).toFixed(1)}px`)
    .join(", ");
}

/**
 * The scrim for a panel (px) on a W×H canvas: a black gradient from the frame edge nearest the panel, at
 * SCRIM_EDGE there and SCRIM_FAR at the panel's far side, then an eased fade over FADE of the frame. Above a
 * face (fractions) the fade is cut short at the hair line, in a column as wide as the head with wide soft sides,
 * so the long fade still runs down the wall on either side. An edge whose band would cross the face is not used;
 * with no usable edge (a centred panel, a face on every side) a soft dark box around the panel instead.
 */
export function scrimFor(rect: Rect, W: number, H: number, face?: Rect): Extract<Look, { kind: "scrim" }> {
  const f = face && { x: face.x * W, y: face.y * H, w: face.w * W, h: face.h * H };
  const wide = rect.w >= 0.75 * W;
  const tall = rect.h >= 0.75 * H;
  const sides: Side[] = wide && !tall ? ["top", "bottom"] : tall && !wide ? ["left", "right"] : wide && tall ? [] : ["left", "right", "top", "bottom"];
  const dim = (s: Side) => (s === "left" || s === "right" ? W : H);
  const usable = sides
    .map((s) => ({ s, near: along(s, rect, W, H)[0], far: along(s, rect, W, H)[1], face: f ? along(s, f, W, H) : undefined }))
    // the band runs the whole frame across: a face before the panel's far side would sit under it (touching
    // the hair line is fine, as for placement)
    .filter((o) => !o.face || o.face[0] >= o.far - 0.04 * dim(o.s))
    // a centred panel, or a band in the middle of the frame, has no nearby edge
    .filter((o) => o.near / dim(o.s) <= 0.15)
    .sort((a, b) => a.near / dim(a.s) - b.near / dim(b.s));
  const best = usable[0];
  if (!best) {
    const blur = 0.05 * Math.min(W, H);
    return { kind: "scrim", halo: { x: rect.x - blur, y: rect.y - blur, w: rect.w + 2 * blur, h: rect.h + 2 * blur, blur } };
  }
  const d = dim(best.s);
  const dir = OPPOSITE[best.s];
  const long = best.far + FADE * d;
  const background = `linear-gradient(${dir}, rgba(0,0,0,${SCRIM_EDGE}) 0px, ${fadeStops(best.far, long)})`;
  const short = best.face ? Math.max(best.far + SHORT_FADE * d, Math.min(long, best.face[0] - 0.01 * d)) : long;
  if (!f || short >= long - 1) return { kind: "scrim", layers: [{ background }] };
  // One layer, so the panel always has the full scrim (two overlapping half-masked layers come out lighter).
  // Its mask is the union of: everything outside the head's column (wide soft sides: the fade's end slopes
  // from the hair line down the wall instead of stepping), and along the band, all of it up to the panel's far
  // side, then the share of the long fade that the short one keeps, so over the head it ends at the hair line.
  const across = best.s === "top" || best.s === "bottom";
  const [c0, c1] = across ? [f.x, f.x + f.w] : [f.y, f.y + f.h];
  const soft = 0.6 * (c1 - c0);
  const column = `linear-gradient(${across ? "to right" : "to bottom"}, black ${(c0 - soft).toFixed(1)}px, transparent ${c0.toFixed(1)}px, transparent ${c1.toFixed(1)}px, black ${(c1 + soft).toFixed(1)}px)`;
  const ease = (from: number, to: number, at: number) => { const t = Math.min(1, Math.max(0, (at - from) / (to - from))); return 1 - t * t * (3 - 2 * t); };
  const share = [0, 0.15, 0.3, 0.45, 0.6, 0.75, 0.9, 1].map((k) => {
    const at = best.far + k * (short - best.far);
    const keep = ease(best.far, short, at) / Math.max(1e-6, ease(best.far, long, at));
    return `rgba(0,0,0,${Math.min(1, keep).toFixed(3)}) ${at.toFixed(1)}px`;
  });
  const alongBand = `linear-gradient(${dir}, black 0px, ${share.join(", ")})`;
  return { kind: "scrim", layers: [{ background, mask: `${column}, ${alongBand}` }] };
}

/** The ink that reads better on the measured picture (dark against its darkest part, light against its brightest). */
function betterInk(theme: Theme, b: Pick<Behind, "lo" | "hi">): "dark" | "light" {
  return inkContrast(theme, "dark", b.lo) >= inkContrast(theme, "light", b.hi) ? "dark" : "light";
}

/**
 * Why a chart asked to go without a scrim will not read there, for the person who asked (null when it reads):
 * the picture behind it was not measured, or is too mixed for any text colour.
 */
export function clearWarning(theme: Theme, behind?: Behind): string | null {
  if (!behind) return "没量到图表背后的画面，直接透出可能看不清，建议用自动或渐变遮罩";
  if (clearInk(theme, behind)) return null;
  return "这里直接透出看不清（背后画面有亮有暗），建议用渐变遮罩";
}

/**
 * How a chart is drawn on this canvas: `surface` is the user's choice ("auto" decides from the measurement),
 * `behind` the measurement for this canvas size.
 */
export function chooseLook(o: { surface: Surface; place: string; rect: Rect; W: number; H: number; theme: Theme; bg?: "dim" | "solid"; behind?: Behind }): { look: Look; theme: Theme } {
  const { theme } = o;
  // a look made of cards (现场手记's paper scenes) has no colours for the bare picture: it keeps its card
  if (o.surface === "card" || (o.surface === "auto" && !theme.over)) return { look: { kind: "card" }, theme };
  if (o.place === "full") return { look: { kind: "stage" }, theme: overTheme(theme, "light", o.bg === "solid" ? STAGE_SOLID : underBlack(STAGE_DIM)) };
  const b = o.behind?.place === o.place ? o.behind : undefined;
  // under the scrim: the brightest of the measured picture (or a white wall) darkened by its weakest part
  const scrim = () => ({ look: scrimFor(o.rect, o.W, o.H, o.behind?.face) as Look, theme: overTheme(theme, "light", underBlack(SCRIM_FAR, b?.hi ?? 1)) });
  if (o.surface === "scrim") return scrim();
  const ink = b ? clearInk(theme, b) : null;
  if (ink) return { look: { kind: "clear", ink }, theme: overTheme(theme, ink, ink === "dark" ? b!.lo : b!.hi) };
  // asked for no scrim where it does not read: the text colour that reads better on what was measured (light
  // with a shadow when nothing was); the person who asked is told (clearWarning)
  if (o.surface === "clear") {
    const tone = b ? betterInk(theme, b) : "light";
    return { look: { kind: "clear", ink: tone }, theme: overTheme(theme, tone, b ? (tone === "dark" ? b.lo : b.hi) : 0.5) };
  }
  return scrim();
}
