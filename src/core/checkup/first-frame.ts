import { rowProfile, textBands, toGray, type Band } from "../brand/rulecard.ts";
import { clipEnd, type Project, type Track } from "../model.ts";
import { findingOf, type Finding, type TextSample } from "./model.ts";

/**
 * 第一帧就是封面: in a feed the video plays muted at phone size, and its first frame is what people see before they
 * decide. It must not be black or fading in, and should say what the video is about. One cause, one finding: a fade
 * that makes the frame dark is reported as the fade, not again as darkness.
 */

const US = 1_000_000;
/** below this mean brightness (0–1) the first frame reads as black */
export const BLACK_LUMA = 0.06;
/** the first picture starting this late is a black first frame; from a second on the 「这段没有画面」 check says it */
const LATE_START_US = 40_000;
const HOLE_US = US;
/**
 * A line of text at least this tall, as a share of the frame WIDTH, can be read on a phone: the video is shown as wide
 * as the screen (about 390 pt), so this is about 11–12 pt for vertical and landscape alike. A small header or credit is
 * not. (By height, a landscape video's limit would be about 5 pt on the phone.)
 */
export const READABLE = 0.03;

/** Text tall enough to read on a phone, on a canvas `width` px wide. */
export const readable = (rect: readonly number[], width: number): boolean => rect[3]! - rect[1]! >= READABLE * width;

export interface FirstLook {
  /** mean brightness 0–1 of the very first frame */
  luma: number;
  /** the same half a second in */
  later: number;
  /**
   * readable text found in the first frame's own pixels (pixelText): words drawn into a video, such as a code
   * animation's title, which only the picture shows. Unset: not looked at.
   */
  text?: boolean;
}

/** Rows busy with left–right edges as letters make them (lower than the reference measure: one big line has few strokes a row). */
const TEXT_ROWS = 0.06;
const EDGE = 40;

/**
 * Lines of text in a frame (rgb24, `width` × `height`) tall enough to read on a phone (READABLE). Measured from the
 * pixels, so it sees words that are part of the picture; it is worked out from edges, not read.
 */
export function pixelText(rgb: Uint8Array, width: number, height: number): Band[] {
  if (!width || !height || rgb.length < width * height * 3) return [];
  return textBands(rowProfile(toGray(rgb), width, EDGE), { busy: TEXT_ROWS, minLine: (READABLE * width) / height, maxLine: 0.25 });
}

const isPicture = (t: Track) => (t.kind === "video" || t.kind === "overlay") && !t.hidden;

/** The first frame is much darker than half a second later: it is fading in. */
export const fadesIn = (look: FirstLook): boolean => look.luma < 0.25 && look.later - look.luma > 0.1 && look.luma < look.later * 0.6;

/**
 * `look`: the first frame measured (brightness, and text found in its pixels); `opening`: text measured on the first
 * frame of the captions and graphics there (null: not measured). Text seen either way counts: the pixels see words a
 * video carries, the measure sees thin letters the pixels may miss. With the finished file the pixels are its own
 * first frame, captions included.
 */
export function firstFrameFindings(p: Project, look?: FirstLook | null, opening: readonly TextSample[] | null = null): Finding[] {
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const pictures = p.tracks.filter(isPicture).flatMap((t) => t.clips.map((c) => ({ t, c, a: c.assetId ? assets.get(c.assetId) : undefined })))
    .filter((x) => x.a && x.a.kind !== "audio");
  if (!pictures.length) return [];
  const firstStart = Math.min(...pictures.map((x) => x.c.start));
  const atZero = pictures.filter((x) => x.c.start <= LATE_START_US && clipEnd(x.c) > 0);
  const fading = atZero.find((x) => x.t.kind === "video" && x.c.fadeIn > 0);
  const graphics = atZero.some((x) => x.a?.role === "graphic");
  const words = p.tracks.filter((t) => (t.kind === "caption" || t.kind === "text") && !t.hidden).flatMap((t) => t.clips)
    .some((c) => c.start <= LATE_START_US && clipEnd(c) > 0 && (c.text ?? "").trim().length > 0);
  // measured on the first frame itself (text still coming in does not count); not measured: the timeline's word for it,
  // and footage alone may have words burned in, so that is only worked out
  const measured = opening?.some((s) => s.text.trim().length > 0 && readable(s.rect, p.settings.width)) ?? false;
  const seen = look?.text === true;
  const bare = seen || measured ? false : opening || look?.text === false ? true : !words && !graphics;
  const textBasis = opening ? "observed" as const : "inferred" as const;
  // one cause, one finding: a dark or fading opening without text is the same unfinished first frame
  const noText = bare ? "，也没有字" : "";
  const titleHow = bare ? "，并在第一帧放上标题" : "";
  let dark: Finding[] = [];
  if (firstStart >= LATE_START_US && firstStart < HOLE_US) {
    dark = findingOf("must", "first-frame", "第一帧是黑的", [{ t: 0, note: `0:00 开头 ${(firstStart / US).toFixed(2)} 秒没有画面，第一帧是黑的${noText}` }],
      { how: `把第一段画面挪到 0 秒开始${titleHow}`, basis: "observed" });
  } else if (fading) {
    dark = findingOf("must", "first-frame", "片头在淡入", [{ t: 0, note: `0:00 第一段画面淡入 ${(fading.c.fadeIn / US).toFixed(1)} 秒，第一帧${look && look.luma < BLACK_LUMA ? "是黑的" : "发暗"}${noText}` }],
      { how: `去掉第一段的淡入，让第一帧就是完整画面${titleHow}`, basis: "observed" });
  } else if (look && fadesIn(look)) {
    dark = findingOf("must", "first-frame", "片头在淡入", [{ t: 0, note: `0:00 第一帧亮度 ${Math.round(look.luma * 100)}%，半秒后 ${Math.round(look.later * 100)}%，画面本身在淡入${noText}` }],
      { how: `${graphics ? "让开场动画第一帧就显示完整画面" : "从淡入结束的地方开始用这段画面"}${titleHow}`, basis: "observed" });
  } else if (look && look.luma < BLACK_LUMA && firstStart < LATE_START_US) {
    dark = findingOf("must", "first-frame", "第一帧是黑的", [{ t: 0, note: `0:00 第一帧亮度只有 ${Math.round(look.luma * 100)}%，在信息流里是一张黑图${noText}` }],
      { how: graphics ? "让开场动画第一帧就显示标题和画面，再做其他动效" : "开头换一个亮的画面，或在第一帧放上标题", basis: "observed" });
  }
  if (dark.length) return dark;
  if (!bare) return [];
  const late = (graphics || words) && opening;
  const small = !seen && (opening?.some((s) => s.text.trim().length > 0) ?? false);
  return findingOf("suggest", "first-text", "第一帧没有字", [{ t: 0, note: `0:00 第一帧上${small ? "只有很小的字" : "没有字"}${late && !small ? "（开场的字是后面才出来的）" : ""}，静音刷到时看不出在讲什么` }],
    { how: late ? "让开场的标题或字幕第一帧就完整显示，再做其他动效" : "第一帧放一行标题：片名或一句钩子", basis: textBasis });
}
