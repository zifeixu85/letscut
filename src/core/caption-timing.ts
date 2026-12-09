import type { Clip } from "./model.ts";

/**
 * How long caption lines stay on screen.
 * - "read": long enough to read (and a moment after the words end); a short pause to the next line is bridged
 *   so the screen does not flash empty between lines; a long pause still clears after a while.
 * - "speech": only while the line is spoken.
 */
export type CaptionHold = "read" | "speech";

/** CJK characters a viewer comfortably reads per second (a Latin word counts as 2.5). */
const READ_CPS = 8;
const MIN_SHOW = 1_000_000;
/** stays this long after its words end */
const LINGER = 600_000;
/** a pause up to this long before the next line: stay until it appears */
const BRIDGE = 1_200_000;
/** never more than this after its words end */
const MAX_EXTRA = 2_000_000;
/** shortest line in "speech" mode */
const MIN_SPOKEN = 200_000;

/** How much there is to read in a line, in CJK characters (a Latin word counts as 2.5). */
export function readingUnits(text: string): number {
  const cjk = (text.match(/[぀-ヿ㐀-鿿가-힯豈-﫿]/gu) ?? []).length;
  const words = (text.match(/[A-Za-z0-9À-ɏЀ-ӿ؀-ۿ]+/gu) ?? []).length;
  return cjk + words * 2.5;
}

/** Time (µs) a viewer needs to read a caption line. */
export function readingTime(text: string): number {
  return Math.max(MIN_SHOW, Math.round((readingUnits(text) / READ_CPS) * 1e6));
}

/**
 * When the line's words end (µs, timeline). A line without word timing (typed, laid out by reading speed, from a 剪映
 * draft, in a video with no voice) ends where it was laid out: `laidOut`, kept from the first time it is re-timed.
 */
function spokenEnd(c: Clip): number {
  if (!c.words?.length) return c.start + (c.laidOut ?? c.duration);
  return c.start + Math.max(...c.words.map((w) => w.t + w.d));
}

/**
 * Caption clips (one track) with their durations set by `mode`; text, words, keywords and translations are kept.
 * Lines never overlap the next one or run past `limit` (the end of the picture and sound), and the result does
 * not change when applied again.
 */
export function timeCaptions(clips: Clip[], mode: CaptionHold, limit = Infinity): Clip[] {
  const sorted = [...clips].sort((a, b) => a.start - b.start);
  return sorted.map((c, i) => {
    const next = sorted[i + 1]?.start ?? Infinity;
    const spoken = spokenEnd(c);
    let end: number;
    // a line without word timing follows the same rules from where it was laid out (with no voice
    // 「多停一会儿」 did nothing, since only the reading time was added and lines laid out by reading speed had it)
    if (mode === "speech") end = Math.max(spoken, c.start + MIN_SPOKEN);
    else {
      end = Math.min(Math.max(spoken + LINGER, c.start + readingTime(c.text ?? "")), spoken + MAX_EXTRA);
      if (next - spoken <= BRIDGE) end = Math.max(end, next);
    }
    end = Math.min(end, next, Math.max(limit, spoken));
    return { ...c, duration: Math.max(1, end - c.start), ...(c.words?.length ? {} : { laidOut: c.laidOut ?? c.duration }) };
  });
}
