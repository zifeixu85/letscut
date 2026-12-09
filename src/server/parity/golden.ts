import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { GOLDEN } from "../../core/edition/index.ts";
import type { GoldenSampleDef, GoldenSet } from "../../core/edition/types.ts";
import type { Project } from "../../core/model.ts";
import { US, clipEnd } from "../../core/model.ts";
import { COMPOSITION_TEMPLATE, bundleComposition } from "../../core/composition/bundle.ts";
import { engineComposition, engineData } from "../composition/engine16x9.ts";
import { PROJECTS_DIR } from "../config.ts";
import type { Range } from "./media.ts";

/**
 * The two sides of a parity run. A golden sample is a finished video made outside the editor with the script it was
 * read from; a candidate is a project made in the editor and its export. Both are only read. Which samples there are
 * is data (GoldenSampleDef): the private build lists his own series, the open build none (src/core/edition/).
 */

export interface ProbePage { name: string; html: string; width: number; height: number; times: number[] }

export interface Side {
  name: string;
  video: string;
  /** the part of the video that counts (seconds of the video) */
  range?: Range;
  /** the captions as shown, in order */
  captions: string;
  /** music and effects without the voice, for the leak check */
  bed?: string;
  pages: ProbePage[];
}

export interface Golden extends Side {
  id: string;
  script: string;
  note: string;
  /** with a range: only sentences that end inside it count, and captions are compared up to here (seconds) */
  captionsUntil?: number;
}

/** "~/x" is in the home folder; a relative path is inside `base` */
const place = (p: string, base: string) => (p.startsWith("~/") ? join(homedir(), p.slice(2)) : isAbsolute(p) ? p : join(base, p));

/** The golden samples of this build, in the golden folder (AICUT_GOLDEN_DIR overrides the build's). */
export const GOLDEN_SET: GoldenSet = { ...GOLDEN, root: process.env.AICUT_GOLDEN_DIR ?? GOLDEN.root };

const readJson = async <T>(f: string): Promise<T> => JSON.parse(await readFile(f, "utf8")) as T;

/** Shots of an engine composition: a probe time 70 % into each (entrance done, exit not started). */
function engineTimes(beats: Array<{ start: number; end: number }>, range: Range): number[] {
  return beats.filter((b) => b.start < range.to && b.end > range.from).map((b) => Math.min(range.to - 0.05, b.start + 0.7 * (b.end - b.start)));
}

export const GOLDEN_IDS: string[] = GOLDEN_SET.samples.map((g) => g.id);

export async function loadGolden(id: string, set: GoldenSet = GOLDEN_SET): Promise<Golden> {
  const def = set.samples.find((g) => g.id === id);
  if (!def) throw new Error(`没有这个金样本：${id}（有：${set.samples.map((g) => g.id).join("、") || "无"}）`);
  const root = place(set.root, process.cwd());
  return def.kind === "engine16x9" ? engineGolden(def, root) : shotsGolden(def, root);
}

/** A video of the 16:9 engine: the script and captions of `range`, one probe page of the whole composition. */
async function engineGolden(def: GoldenSampleDef, root: string): Promise<Golden> {
  const dir = place(def.dir, root);
  const range = def.range ?? { from: 0, to: 180 };
  const tl = await readJson<{ segments: Array<{ start: number; duration: number; text: string }> }>(join(dir, "timeline.json"));
  const whole = tl.segments.filter((s) => s.start + s.duration <= range.to);
  const until = whole.length ? whole[whole.length - 1]!.start + whole[whole.length - 1]!.duration + 0.3 : range.to;
  const data = await engineData(join(dir, "player", "data.js")) as unknown as { beats: Array<{ start: number; end: number }>; captions: Array<{ start: number; text: string }> };
  const musicNote = def.musicNote ? place(def.musicNote, root) : undefined;
  const bed = musicNote && existsSync(musicNote) ? (await readFile(musicNote, "utf8")).trim() : undefined;
  const { source } = await engineComposition(dir);
  return {
    id: def.id, name: def.name, note: def.note, video: place(def.video, root), range,
    script: whole.map((s) => s.text).join(""),
    captions: data.captions.filter((c) => c.start < until).map((c) => c.text).join(""),
    captionsUntil: until,
    bed: bed && existsSync(bed) ? bed : undefined,
    pages: [{ name: "横版引擎", html: bundleComposition(source, { width: 1920, height: 1080 }, range.to), width: 1920, height: 1080, times: engineTimes(data.beats, range) }],
  };
}

/** A short built shot by shot in the editor: its narration, its captions, and each shot's page from the project. */
async function shotsGolden(def: GoldenSampleDef, root: string): Promise<Golden> {
  const dir = place(def.dir, root);
  const state = await readJson<{ pid: string; music?: string; shots: Record<string, string> }>(join(dir, "state.json"));
  const tl = await readJson<{ segments: Array<{ text: string }> }>(join(dir, "timeline.json"));
  const caps = await readJson<Array<{ text: string }>>(join(dir, ".captions.json"));
  const projFile = join(def.projects ? place(def.projects, root) : PROJECTS_DIR, state.pid, "project.json");
  const proj = existsSync(projFile) ? await readJson<Project>(projFile) : null;
  const assets = new Map((proj?.assets ?? []).map((a) => [a.id, a]));
  const pages = Object.entries(state.shots).flatMap(([shot, id]) => {
    const a = assets.get(id);
    return a?.html ? [{ name: shot, html: a.html, width: a.width ?? 1080, height: a.height ?? 1920, times: [0.7 * (a.duration / US)] }] : [];
  });
  const music = state.music ? assets.get(state.music) : undefined;
  return {
    id: def.id, name: def.name, note: def.note, video: place(def.video, root),
    script: tl.segments.map((s) => s.text).join(""),
    captions: caps.map((c) => c.text).join(""),
    bed: music && existsSync(music.path) ? music.path : undefined,
    pages,
  };
}

/** A project made in the editor, as the other side of a parity run (its latest export is `video`). */
export function projectSide(p: Project, video: string, range?: Range, captionsUntil?: number): Side {
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const inRange = (start: number) => !range || (start / US >= range.from && start / US < range.to);
  const until = captionsUntil ?? range?.to ?? Infinity;
  const captions = p.tracks.filter((t) => t.kind === "caption").flatMap((t) => t.clips).filter((c) => c.text && inRange(c.start) && c.start / US < until).sort((a, b) => a.start - b.start).map((c) => c.text!).join("");
  const pages: ProbePage[] = [];
  for (const t of p.tracks) {
    if ((t.kind !== "video" && t.kind !== "overlay") || t.hidden) continue;
    for (const c of t.clips) {
      const a = c.assetId ? assets.get(c.assetId) : undefined;
      if (!a?.html || !inRange(c.start)) continue;
      const from = c.in / US, to = from + (c.duration * c.speed) / US;
      if (a.visual?.template === COMPOSITION_TEMPLATE) {
        const beats = ((a.visual.params as { data?: { beats?: Array<{ start: number; end: number }> } }).data?.beats) ?? [];
        const times = beats.length ? engineTimes(beats, { from, to }) : Array.from({ length: Math.ceil((to - from) / 2) }, (_, k) => from + 2 * k + 1).filter((x) => x < to);
        pages.push({ name: c.label ?? a.name, html: a.html, width: a.width ?? p.settings.width, height: a.height ?? p.settings.height, times });
      } else if (pages.length < 60) {
        pages.push({ name: c.label ?? a.name, html: a.html, width: a.width ?? p.settings.width, height: a.height ?? p.settings.height, times: [from + 0.7 * (to - from)] });
      }
    }
  }
  return { name: p.name, video, range, captions, pages };
}

export const projectEnd = (p: Project) => Math.max(0, ...p.tracks.flatMap((t) => t.clips.map(clipEnd))) / US;
