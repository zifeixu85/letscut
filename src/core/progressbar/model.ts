import { z } from "zod";

/**
 * A progress bar over the whole video. The look lives here, in `settings.progressBar`; the segments
 * are ordinary clips without a file on the track BAR_TRACK, so every edit that moves the timeline moves them too.
 * One bar per project. Style and palette are plain strings so a project made by a later version still opens.
 */

export const BAR_TRACK = "trk_progressbar";
export const BAR_TRACK_NAME = "进度条";
export const MAX_SEGMENTS = 12;

/**
 * Where the bar sits unless it was dragged: `auto` follows the platform rule, the others are the snap points. `cover`
 * lies over a bar burned into the footage (see `cover` below).
 */
export const BarAnchor = z.enum(["auto", "top", "caption", "wide", "bottom", "cover"]);
export type BarAnchor = z.infer<typeof BarAnchor>;

/** A position dragged by hand, as fractions of the canvas: left edge, top edge, width, and a height of its own when it has one. */
export const BarPlace = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0.05).max(1), h: z.number().min(0.002).max(1).optional() });
export type BarPlace = z.infer<typeof BarPlace>;

const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);

/** Colours of the user's own (or read from a burned-in bar), over the palette's. */
export const BarColors = z.object({ track: Hex, label: Hex, ink: Hex }).partial();
export type BarColors = z.infer<typeof BarColors>;

/**
 * A bar burned into the footage that ours covers: its box in the source picture (px of the asset). It moves with the
 * picture, so it stays covered in every size and however the clip is scaled.
 */
export const BarCover = z.object({ assetId: z.string(), x: z.number().nonnegative(), y: z.number().nonnegative(), w: z.number().positive(), h: z.number().positive() });
export type BarCover = z.infer<typeof BarCover>;

/**
 * When the progress runs, against when the bar shows (µs): `lead` is how far it had run when the bar appears (it shows
 * partly filled), `rest` how long it stays full before the bar goes. Negative: it starts late, or never fills. A bar
 * that copies one burned into the footage needs this to put its lines where the old ones were.
 */
export const BarTiming = z.object({ lead: z.number().int(), rest: z.number().int() });
export type BarTiming = z.infer<typeof BarTiming>;

export const ProgressBar = z.object({
  style: z.string().default("band"),
  palette: z.string().default("yellow"),
  /** a colour of the user's own for the progress, in place of the palette's (#RRGGBB) */
  fill: Hex.optional(),
  colors: BarColors.optional(),
  cover: BarCover.optional(),
  timing: BarTiming.optional(),
  anchor: BarAnchor.default("auto"),
  /** dragged positions by format id ("9:16"): each size keeps its own, the others stay on the rule */
  places: z.record(z.string(), BarPlace).optional(),
});
export type ProgressBar = z.infer<typeof ProgressBar>;
