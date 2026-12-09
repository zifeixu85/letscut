import { t } from "../../core/i18n/index.ts";
import type { CaptionHold } from "../../core/caption-timing.ts";
import type { Clip } from "../../core/model.ts";

/** Changes smaller than this are rounding, not a change anyone sees. */
const SEEN_US = 20_000;

const end = (c: Clip) => c.start + c.duration;

/**
 * What choosing how long captions stay did, for a toast: how many lines changed and by about how much; when none
 * did, why (a click that changes nothing must not look like it did nothing).
 */
export function holdSummary(before: readonly Clip[], after: readonly Clip[], mode: CaptionHold): string {
  const label = t(mode === "read" ? "editor.captions.holdRead" : "editor.captions.holdSpeech");
  const was = new Map(before.map((c) => [c.id, end(c)]));
  const moved = after.flatMap((c) => {
    const b = was.get(c.id);
    return b === undefined || Math.abs(end(c) - b) < SEEN_US ? [] : [end(c) - b];
  });
  if (moved.length) {
    const avg = moved.reduce((a, b) => a + b, 0) / moved.length;
    return t(avg >= 0 ? "editor.captions.holdMore" : "editor.captions.holdLess", { mode: label, n: moved.length, secs: (Math.abs(avg) / 1e6).toFixed(1) });
  }
  const sorted = [...after].sort((a, b) => a.start - b.start);
  const touching = sorted.length > 1 && sorted.slice(0, -1).every((c, i) => end(c) >= sorted[i + 1]!.start);
  if (mode === "read" && touching) return t("editor.captions.holdTouching", { mode: label });
  return t("editor.captions.holdUnchanged", { mode: label });
}
