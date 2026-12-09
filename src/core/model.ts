import { z } from "zod";
import { DEFAULT_CAPTION_Y } from "./safe-area.ts";
import { BAR_TRACK, ProgressBar } from "./progressbar/model.ts";
import { Cover, isCoverTrack } from "./cover.ts";
import { Transition } from "./transitions/model.ts";

/** All timeline times are integer microseconds (same unit as 剪映 drafts). */
export const US = 1_000_000;
export const Micro = z.number().int().nonnegative();

export const AssetKind = z.enum(["video", "audio", "image"]);
export type AssetKind = z.infer<typeof AssetKind>;

export const Word = z.object({
  /** source time (µs) inside the asset */
  start: Micro,
  end: Micro,
  text: z.string(),
});
export type Word = z.infer<typeof Word>;

export const Asset = z.object({
  id: z.string(),
  kind: AssetKind,
  name: z.string(),
  /** absolute path on disk; source folders are read-only */
  path: z.string(),
  duration: Micro,
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  fps: z.number().optional(),
  hasAudio: z.boolean().default(false),
  /** library category for audio: music / sfx / voice */
  role: z.enum(["footage", "music", "sfx", "voice", "image", "graphic"]).default("footage"),
  /** alternate file for other tools (e.g. ProRes 4444 .mov of a transparent graphic for 剪映) */
  altPath: z.string().optional(),
  /** source HTML of an AI motion graphic, kept so it can be revised */
  html: z.string().optional(),
  /** source of AI-generated audio (Tone.js program, or the voiceover text), kept so it can be revised */
  code: z.string().optional(),
  /** word-level transcript in source time, when transcribed */
  words: z.array(Word).optional(),
  tags: z.array(z.string()).default([]),
  /** parameterised graphic (chart, title card…): rebuilt for every output size; see core/visuals */
  visual: z.object({ template: z.string(), params: z.record(z.string(), z.unknown()), style: z.string().optional() }).optional(),
  /** where an online stock clip came from (provider, page, author) */
  credit: z.string().optional(),
  /**
   * A processed copy of another asset (voice cleanup, background removal, slow motion…): `offset` is the source
   * time of this file's start, `effects` the chain applied (always from the original, never stacked on a copy).
   */
  derivedFrom: z.object({
    assetId: z.string(),
    offset: Micro,
    effects: z.array(z.object({ id: z.string(), params: z.record(z.string(), z.unknown()).default({}) })),
  }).optional(),
});
export type Asset = z.infer<typeof Asset>;
export type AssetVisual = NonNullable<Asset["visual"]>;

export const TrackKind = z.enum(["video", "overlay", "caption", "text", "voice", "music", "sfx"]);
export type TrackKind = z.infer<typeof TrackKind>;

export const Transform = z.object({
  x: z.number().default(0),
  y: z.number().default(0),
  scale: z.number().positive().default(1),
  rotation: z.number().default(0),
  opacity: z.number().min(0).max(1).default(1),
});
export type Transform = z.infer<typeof Transform>;

/** A shadow under the letters, or a glow around them, in one colour. */
export const TextEffect = z.object({ kind: z.enum(["shadow", "glow"]), color: z.string() });
export type TextEffect = z.infer<typeof TextEffect>;

/** Laying out a free text (titles): what 剪映 and the 文字 panel set beyond size and colour. All unset = as before. */
const TextLayout = {
  /** text box width, a fraction of the canvas width: lines wrap inside it and `align` aligns them in it; unset = as wide as the text */
  width: z.number().min(0.05).max(1).nullable().optional(),
  /** line height, a multiple of the font size; unset = the font's own */
  lineHeight: z.number().min(0.8).max(3).nullable().optional(),
  /** extra space between letters, a fraction of the font size */
  letterSpacing: z.number().min(-0.2).max(1).nullable().optional(),
  effect: TextEffect.nullable().optional(),
};

export const TextStyle = z.object({
  font: z.string().default("Noto Sans SC"),
  size: z.number().positive().default(64),
  color: z.string().default("#FFFFFF"),
  strokeColor: z.string().default("#000000"),
  strokeWidth: z.number().nonnegative().default(4),
  background: z.string().nullable().default(null),
  bold: z.boolean().default(true),
  /** vertical position as fraction of canvas height (0 top, 1 bottom) */
  y: z.number().min(0).max(1).default(DEFAULT_CAPTION_Y),
  align: z.enum(["left", "center", "right"]).default("center"),
  /** captions: a font per writing system (core/captions.ts `scriptOf`, e.g. latin), for lines not in `font`'s; unset = the template's */
  fonts: z.record(z.string(), z.string()).optional(),
  ...TextLayout,
});
export type TextStyle = z.infer<typeof TextStyle>;

/** Partial style override (no defaults, so unset fields fall back to the track/caption style). */
export const TextStylePatch = z.object({
  font: z.string(),
  size: z.number().positive(),
  color: z.string(),
  strokeColor: z.string(),
  strokeWidth: z.number().nonnegative(),
  background: z.string().nullable(),
  bold: z.boolean(),
  y: z.number().min(0).max(1),
  align: z.enum(["left", "center", "right"]),
  fonts: z.record(z.string(), z.string()),
  ...TextLayout,
}).partial();
export type TextStylePatch = z.infer<typeof TextStylePatch>;

/**
 * Shape a visual clip is cut to (circle avatar, rounded window…). The window is the part of the source that
 * shows: centre `cx/cy` (0–1 of the source frame) and `zoom` (1 = the largest window of that shape).
 */
export const Mask = z.object({
  shape: z.enum(["circle", "rounded", "rect"]),
  /** corner radius of "rounded", fraction of the shorter side of the window (0–0.5) */
  radius: z.number().min(0).max(0.5).default(0.14),
  /** border width in canvas px for a 1080 px short side */
  border: z.number().min(0).max(60).default(0),
  borderColor: z.string().default("#FFFFFF"),
  /** drop shadow strength 0–1 */
  shadow: z.number().min(0).max(1).default(0),
  cx: z.number().min(0).max(1).default(0.5),
  cy: z.number().min(0).max(1).default(0.5),
  /** how big the picture is inside the window: 1 = just filling it, below 1 = smaller than it, with black around */
  zoom: z.number().min(0.5).max(8).default(1),
  /** window aspect (w/h) for rounded / rect; the source aspect when unset; a circle is always 1 */
  aspect: z.number().min(0.2).max(5).optional(),
});
export type Mask = z.infer<typeof Mask>;

export const Focus = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  /** subject (face) height as a fraction of the frame height, when known */
  size: z.number().min(0).max(1).optional(),
  /** the subject is a person (false: an object, a slide, a screen); unknown on older projects */
  person: z.boolean().optional(),
});
export type Focus = z.infer<typeof Focus>;

/** How a visual clip is laid out in one output size (format id such as "9:16"); unset fields are derived. */
export const ClipFormat = z.object({
  focus: Focus.optional(),
  transform: Transform.partial().optional(),
  hidden: z.boolean().optional(),
});
export type ClipFormat = z.infer<typeof ClipFormat>;

/** Per-word timing inside a caption clip (offsets from the clip start), used by animated templates. */
export const CaptionWord = z.object({ t: Micro, d: Micro, text: z.string() });
export type CaptionWord = z.infer<typeof CaptionWord>;

/**
 * A clip that follows something in the picture (text stuck to a moving object): offsets in canvas fractions added
 * to the clip's position, at times in µs from the clip start. Made by the follow_object tool from on-device tracking.
 */
export const FollowPath = z.object({
  points: z.array(z.object({ t: Micro, x: z.number().min(-2).max(2), y: z.number().min(-2).max(2) })).min(2).max(20_000),
  /** what is followed, for people reading the project ("face", "box") */
  target: z.string().max(40).optional(),
});
export type FollowPath = z.infer<typeof FollowPath>;

export const Clip = z.object({
  id: z.string(),
  /** timeline position (µs) */
  start: Micro,
  duration: Micro.refine((d) => d > 0, "duration must be > 0"),
  assetId: z.string().optional(),
  /** source in-point (µs) for media clips */
  in: Micro.default(0),
  speed: z.number().positive().default(1),
  volume: z.number().min(0).max(4).default(1),
  fadeIn: Micro.default(0),
  fadeOut: Micro.default(0),
  transform: Transform.optional(),
  text: z.string().optional(),
  style: TextStylePatch.optional(),
  /** user-facing label */
  label: z.string().optional(),
  /** caption clips: word timings for karaoke / word-pop templates */
  words: z.array(CaptionWord).optional(),
  /**
   * caption clips without word timing (typed, laid out by reading speed, from a 剪映 draft): how long the line was laid
   * out (µs). 「多停一会儿」 adds to it and 「跟着说话」 goes back to it (core/caption-timing.ts)
   */
  laidOut: Micro.optional(),
  /** caption clips: words to emphasize (template decides how) */
  keywords: z.array(z.string()).optional(),
  /** caption clips: translations by language code, e.g. { en: "...", ar: "..." } */
  translations: z.record(z.string(), z.string()).optional(),
  /** visual clips: cut the picture to a shape (picture-in-picture, circle avatar) */
  mask: Mask.optional(),
  /** visual clips: "cover" fills the frame (cropping around `focus`); default contain on the main track */
  fit: z.enum(["contain", "cover"]).optional(),
  /** visual clips: "blur" fills the empty bars around the picture with a blurred copy of it */
  backdrop: z.enum(["blur"]).optional(),
  /** visual clips: 背景压暗, how much darker that blurred fill is (0–1; unset = the default, core/visuals/backdrop.ts) */
  backdropDim: z.number().min(0).max(1).optional(),
  /** visual clips: where the subject is in the source (0–1); crops for other output sizes keep it in view */
  focus: Focus.optional(),
  /** visual clips: layout per output size, keyed by format id ("9:16", "1:1"…) */
  formats: z.record(z.string(), ClipFormat).optional(),
  /** a muted copy that follows the main speech (picture-in-picture of the speaker): transcript cuts cut it in sync */
  sync: z.boolean().optional(),
  /** clips made together (e.g. footage + speaker circle) are selected and removed together */
  group: z.string().optional(),
  /** text clips: move with something in the picture */
  follow: FollowPath.optional(),
  /** a cover over something burned into the picture, on a cover track (core/cover.ts) */
  cover: Cover.optional(),
  /** switched off (剪映's 停用片段): stays on the timeline, but nothing plays, shows or is exported from it (core/playable.ts) */
  disabled: z.boolean().optional(),
  /** false: no part in ducking (music clips are not lowered under speech; speech clips do not lower the music) */
  duck: z.boolean().optional(),
  /** visual clips: the transition into the next clip on the same track, centred on the cut (core/transitions) */
  transition: Transition.optional(),
  /** which storyboard shot this clip was made for (core/storyboard): the storyboard view and the timeline follow each other through it */
  shotId: z.string().optional(),
});
export type Clip = z.infer<typeof Clip>;

export const Track = z.object({
  id: z.string(),
  kind: TrackKind,
  name: z.string(),
  muted: z.boolean().default(false),
  hidden: z.boolean().default(false),
  locked: z.boolean().default(false),
  /** level of the whole track, multiplying each clip's volume (0–2); unset = 1 */
  volume: z.number().min(0).max(2).optional(),
  clips: z.array(Clip),
});
export type Track = z.infer<typeof Track>;

/** One extra output size (see core/visuals/formats.ts for the ids and their pixel sizes). */
export const OutputFormat = z.object({
  /** "16:9" | "9:16" | "1:1" | "4:5" | "3:4" */
  id: z.string(),
  /** caption position in this size (fraction of the height); derived from the size when unset */
  captionY: z.number().min(0).max(1).optional(),
  /** caption size multiplier in this size */
  captionScale: z.number().min(0.5).max(2).optional(),
  /** how the main footage fills this size: "cover" crops around the subject, "blur" shows it whole over a blurred fill */
  fit: z.enum(["cover", "blur"]).optional(),
});
export type OutputFormat = z.infer<typeof OutputFormat>;

export const Settings = z.object({
  width: z.number().int().positive().default(1920),
  height: z.number().int().positive().default(1080),
  fps: z.number().positive().default(30),
  /** music volume while voice is speaking (auto ducking), 0..1 */
  duckTo: z.number().min(0).max(1).default(0.25),
  /** false: music is not lowered under speech at all (duckTo is kept for when it is turned back on); unset = on */
  ducking: z.boolean().optional(),
  captionStyle: TextStyle.default(TextStyle.parse({})),
  /** caption template id (see core/captions.ts) */
  captionTemplate: z.string().default("classic"),
  /** spoken language of the source captions */
  sourceLang: z.string().default("zh"),
  /** which caption languages are shown, top line first: "src" = source text, or a translation language code (max 2) */
  captionLines: z.array(z.string()).max(2).default(["src"]),
  /** the second caption line's size against the first; unset = 0.62 */
  captionSecondScale: z.number().min(0.3).max(1).optional(),
  /** extra output sizes made from this edit (the project's own size is the main version) */
  formats: z.array(OutputFormat).optional(),
  /** how long caption lines stay: "read" (long enough to read, the default for new captions) or "speech" (only while spoken); unset = captions made before this setting existed */
  captionHold: z.enum(["read", "speech"]).optional(),
  /** 出片体检 suggestions the user set aside for this project (finding kinds, see core/checkup/model.ts) */
  checkupIgnored: z.array(z.string()).optional(),
  /** the progress bar's look and position; its segments are clips on their own track (core/progressbar) */
  progressBar: ProgressBar.optional(),
  /** the canvas where no picture covers it (#RRGGBB); unset = black */
  background: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
});
export type Settings = z.infer<typeof Settings>;

export const Project = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  settings: Settings,
  assets: z.array(Asset),
  tracks: z.array(Track),
  /** free-form notes the AI keeps about the user's preferences for this project */
  memory: z.array(z.string()).default([]),
  /**
   * the project's storyboard (分镜, one of the editor's views since 2026-11-10): its shape is ProjectStoryboard in
   * core/storyboard/model.ts, which checks it on reading; it is kept here as it is so this file does not depend on it
   */
  storyboard: z.record(z.string(), z.unknown()).optional(),
  /**
   * the project's canvas (画布, the editor's third view): its shape is ProjectCanvas in
   * core/canvas/model.ts, which checks it on reading; kept here as it is, like the storyboard
   */
  canvas: z.record(z.string(), z.unknown()).optional(),
  /**
   * the project's own assets (本片资产, called anchors in code because `assets` are media files): ProjectAnchor in
   * core/canvas/anchors.ts. Projects from before 2026-11-11 still keep theirs in storyboard.anchors until first written here
   */
  anchors: z.array(z.record(z.string(), z.unknown())).optional(),
  version: z.number().int().nonnegative().default(0),
});
export type Project = z.infer<typeof Project>;

export const clipEnd = (c: Clip) => c.start + c.duration;

export function projectDuration(p: Project): number {
  let end = 0;
  // the progress bar and the covers go along with the video: they never make it longer
  for (const t of p.tracks) if (t.id !== BAR_TRACK && !isCoverTrack(t)) for (const c of t.clips) end = Math.max(end, clipEnd(c));
  return end;
}

export function findClip(p: Project, clipId: string): { track: Track; clip: Clip; index: number } | null {
  for (const track of p.tracks) {
    const index = track.clips.findIndex((c) => c.id === clipId);
    if (index >= 0) return { track, clip: track.clips[index]!, index };
  }
  return null;
}

export const DEFAULT_TRACKS: ReadonlyArray<{ kind: TrackKind; name: string }> = [
  { kind: "caption", name: "字幕" },
  { kind: "text", name: "文字" },
  { kind: "overlay", name: "画中画" },
  { kind: "video", name: "主画面" },
  { kind: "voice", name: "人声" },
  { kind: "music", name: "音乐" },
  { kind: "sfx", name: "音效" },
];

/** Map a source time inside a clip to timeline time, or null if outside. */
export function sourceToTimeline(c: Clip, sourceUs: number): number | null {
  const srcEnd = c.in + c.duration * c.speed;
  if (sourceUs < c.in || sourceUs > srcEnd) return null;
  return c.start + Math.round((sourceUs - c.in) / c.speed);
}

export function timelineToSource(c: Clip, timelineUs: number): number {
  return c.in + Math.round((timelineUs - c.start) * c.speed);
}

export function formatTime(us: number, fps = 30): string {
  const totalFrames = Math.round((us / US) * fps);
  const f = totalFrames % Math.round(fps);
  const s = Math.floor(totalFrames / fps);
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}:${String(f).padStart(2, "0")}`;
}
