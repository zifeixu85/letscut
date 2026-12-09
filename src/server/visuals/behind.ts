import type { AssetVisual, Project } from "../../core/model.ts";
import { chartPanel } from "../../core/visuals/charts.ts";
import { projectFormats, projectForFormat } from "../../core/visuals/formats.ts";
import type { Rect } from "../../core/visuals/layout.ts";
import { faceOnCanvas, lin, sizeKey, type Behind } from "../../core/visuals/surface.ts";
import { templateInfo } from "../../core/visuals/templates.ts";
import { timelinePixels } from "../graphics.ts";

/**
 * What a chart will sit on: the picture under its panel, in every output size of the project, over a few
 * moments of the time it is on screen. The chart then goes without a scrim where that picture is clean enough
 * (see core/visuals/surface.ts) and keeps its scrim off the speaker's face.
 */

/** Moments looked at, as fractions of the time the chart is on screen (not one frame: people move, light changes). */
const MOMENTS = [0.15, 0.45, 0.75];
/** Width of the measured picture: plenty for a brightness distribution. */
const WIDTH = 240;
/**
 * The panel is judged region by region: a dark patch (hair) under one row of text fails that row even when it
 * is under a tenth of the whole panel.
 */
const COLS = 6;
const ROWS = 4;

const LUMA = Array.from({ length: 256 }, (_, c) => lin(c));
const round = (v: number) => Math.round(v * 1000) / 1000;

/** Relative luminance of the pixels inside `rect` (fractions), per region of a COLS × ROWS grid. */
function sample(px: { data: Buffer; width: number; height: number }, rect: Rect, cells: number[][]): void {
  const x0 = Math.max(0, Math.floor(rect.x * px.width));
  const x1 = Math.min(px.width, Math.ceil((rect.x + rect.w) * px.width));
  const y0 = Math.max(0, Math.floor(rect.y * px.height));
  const y1 = Math.min(px.height, Math.ceil((rect.y + rect.h) * px.height));
  for (let y = y0; y < y1; y++) {
    const row = Math.min(ROWS - 1, Math.floor(((y - y0) / Math.max(1, y1 - y0)) * ROWS));
    for (let x = x0; x < x1; x++) {
      const col = Math.min(COLS - 1, Math.floor(((x - x0) / Math.max(1, x1 - x0)) * COLS));
      const i = (y * px.width + x) * 3;
      cells[row * COLS + col]!.push(0.2126 * LUMA[px.data[i]!]! + 0.7152 * LUMA[px.data[i + 1]!]! + 0.0722 * LUMA[px.data[i + 2]!]!);
    }
  }
}

/** Darkest and brightest 10 % of the measured values. */
export function spread(values: number[]): { lo: number; hi: number } {
  const v = [...values].sort((a, b) => a - b);
  const at = (q: number) => v[Math.min(v.length - 1, Math.floor(q * v.length))]!;
  return { lo: round(at(0.1)), hi: round(at(0.9)) };
}

/** The worst region: the darkest of the regions' darkest 10 %, the brightest of their brightest 10 %. */
export function worstOf(cells: number[][]): { lo: number; hi: number } | null {
  const s = cells.filter((c) => c.length).map(spread);
  if (!s.length) return null;
  return { lo: Math.min(...s.map((x) => x.lo)), hi: Math.max(...s.map((x) => x.hi)) };
}

/**
 * The chart with `params.behind` measured (start µs, seconds on screen). Sizes that could not be measured, and
 * full-frame placements (they have their own stage), are left out: they get the scrim.
 */
export async function measureBehind<T extends AssetVisual>(p: Project, v: T, start: number, seconds: number): Promise<T> {
  if (templateInfo(v.template)?.group !== "chart") return v;
  const behind: Record<string, Behind> = {};
  for (const id of projectFormats(p.settings)) {
    const q = projectForFormat(p, id);
    const size = { width: q.settings.width, height: q.settings.height };
    const { place, rect } = chartPanel(v.params, size);
    if (place === "full") continue;
    const frames = await Promise.all(MOMENTS.map((k) => timelinePixels(q, Math.round(start + k * seconds * 1e6), WIDTH).catch(() => null)));
    const cells = Array.from({ length: COLS * ROWS }, () => [] as number[]);
    for (const f of frames) if (f) sample(f, rect, cells);
    const worst = worstOf(cells);
    if (!worst) continue;
    const face = faceOnCanvas(q, Math.round(start + seconds * 0.5e6));
    behind[sizeKey(size)] = { place, ...worst, ...(face ? { face: { x: round(face.x), y: round(face.y), w: round(face.w), h: round(face.h) } } : {}) };
  }
  return Object.keys(behind).length ? { ...v, params: { ...v.params, behind } } : v;
}
