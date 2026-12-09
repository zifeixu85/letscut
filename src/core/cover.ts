import { z } from "zod";

/**
 * A cover over something burned into the picture (双语成片: the original Chinese subtitles under the new
 * English ones). A rectangle on the canvas, filled with one colour or with the colour along one of its sides, taken
 * frame by frame from what is under it. Covers are clips without a file on their own tracks (`trk_cover`, then
 * `trk_cover_2`…), right above the main picture: under picture-in-picture, the progress bar, texts and subtitles.
 * Like the progress bar they never make the video longer. 剪映 drafts get a picture of the colour (src/jianying/covers.ts).
 */

export const COVER_TRACK = "trk_cover";
export const COVER_NAME = "遮挡";

export const isCoverTrack = (t: { id: string }): boolean => t.id === COVER_TRACK || t.id.startsWith(`${COVER_TRACK}_`);

export const CoverSide = z.enum(["top", "bottom", "left", "right"]);
export type CoverSide = z.infer<typeof CoverSide>;

export const CoverFill = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("solid"), color: z.string().regex(/^#[0-9A-Fa-f]{6}$/) }),
  /** the average colour of a thin strip just outside this side, frame by frame */
  z.object({ mode: z.literal("edge"), side: CoverSide }),
  /** the picture under it blurred past reading (what is burned in over a picture rather than over a plain band) */
  z.object({ mode: z.literal("blur") }),
]);
export type CoverFill = z.infer<typeof CoverFill>;

/** Where it covers, as fractions of the canvas from the top left, and how it is filled. */
export const Cover = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().min(0.002).max(1),
  h: z.number().min(0.002).max(1),
  fill: CoverFill,
}).refine((c) => c.x + c.w <= 1.0001 && c.y + c.h <= 1.0001, "遮挡块要整个在画面里");
export type Cover = z.infer<typeof Cover>;

export interface Rect { x: number; y: number; w: number; h: number }

/** The cover on a canvas, in its pixels. */
export const coverRect = (c: Pick<Cover, "x" | "y" | "w" | "h">, canvas: { width: number; height: number }): Rect => ({ x: c.x * canvas.width, y: c.y * canvas.height, w: c.w * canvas.width, h: c.h * canvas.height });

/** How thick the strip read for an edge fill is, as a fraction of the canvas short side (4 px on 1080). */
export const EDGE_STRIP = 4 / 1080;

/**
 * The strip whose colour fills the cover: just outside the chosen side, as long as that side. A side on the canvas edge
 * has nothing outside it: the strip is then just inside.
 */
export function edgeStrip(r: Rect, side: CoverSide, canvas: { width: number; height: number }): Rect {
  const t = Math.max(2, Math.round(Math.min(canvas.width, canvas.height) * EDGE_STRIP));
  if (side === "top") return { x: r.x, y: r.y - t >= 0 ? r.y - t : r.y, w: r.w, h: t };
  if (side === "bottom") return { x: r.x, y: r.y + r.h + t <= canvas.height ? r.y + r.h : r.y + r.h - t, w: r.w, h: t };
  if (side === "left") return { x: r.x - t >= 0 ? r.x - t : r.x, y: r.y, w: t, h: r.h };
  return { x: r.x + r.w + t <= canvas.width ? r.x + r.w : r.x + r.w - t, y: r.y, w: t, h: r.h };
}

/** How strong a blur fill is: its sigma as a fraction of the canvas short side (about 24 px on 1080). */
export const COVER_BLUR = 0.022;

export const SIDE_NAME: Record<CoverSide, string> = { top: "上边", bottom: "下边", left: "左边", right: "右边" };
