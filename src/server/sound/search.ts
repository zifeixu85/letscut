import { matchKenney } from "../../core/sound/kenney.ts";
import { pickResults, pixabaySearchUrl, rankSounds, SOURCE_NAMES, type OnlineSound, type OnlineSource } from "../../core/sound/online.ts";
import { parseFreesound, parseMixkit } from "../../core/sound/parse.ts";
import { getText } from "./net.ts";

/** A search across the sources, run when someone asks. Answers are remembered briefly so nobody asks a site twice. */

const REMEMBER_MS = 30 * 60_000;
const MAX_KNOWN = 2_000;
const FREESOUND_PAGES = 2;

const answers = new Map<string, { at: number; rows: OnlineSound[] }>();
/** what a key means, so a sound found by a search can be added afterwards */
const known = new Map<string, OnlineSound>();

export function forgetSearches(): void {
  answers.clear();
  known.clear();
}

export const knownSound = (key: string): OnlineSound | undefined => known.get(key);

function remember(rows: readonly OnlineSound[]): void {
  for (const r of rows) known.set(r.key, r);
  for (const k of known.keys()) {
    if (known.size <= MAX_KNOWN) break;
    known.delete(k);
  }
}

function freesoundUrl(q: string, maxSeconds: number, page: number): string {
  const filter = `license:("Attribution" OR "Creative Commons 0") duration:[0 TO ${maxSeconds}]`;
  return `https://freesound.org/search/?${new URLSearchParams({ q, f: filter, page: String(page) })}`;
}

async function searchFreesound(q: string, maxSeconds: number): Promise<OnlineSound[]> {
  const pages = await Promise.all(Array.from({ length: FREESOUND_PAGES }, (_, i) => getText(freesoundUrl(q, maxSeconds, i + 1))));
  return pages.flatMap((p) => parseFreesound(p.text));
}

/** Mixkit is browsed by tag: the first word of the query. */
async function searchMixkit(q: string): Promise<OnlineSound[]> {
  const tag = encodeURIComponent(q.trim().toLowerCase().split(/\s+/)[0] ?? "");
  const url = `https://mixkit.co/free-sound-effects/${tag}/`;
  try {
    return parseMixkit((await getText(url)).text, url);
  } catch (e) {
    if (e instanceof Error && e.message.includes("（404）")) return [];
    throw e;
  }
}

async function fromSource(source: OnlineSource, q: string, maxSeconds: number): Promise<OnlineSound[]> {
  const memo = `${source}|${q.toLowerCase()}|${maxSeconds}`;
  const hit = answers.get(memo);
  if (hit && Date.now() - hit.at < REMEMBER_MS) return hit.rows;
  const rows = source === "freesound" ? await searchFreesound(q, maxSeconds) : source === "mixkit" ? await searchMixkit(q) : matchKenney(q, 12);
  answers.set(memo, { at: Date.now(), rows });
  return rows;
}

export interface OnlineSearch {
  sounds: OnlineSound[];
  /** sources that failed this time; the others still answered */
  problems: Array<{ source: OnlineSource; message: string }>;
  /** sources only a person can search */
  person: Array<{ source: OnlineSource; url: string; message: string }>;
}

export async function searchOnline(q: string, sources: readonly OnlineSource[], o: { maxSeconds: number; limit: number }): Promise<OnlineSearch> {
  const automatic = sources.filter((s) => s !== "pixabay");
  const settled = await Promise.allSettled(automatic.map((s) => fromSource(s, q, o.maxSeconds)));
  const problems: OnlineSearch["problems"] = [];
  const rows = settled.flatMap((r, i) => {
    if (r.status === "fulfilled") return r.value;
    problems.push({ source: automatic[i]!, message: r.reason instanceof Error ? r.reason.message : `${SOURCE_NAMES[automatic[i]!]} 没有回应` });
    return [];
  });
  const once = [...new Map(rows.map((r) => [r.key, r])).values()];
  const fitting = once.filter((r) => r.seconds === undefined || r.seconds <= o.maxSeconds);
  const sounds = pickResults(rankSounds(fitting), o.limit);
  remember(sounds);
  const person = sources.includes("pixabay")
    ? [{ source: "pixabay" as const, url: pixabaySearchUrl(q), message: "Pixabay 的音效页要真人校验，程序进不去。请用户在浏览器打开，看喜欢数和下载数，下载后用「收进项目」放进来。" }]
    : [];
  return { sounds, problems, person };
}
