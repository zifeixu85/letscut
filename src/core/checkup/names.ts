import { misspellings, type FactName } from "../brand/facts.ts";
import type { Project } from "../model.ts";
import { clockOf, findingOf, quote, type Finding, type Hit, type TextSample } from "./model.ts";

/**
 * 名字写错: people's names, titles, products and numbers are facts (品牌事实); written another way on screen they are
 * a mistake the viewer reads, so they must be fixed. Captions and titles are read from the timeline, text inside
 * graphics from what the 文字位置 check measured.
 */

const US = 1_000_000;

export interface ShownText { t: number; text: string }

/** Every piece of text the project puts on screen, with when it first shows. */
export function shownTexts(p: Project, samples: readonly TextSample[] = []): ShownText[] {
  const clips = p.tracks.filter((t) => (t.kind === "caption" || t.kind === "text") && !t.hidden).flatMap((t) => t.clips)
    .filter((c) => c.text?.trim()).map((c) => ({ t: c.start / US, text: c.text! }));
  const drawn = samples.filter((s) => s.from === "graphic").map((s) => ({ t: s.t, text: s.text }));
  return [...clips, ...drawn];
}

export function nameFindings(texts: readonly ShownText[], names: readonly FactName[]): Finding[] {
  if (!names.length) return [];
  const seen = new Set<string>();
  const hits: Hit[] = [];
  for (const x of [...texts].sort((a, b) => a.t - b.t)) {
    for (const m of misspellings(x.text, names)) {
      const key = `${m.found}→${m.right}|${x.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push({ t: x.t, note: `${clockOf(x.t)} ${quote(x.text)}里的「${m.found}」应写成「${m.right}」` });
    }
  }
  return findingOf("must", "name", "名字写错", hits, { how: "照品牌事实里的写法改", basis: "observed" });
}
