import type { CutTier } from "../cut-points.ts";
import { clockOf, findingOf, type Finding } from "./model.ts";

/**
 * 剪在连读处 (docs/requests/checkup-speech-seams.md): a hard seam in speech (core/seams.ts hardSeams) with running
 * speech on a side (core/cut-points.ts tierAt: no silence, no dip between syllables near it). The seam fade has taken
 * the click away, but a word may be swallowed or the tone break; code cannot tell if it sounds right, so a person
 * listens. Automatic cuts never land there (they are held for a person); these come from cuts someone chose, or from
 * trimming by hand.
 *
 * One cause, one finding: every such seam is a place in it (times to jump to, how many), however many there are.
 */

export interface SeamTiers {
  /** timeline µs */
  at: number;
  left: CutTier;
  right: CutTier;
}

const side = (s: SeamTiers): string => {
  if (s.left === "speech" && s.right === "speech") return "两边都在说话中间";
  return s.left === "speech" ? "前一段停在说话中间" : "后一段从说话中间开始";
};

export function speechSeamFindings(seams: readonly SeamTiers[]): Finding[] {
  const hits = seams.filter((s) => s.left === "speech" || s.right === "speech")
    .map((s) => ({ t: s.at / 1_000_000, note: `${clockOf(s.at / 1_000_000)} ${side(s)}` }));
  return findingOf("suggest", "seam", "剪在连读处，听一下接得顺不顺", hits, {
    how: "播放接缝前后两秒听一下。不顺就在文稿里把删的范围往前或往后挪一个字，或者恢复这一处",
    basis: "observed",
  });
}
