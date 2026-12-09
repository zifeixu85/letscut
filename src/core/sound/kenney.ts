import { KENNEY_PACKS } from "./kenney-index.ts";
import type { OnlineSound } from "./online.ts";

/** Searching Kenney's packs by the words in their file names (the site has no sound search). */

/** The words a file name is made of: impactMetal_heavy_002 → impact, metal, heavy. */
const nameWords = (entry: string): string[] => {
  const stem = entry.split("/").pop()!.replace(/\.\w+$/, "");
  return stem.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_\-\d]+/g, " ").toLowerCase().split(" ").filter(Boolean);
};

/** Words people search for that Kenney's files call something else. */
const ALIASES: Record<string, string> = { page: "book", turn: "flip", paper: "book", shutter: "click", button: "click", hit: "impact", punch: "punch", steps: "footstep", footsteps: "footstep", coin: "coins", beep: "tone", notification: "confirmation", success: "confirmation" };

const family = (entry: string) => entry.replace(/[_-]?\d+(\.\w+)$/, "$1");

/** One row per sound family (click1…click5 are takes of one sound); the rest are variants of the same key. */
export function matchKenney(query: string, limit: number): OnlineSound[] {
  const raw = query.toLowerCase().split(/[\s,，、]+/).filter(Boolean);
  const wanted = raw.map((w) => ALIASES[w] ?? w);
  if (!wanted.length) return [];
  const hits: Array<{ matched: number; row: OnlineSound }> = [];
  const seen = new Set<string>();
  for (const [pack, { files }] of Object.entries(KENNEY_PACKS)) {
    for (const entry of files) {
      const id = `${pack}/${family(entry)}`;
      if (seen.has(id)) continue;
      const words = nameWords(entry);
      const matched = wanted.filter((w) => words.some((x) => x === w || x.startsWith(w))).length;
      if (matched === 0 || matched < Math.ceil(wanted.length / 2)) continue;
      seen.add(id);
      const title = entry.split("/").pop()!.replace(/[_-]?\d*\.\w+$/, "");
      hits.push({ matched, row: { key: `kenney:${pack}/${entry}`, source: "kenney", title, author: "Kenney", license: "cc0", page: `https://kenney.nl/assets/${pack}`, pack, entry, score: 0 } });
    }
  }
  const best = Math.max(0, ...hits.map((h) => h.matched));
  return hits.filter((h) => h.matched === best).slice(0, limit).map((h) => h.row);
}
