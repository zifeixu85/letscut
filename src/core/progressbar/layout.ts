import { captionPx } from "../captions.ts";
import type { Project } from "../model.ts";
import { isTall, platformZones, type Size } from "../safe-area.ts";
import { masterFormatId } from "../visuals/formats.ts";
import { clipGeometry } from "../visuals/layout.ts";
import { barStyle } from "./catalog.ts";
import type { BarAnchor, BarCover, BarPlace } from "./model.ts";
import { barLayout, barSpec, type BarSegment } from "./timeline.ts";

/**
 * Where the bar sits and how big it is, in canvas px. The platform areas come from core/safe-area; the only numbers here
 * are the bar's own proportions. A position dragged by hand is kept for that size, and no rule moves it.
 */

export interface BarRect { x: number; y: number; w: number; h: number }

const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
const unit = (s: Size) => Math.min(s.width, s.height) / 100;

/** Heights by style, in hundredths of the short side. */
const HEIGHT: Record<string, number> = { band: 6.4, line: 1.3, beads: 10 };
/** Thin styles stay off the edges, so the line reads as a line. */
const INSET: Record<string, number> = { band: 0, line: 3, beads: 4 };
/** Gap to the status bar, the captions or the buttons, in hundredths of the short side. */
const GAP = 1.6;
/** The caption block is measured for two lines. */
const CAPTION_LINES = 2.6;

export const barHeight = (style: string, size: Size): number => even((HEIGHT[barStyle(style).id] ?? HEIGHT.band!) * unit(size));

function zoneBottom(size: Size, name: string): number {
  return platformZones(size).find((z) => z.name === name)?.box[3] ?? 0;
}

/** Top of the caption block (its y is the bottom of the block). */
function captionTop(p: Project): number {
  const { settings } = p;
  return settings.captionStyle.y * settings.height - captionPx(settings.captionStyle.size, settings) * CAPTION_LINES;
}

function anchorRect(p: Project, anchor: Placed, style: string): BarRect {
  const size: Size = p.settings;
  const h = barHeight(style, size);
  const inset = Math.round((INSET[barStyle(style).id] ?? 0) * unit(size));
  const wide = { x: inset, w: even(size.width - inset * 2) };
  if (anchor === "top") return { ...wide, y: Math.round(zoneBottom(size, "顶部状态栏") + GAP * unit(size)), h };
  if (anchor === "bottom") return { ...wide, y: size.height - h, h };
  const y = Math.round(captionTop(p) - GAP * unit(size) - h);
  if (anchor === "wide") return { x: 0, w: even(size.width), y, h };
  const buttons = platformZones(size).find((z) => z.name === "右侧按钮");
  const right = buttons ? buttons.box[0] - GAP * unit(size) : size.width - inset;
  const left = buttons ? GAP * 2 * unit(size) : inset;
  return { x: Math.round(left), w: even(right - left), y, h };
}

/**
 * The burned-in bar's box on the canvas, through the same geometry as the picture itself: the first clip of that footage
 * on a picture track. Null when the footage is not on the timeline.
 */
export function coverRect(p: Project, cover: BarCover): BarRect | null {
  const asset = p.assets.find((a) => a.id === cover.assetId);
  if (!asset) return null;
  const canvas: Size = p.settings;
  for (const track of p.tracks) {
    if (track.kind !== "video" && track.kind !== "overlay") continue;
    const clip = track.clips.find((c) => c.assetId === cover.assetId);
    if (!clip) continue;
    const g = clipGeometry(canvas, track.kind, clip, asset);
    const crop = g.crop ?? { x: 0, y: 0, w: g.source.width, h: g.source.height };
    const kx = g.box.w / crop.w;
    const ky = g.box.h / crop.h;
    const x = g.box.x + (cover.x - crop.x) * kx;
    const y = g.box.y + (cover.y - crop.y) * ky;
    // whole pixels outward, so the cover never comes up a pixel short; top and bottom on even rows, where the export
    // places a picture anyway (4:2:0 video moves an odd row up by one)
    const left = Math.floor(x);
    const top = Math.floor(y / 2) * 2;
    const bottom = Math.ceil((y + cover.h * ky) / 2) * 2;
    return { x: left, y: top, w: even(Math.ceil(x + cover.w * kx) - left), h: bottom - top };
  }
  return null;
}

/** A rule set on one size also reaches the others: on a tall one nothing stays on the bottom edge, the platform's text covers it. */
function resolveAuto(size: Size, anchor: BarAnchor): Exclude<BarAnchor, "auto"> {
  if (isTall(size)) return anchor === "auto" || anchor === "bottom" ? "top" : anchor;
  return anchor === "auto" ? "bottom" : anchor;
}

/** Where the bar is in this project's size. */
export function barRect(p: Project): BarRect {
  const spec = barSpec(p);
  const size: Size = p.settings;
  const place = spec.places?.[masterFormatId(size)];
  const h = place?.h ? even(place.h * size.height) : barHeight(spec.style, size);
  if (place) return { x: Math.round(place.x * size.width), y: Math.round(place.y * size.height), w: even(place.w * size.width), h };
  const anchor = resolveAuto(size, spec.anchor);
  // a cover whose footage left the timeline falls back to the rule
  if (anchor === "cover") return (spec.cover && coverRect(p, spec.cover)) || anchorRect(p, isTall(size) ? "top" : "bottom", spec.style);
  return anchorRect(p, anchor, spec.style);
}

export interface BarSnap { anchor: Exclude<BarAnchor, "auto">; rect: BarRect }

type Placed = Exclude<BarAnchor, "auto" | "cover">;

/**
 * The positions a drag snaps to in this size. 贴底边 only where nothing covers the bottom edge; 通栏 only on a tall frame,
 * where it differs from 字幕上方 (chosen on a wide frame it would reach under the buttons of a tall version nobody looked at).
 */
export function barSnaps(p: Project): BarSnap[] {
  const { style, cover } = barSpec(p);
  const anchors: Placed[] = isTall(p.settings) ? ["top", "caption", "wide"] : ["top", "caption", "bottom"];
  const covered = cover ? coverRect(p, cover) : null;
  return [...(covered ? [{ anchor: "cover" as const, rect: covered }] : []), ...anchors.map((anchor) => ({ anchor, rect: anchorRect(p, anchor, style) }))];
}

/** How close to a snap point a drag has to come, in hundredths of the short side. */
const SNAP = 2.4;

/** The result of a drag: back on a snap point, or a place of its own, inside the picture. */
export function placeFromDrag(p: Project, rect: BarRect): { anchor?: Exclude<BarAnchor, "auto">; place?: BarPlace; rect: BarRect } {
  const { width: W, height: H } = p.settings;
  const reach = SNAP * unit(p.settings);
  const near = barSnaps(p).find((s) => Math.abs(s.rect.y - rect.y) <= reach && Math.abs(s.rect.w - rect.w) <= reach * 2 && Math.abs(s.rect.x - rect.x) <= reach * 2);
  if (near) return { anchor: near.anchor, rect: near.rect };
  const w = Math.min(W, rect.w);
  const x = Math.min(W - w, Math.max(0, rect.x));
  const y = Math.min(H - rect.h, Math.max(0, rect.y));
  // a height of its own (a cover taller than the style's) goes along
  const own = rect.h !== barHeight(barSpec(p).style, p.settings);
  return { place: { x: x / W, y: y / H, w: w / W, ...(own ? { h: rect.h / H } : {}) }, rect: { ...rect, x, y, w } };
}

const LATIN_EM = 0.56;

/** Rough width of a line of text at 1 px: CJK about 1 em, Latin about 0.56 em. */
export function textEm(text: string): number {
  let em = 0;
  for (const ch of text) em += /[⺀-￯]/.test(ch) ? 1 : ch === " " ? 0.3 : LATIN_EM;
  return em;
}

/** Text on the band, as a fraction of its height: as large as fits, down to the smallest that still reads. */
const LABEL_MAX = 0.5;
const LABEL_MIN = 0.36;
/** Space kept at each end of a segment, as a fraction of the text size. */
const LABEL_PAD = 0.7;

const roomOf = (s: BarSegment, width: number, px: number) => (s.to - s.from) * width - px * LABEL_PAD * 2;

/** The size all the titles share on a band of this width and height. */
export function labelPx(segments: BarSegment[], width: number, height: number): number {
  const max = height * LABEL_MAX;
  const min = height * LABEL_MIN;
  const fits = segments.filter((s) => s.title).map((s) => {
    const em = textEm(s.title);
    return ((s.to - s.from) * width) / (em + LABEL_PAD * 2);
  });
  return Math.max(min, Math.min(max, ...fits));
}

export interface BarFitIssue {
  /** segment number, from 0 */
  index: number;
  title: string;
  /** Chinese characters that do fit */
  room: number;
  /** Latin letters that do fit, about */
  latin: number;
}

/** Titles that do not fit in their segment, even at the smallest size. */
export function barFit(p: Project): BarFitIssue[] {
  const t = barLayout(p);
  if (!t) return [];
  const spec = barSpec(p);
  if (barStyle(spec.style).id !== "band") return [];
  const { w, h } = barRect(p);
  const px = labelPx(t.segments, w, h);
  return t.segments.flatMap((s, index) => {
    if (!s.title || textEm(s.title) * px <= roomOf(s, w, px)) return [];
    const em = Math.max(0, roomOf(s, w, px) / px);
    return [{ index, title: s.title, room: Math.floor(em), latin: Math.floor(em / LATIN_EM) }];
  });
}
