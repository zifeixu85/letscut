import type { Clip, Project, Settings, TextStylePatch, Track } from "./model.ts";
import type { OpInput } from "./ops.ts";

/**
 * 字幕和文字该放在哪：一份规范。默认值、派生尺寸、AI 的提示词和工具、工作台和出片体检都读这里，不各写各的数字
 * （放的时候就按规范放，AI 做出来的东西不该再被 AI 查出问题）。
 *
 * y 是文字块底边占画面高度的比例，所以多行字往上长。用户自己拖的位置不归这里管：这里只约束默认值和 AI。
 */

export interface Size { width: number; height: number }
/** left, top, right, bottom in canvas px */
export type ZoneBox = [number, number, number, number];
export interface Zone { name: string; box: ZoneBox }

/** taller than this (height / width): a phone feed, with the platform's buttons over the picture */
const TALL = 1.6;
const STATUS_BAR = 0.07;
const BOTTOM_AREA = 0.8;
const RIGHT_BUTTONS = 0.88;
const RIGHT_TOP = 0.4;
const RIGHT_BOTTOM = 0.85;

/** Lowest a caption or text block may end in a tall frame: clear of the bottom area. */
const TALL_LOWEST = 0.78;
/** Highest a block may end in a tall frame: a line or two of text below the status bar. */
const TALL_HIGHEST = 0.14;

/** The default position by format (fraction of the height; the bottom of the block). */
export const SAFE_CAPTION_Y: Record<string, number> = { "9:16": TALL_LOWEST, "3:4": 0.8, "4:5": 0.83, "1:1": 0.86, "16:9": 0.88 };
/** Captions on any other shape, and everything made before there was a rule per shape. */
export const DEFAULT_CAPTION_Y = 0.82;
/** A title on the text track when nothing says where it goes. */
export const DEFAULT_TEXT_Y = 0.45;

export const isTall = ({ width, height }: Size): boolean => height / width >= TALL;

/**
 * Where 抖音, 视频号, TikTok and Reels draw their own buttons and text over a vertical video. No platform publishes
 * these for ordinary posts and the third-party numbers disagree, so they are rough, and only ever make a suggestion.
 */
export function platformZones(size: Size): Zone[] {
  if (!isTall(size)) return [];
  const { width: W, height: H } = size;
  return [
    { name: "顶部状态栏", box: [0, 0, W, STATUS_BAR * H] },
    { name: "右侧按钮", box: [RIGHT_BUTTONS * W, RIGHT_TOP * H, W, RIGHT_BOTTOM * H] },
    { name: "底部文案区", box: [0, BOTTOM_AREA * H, W, H] },
  ];
}

/** Where captions start out on a canvas of this shape. */
export const captionYFor = (size: Size): number => (isTall(size) ? TALL_LOWEST : DEFAULT_CAPTION_Y);

const clampTall = (size: Size, y: number) => (isTall(size) ? Math.min(TALL_LOWEST, Math.max(TALL_HIGHEST, y)) : y);

/** A position from the AI or a template: inside a platform area it comes back to the nearest safe one. */
export const safeCaptionY = clampTall;
export const safeTextY = clampTall;

/** One sentence for AI prompts, with the numbers above. */
export function placementRule(size?: Size): string {
  const tall = `竖屏 9:16 的字幕和文字：底边 y 不超过 ${TALL_LOWEST}（再低会被平台底部文案挡住），不小于 ${TALL_HIGHEST}，右侧 ${Math.round((1 - RIGHT_BUTTONS) * 100)}% 在画面 ${RIGHT_TOP * 100}%–${RIGHT_BOTTOM * 100}% 高度之间是平台按钮，别放字`;
  return size && !isTall(size) ? `字幕位置默认 ${SAFE_CAPTION_Y["16:9"]} 左右` : tall;
}

// ---- what the AI puts on the timeline

/** Rough half width of a centred line, as a fraction of the canvas width. */
function halfWidth(text: string | undefined, px: number, size: Size): number {
  return ((text?.length ?? 0) * px) / size.width / 2;
}

const TEXT_PX = 96;

/** Keep a centred text clear of the right-hand buttons: how far (canvas fractions) it may go right at height `y`. */
function safeX(x: number, y: number, c: Pick<Clip, "text" | "style">, size: Size): number {
  if (!isTall(size) || y < RIGHT_TOP || y > RIGHT_BOTTOM || (c.style?.align ?? "center") !== "center") return x;
  const room = RIGHT_BUTTONS - 0.5 - halfWidth(c.text, c.style?.size ?? TEXT_PX, size);
  return Math.min(x, Math.max(0, room));
}

function trackOf(p: Project, op: { trackKind?: string; trackId?: string }): Track["kind"] | undefined {
  return op.trackId ? p.tracks.find((t) => t.id === op.trackId)?.kind : (op.trackKind as Track["kind"] | undefined);
}

const isWords = (kind: Track["kind"] | undefined) => kind === "caption" || kind === "text";

/** The same clip with its position inside the safe area, or itself when it already is. */
function placed(clip: Partial<Clip>, kind: Track["kind"], base: Settings["captionStyle"]["y"], size: Size): Partial<Clip> {
  const baseY = kind === "text" ? DEFAULT_TEXT_Y : base;
  const shift = clip.transform?.y ?? 0;
  const y = (clip.style?.y ?? baseY) + shift;
  const safe = safeTextY(size, y);
  const x = clip.transform?.x ?? 0;
  const nextX = safeX(x, safe, clip, size);
  if (safe === y && nextX === x) return clip;
  const style = safe !== y && (clip.style?.y !== undefined || !shift) ? { ...clip.style, y: safe - shift } : clip.style;
  const transform = clip.transform ? { ...clip.transform, x: nextX, y: safe !== y && clip.style?.y === undefined ? safe - (style?.y ?? baseY) : shift } : undefined;
  return { ...clip, ...(style ? { style: style as TextStylePatch } : {}), ...(transform ? { transform } : {}) };
}

/** The canvas this batch of edits leaves the project with. */
function sizeAfter(p: Project, ops: readonly OpInput[]): Size {
  let size: Size = p.settings;
  for (const op of ops) {
    if (op.type !== "updateSettings") continue;
    size = { width: op.patch?.width ?? size.width, height: op.patch?.height ?? size.height };
  }
  return size;
}

/**
 * Edits from the AI with their positions inside the safe area; `moved` says what changed, for the AI to tell the user.
 * Only for the AI's own choices: a position the user dragged, or asked for in so many words, stays where it is.
 */
export function keepPlacementSafe(p: Project, ops: readonly OpInput[]): { ops: OpInput[]; moved: string[] } {
  const size = sizeAfter(p, ops);
  if (!isTall(size)) return { ops: [...ops], moved: [] };
  const moved: string[] = [];
  let base = p.settings.captionStyle.y;
  const next = ops.map((op): OpInput => {
    // these are the AI's raw ops: a malformed one passes through for the store to refuse with a proper message
    if (op.type === "setCaptionStyle" && op.style?.y !== undefined) {
      const y = safeCaptionY(size, op.style.y);
      base = y;
      if (y === op.style.y) return op;
      moved.push(`字幕位置 ${op.style.y} → ${y}`);
      return { ...op, style: { ...op.style, y } };
    }
    if (op.type === "addClip") {
      const kind = trackOf(p, op);
      if (!isWords(kind) || !op.clip) return op;
      const clip = placed(op.clip as Partial<Clip>, kind!, base, size);
      if (clip === op.clip) return op;
      moved.push(`「${(op.clip as Partial<Clip>).text ?? "文字"}」的位置`);
      return { ...op, clip } as OpInput;
    }
    if (op.type === "updateClip") {
      const found = p.tracks.flatMap((t) => t.clips.map((clip) => ({ track: t, clip }))).find((x) => x.clip.id === op.clipId);
      const patch = op.patch as Partial<Clip> | undefined;
      if (!found || !isWords(found.track.kind) || (!patch?.style && !patch?.transform)) return op;
      const merged: Partial<Clip> = { ...found.clip, ...patch, ...(patch.transform ? { transform: { ...found.clip.transform, ...patch.transform } as Clip["transform"] } : {}) };
      const fixed = placed(merged, found.track.kind, base, size);
      if (fixed === merged) return op;
      moved.push(`「${found.clip.text ?? "文字"}」的位置`);
      return { ...op, patch: { ...patch, ...(fixed.style ? { style: fixed.style } : {}), ...(fixed.transform ? { transform: fixed.transform } : {}) } } as OpInput;
    }
    return op;
  });
  return { ops: next, moved };
}

/** 「抬高字幕」: the captions, and the lines with a position of their own below the safe height, as one edit. */
export function raiseCaptions(p: Project): OpInput[] {
  const limit = captionYFor(p.settings);
  const lines = p.tracks.filter((t) => t.kind === "caption").flatMap((t) => t.clips);
  const low = lines.flatMap((c): OpInput[] => {
    const own = c.style?.y;
    const shift = c.transform?.y ?? 0;
    if ((own ?? limit) + shift <= limit) return [];
    return [{ type: "updateClip", clipId: c.id, patch: {
      ...(own !== undefined && own > limit ? { style: { ...c.style, y: limit } } : {}),
      ...(shift > 0 ? { transform: { ...c.transform!, y: 0 } } : {}),
    } }];
  });
  return [{ type: "setCaptionStyle", style: { y: limit } }, ...low];
}
