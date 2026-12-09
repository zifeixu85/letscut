import { COMPOSITION_TEMPLATE } from "../composition/bundle.ts";
import { readingUnits } from "../caption-timing.ts";
import type { Project } from "../model.ts";
import { readable } from "./first-frame.ts";
import { clockOf, findingOf, quote, type Finding, type Hit, type TextSample } from "./model.ts";
import type { Spoken } from "./sync.ts";

/**
 * 读得完: text has to stay long enough to be read (每秒约 4–5 个字，可按测量调整).
 *
 * Measured on all 2 792 caption lines of the projects on this Mac (2026-11-10): speech runs at a median 6.5 characters
 * a second (90% under 8.2), and 76% of captions are shown faster than 5 a second. People read those anyway, because
 * they hear the same words. So there are two speeds:
 * - words being spoken while they show (captions, a title the voice reads out): VOICED_CPS, the usual standard for
 *   Chinese subtitles and above 95% of measured speech;
 * - words nobody reads out (titles and graphics' text, or a title while the voice says something else): SILENT_CPS,
 *   4–5 a second.
 * A Latin word counts as 2.5 characters (core/caption-timing.ts). Graphics' text is measured by rows, and only rows
 * big enough to read at phone size count (READABLE, as for the first frame): small labels and headers are not meant to
 * be read through. A graphic that is not a composition is only looked at a few times, so its whole length counts as
 * time to read all its rows (it can only be too short, never wrongly long).
 */

export const VOICED_CPS = 9;
export const SILENT_CPS = 4.5;
/** single words and pops flash by on purpose */
const MIN_UNITS = 4;
/** shorter than needed by less than this (seconds) is not worth saying: nobody notices a tenth of a second */
const SLACK_S = 0.15;
/** half the text heard while it shows = it is read out */
const HEARD_SHARE = 0.5;

const US = 1_000_000;

const units = (s: string) => [...s.matchAll(/[぀-ヿ㐀-鿿가-힯豈-﫿]|[A-Za-z0-9À-ɏЀ-ӿ؀-ۿ]+/gu)].map((m) => m[0].toLowerCase());

/** Is most of `text` spoken between `from` and `to` (seconds)? Unknown speech (no transcript): captions are, titles are not. */
export function readOut(text: string, from: number, to: number, spoken: readonly Spoken[] | undefined, caption: boolean): boolean {
  if (!spoken) return caption;
  const heard = new Set(spoken.filter((w) => w.t + (w.d ?? 0.3) > from - 0.3 && w.t < to + 0.3).flatMap((w) => units(w.text)));
  const mine = units(text);
  return mine.length > 0 && mine.filter((u) => heard.has(u)).length / mine.length >= HEARD_SHARE;
}

const need = (u: number, voiced: boolean) => u / (voiced ? VOICED_CPS : SILENT_CPS);

interface Shown { t: number; seconds: number; text: string; caption: boolean }

/** Rows of graphics' text with the time they can be read: a composition by its looks, any other graphic by its whole length. */
function graphicRows(p: Project, samples: readonly TextSample[]): Shown[] {
  const clips = new Map(p.tracks.flatMap((t) => t.clips).map((c) => [c.id, c]));
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const byClip = new Map<string, TextSample[]>();
  const big = (x: TextSample) => readable(x.rect, p.settings.width);
  for (const s of samples.filter((x) => x.from === "graphic" && big(x))) {
    const id = s.key.split(":")[0]!;
    byClip.set(id, [...(byClip.get(id) ?? []), s]);
  }
  return [...byClip.entries()].flatMap(([id, ss]) => {
    const c = clips.get(id);
    if (!c) return [];
    const rows = new Map<string, TextSample[]>();
    for (const s of ss) rows.set(s.key, [...(rows.get(s.key) ?? []), s]);
    const longest = (r: TextSample[]) => r.reduce((a, b) => (readingUnits(b.text) > readingUnits(a.text) ? b : a));
    if (assets.get(c.assetId ?? "")?.visual?.template !== COMPOSITION_TEMPLATE) {
      // all rows are read in the clip's length
      const texts = [...rows.values()].map(longest).sort((a, b) => a.rect[1] - b.rect[1]).map((s) => s.text);
      return [{ t: c.start / US, seconds: c.duration / US, text: texts.join(" "), caption: false }];
    }
    const times = [...new Set(ss.map((s) => s.t))].sort((a, b) => a - b);
    const step = times.length > 1 ? Math.min(...times.slice(1).map((t, i) => t - times[i]!)) : c.duration / US;
    return [...rows.values()].map((r) => {
      const ts = r.map((s) => s.t);
      return { t: Math.min(...ts), seconds: Math.max(...ts) - Math.min(...ts) + step, text: longest(r).text, caption: false };
    });
  });
}

export function readingFindings(p: Project, spoken?: readonly Spoken[], samples: readonly TextSample[] = []): Finding[] {
  const lines: Shown[] = p.tracks.filter((t) => (t.kind === "caption" || t.kind === "text") && !t.hidden).flatMap((t) => t.clips
    .filter((c) => c.text?.trim()).map((c) => ({ t: c.start / US, seconds: c.duration / US, text: c.text!, caption: t.kind === "caption" })));
  const caption: Hit[] = [];
  const onScreen: Hit[] = [];
  for (const x of [...lines, ...graphicRows(p, samples)]) {
    const u = readingUnits(x.text);
    if (u < MIN_UNITS) continue;
    const voiced = readOut(x.text, x.t, x.t + x.seconds, spoken, x.caption);
    const needed = need(u, voiced);
    if (x.seconds >= needed - SLACK_S) continue;
    const note = `${clockOf(x.t)} ${quote(x.text)}只停 ${x.seconds.toFixed(1)} 秒，${voiced ? "边听边看" : "没人念"}要 ${(Math.ceil(needed * 10) / 10).toFixed(1)} 秒`;
    (x.caption ? caption : onScreen).push({ t: x.t, note });
  }
  return [
    ...findingOf("suggest", "reading", "字幕停留太短", caption, { how: "延长这句的显示时间，或拆成两句", basis: "observed" }),
    ...findingOf("suggest", "reading-text", "画面上的字停留太短", onScreen, { how: "让这些字多停一会儿、删掉一部分，或让旁白把它念出来", basis: "observed" }),
  ];
}
