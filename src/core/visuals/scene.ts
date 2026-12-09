import { panelFraction, shapeOf, type Placement } from "./html.ts";
import type { Rect, Size } from "./layout.ts";

/**
 * What is already in the picture, so packaging does not cover it: a coarse grid of how busy each part of the
 * frame is (faces, on-screen text, interface, products) measured from the pixels, plus facts the local AI
 * reads from frames (a finished video or raw footage, burned-in subtitles, a visible speaker).
 */

export interface BusyGrid { cols: number; rows: number; /** row-major, 0 (flat) … 1 (busy) */ cells: number[] }

export interface PictureFacts {
  /** "edited": a finished video (subtitles, titles, stickers or packaging already in the picture); "raw": camera / screen footage */
  mode: "edited" | "raw";
  burnedSubtitles: boolean;
  /** top of the burned-in subtitle band (0–1 of the height), when there is one */
  subtitleTop?: number;
  personVisible: boolean;
  /** one line about the picture, for the user */
  note: string;
  /** average busyness over the sampled frames */
  busy?: BusyGrid;
  /** "ai" when the local model looked at frames, "pixels" from the pixel check only */
  by: "ai" | "pixels";
}

/**
 * Busyness of a small greyscale frame (row-major bytes, width × height): per cell the local contrast and the
 * density of edges. Flat backgrounds score near 0; text, interface and faces score high.
 */
export function busyGrid(gray: Uint8Array, width: number, height: number, cols = 12, rows = 9): BusyGrid {
  const cells: number[] = [];
  const cw = width / cols;
  const ch = height / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x0 = Math.floor(c * cw);
      const x1 = Math.max(x0 + 1, Math.floor((c + 1) * cw));
      const y0 = Math.floor(r * ch);
      const y1 = Math.max(y0 + 1, Math.floor((r + 1) * ch));
      let sum = 0;
      let sq = 0;
      let n = 0;
      let edges = 0;
      let pairs = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const v = gray[y * width + x]!;
          sum += v;
          sq += v * v;
          n++;
          if (x + 1 < x1) { pairs++; if (Math.abs(v - gray[y * width + x + 1]!) > 22) edges++; }
          if (y + 1 < y1) { pairs++; if (Math.abs(v - gray[(y + 1) * width + x]!) > 22) edges++; }
        }
      }
      const mean = sum / n;
      const std = Math.sqrt(Math.max(0, sq / n - mean * mean));
      const edgeRate = pairs ? edges / pairs : 0;
      cells.push(Math.min(1, Math.max(std / 45, edgeRate * 2.2)));
    }
  }
  return { cols, rows, cells };
}

/** Cell-wise average of several grids (same layout). */
export function averageGrids(grids: BusyGrid[]): BusyGrid | undefined {
  if (!grids.length) return undefined;
  const { cols, rows } = grids[0]!;
  const cells = grids[0]!.cells.map((_, i) => grids.reduce((s, g) => s + (g.cells[i] ?? 0), 0) / grids.length);
  return { cols, rows, cells };
}

/** A cell this busy holds something (text, a face, interface); covering it covers content. */
export const BUSY_CELL = 0.45;

/**
 * Share of a rectangle (fractions of the frame) that lies on busy cells. Unlike an average, a small title or
 * a face inside a mostly empty area still counts.
 */
export function rectCovered(g: BusyGrid, r: Rect): number {
  // one cell of margin around content: a panel should not touch a heading or a face either
  const busy = (row: number, col: number) => row >= 0 && col >= 0 && row < g.rows && col < g.cols && g.cells[row * g.cols + col]! >= BUSY_CELL;
  const cells = g.cells.map((_, i) => {
    const row = Math.floor(i / g.cols);
    const col = i % g.cols;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (busy(row + dy, col + dx)) return 1;
    return 0;
  });
  return rectBusy({ ...g, cells }, r);
}

/** How busy the picture is under a rectangle (fractions of the frame), weighted by overlap. */
export function rectBusy(g: BusyGrid, r: Rect): number {
  let total = 0;
  let weight = 0;
  for (let row = 0; row < g.rows; row++) {
    for (let col = 0; col < g.cols; col++) {
      const cx0 = col / g.cols;
      const cy0 = row / g.rows;
      const ox = Math.max(0, Math.min(r.x + r.w, cx0 + 1 / g.cols) - Math.max(r.x, cx0));
      const oy = Math.max(0, Math.min(r.y + r.h, cy0 + 1 / g.rows) - Math.max(r.y, cy0));
      const w = ox * oy;
      if (!w) continue;
      total += w * g.cells[row * g.cols + col]!;
      weight += w;
    }
  }
  return weight ? total / weight : 0;
}

export interface PlacementChoice {
  placement: Exclude<Placement, "auto">;
  /** a full-frame takeover covers the picture with a solid stage instead of sitting on top of content */
  bg?: "dim" | "solid";
  /** shrink the speaker into a corner window meanwhile */
  speaker?: boolean;
  /** how busy the picture is under the chosen panel (0–1) */
  covers: number;
  why: string;
}

/** At most this share of a panel may sit on content; more and it would cover something. */
export const FREE_ENOUGH = 0.08;

/** A face of this height (fraction of the frame) or more: a talking head, not a small camera inset. */
export const TALKING_HEAD = 0.14;

/** The speaker's face as a box (fractions of the frame): forehead to chin, cheek to cheek, a little air. */
export function faceBox(face: { x: number; y: number; size: number }, canvas: Size): Rect {
  const h = face.size * 1.2;
  const w = (face.size * 1.1 * canvas.height) / canvas.width;
  return { x: face.x - w / 2 - 0.01, y: face.y - h / 2 - 0.01, w: w + 0.02, h: h + 0.02 };
}

const overlap = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/**
 * Where a chart or card goes without covering what matters. A talking head (`face` known and large): any side
 * or band that leaves the face free, the band above the head first in a portrait frame (「上图下人」). Otherwise
 * by the picture's content: the emptiest side / band; when every spot is busy (screen recordings, product
 * shots), a short full-frame takeover on a solid stage, with the speaker in a corner window if one is visible.
 * `avoid` marks a side already taken (a speaker window).
 */
export function choosePlacement(grid: BusyGrid | undefined, canvas: Size, opts: { personVisible?: boolean; avoid?: "left" | "right" | null; face?: { x: number; y: number; size?: number } } = {}): PlacementChoice {
  const shape = shapeOf(canvas);
  const candidates: Array<Exclude<Placement, "auto">> = shape === "wide" ? ["right", "left", "bottom", "top"] : ["top", "bottom"];
  const allowed = candidates.filter((c) => c !== opts.avoid);
  const face = opts.face;
  if (face?.size && face.size >= TALKING_HEAD && opts.personVisible !== false) {
    const head = faceBox({ x: face.x, y: face.y, size: face.size }, canvas);
    // touching the hair line is fine, covering the face is not
    const free = allowed.find((c) => overlap(panelFraction(shape, c), head) < head.w * head.h * 0.05);
    if (free) return { placement: free, covers: 0, why: free === "top" && shape !== "wide" ? "放在人物头顶上方，不挡脸" : "放在人物旁边，不挡脸" };
    return { placement: "full", bg: "solid", speaker: true, covers: 1, why: "人物占了画面中间，改成短暂全屏，人物缩到角落" };
  }
  if (!grid) return { placement: allowed[0]!, covers: 0, why: "没有画面信息，按默认位置" };
  const scored = allowed.map((c) => ({ c, b: rectCovered(grid, panelFraction(shape, c)) })).sort((a, b) => a.b - b.b);
  const best = scored[0]!;
  if (best.b <= FREE_ENOUGH) return { placement: best.c, covers: best.b, why: "放在画面较空的一侧，不挡主要内容" };
  return { placement: "full", bg: "solid", speaker: Boolean(opts.personVisible), covers: best.b, why: "画面各处都有内容，改成短暂全屏展示，不压在原画面上" };
}
