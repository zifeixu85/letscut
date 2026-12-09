import type { Asset, Clip, Project } from "../../core/model.ts";
import { US } from "../../core/model.ts";
import { coverOps, type BurnedInput } from "../../core/progressbar/cover.ts";
import { barLayout } from "../../core/progressbar/timeline.ts";
import type { Services } from "../services.ts";
import { runStructured } from "../structured.ts";
import type { Author } from "../store.ts";
import { aiTitleReader, detectBurnedBar, type FoundBar, type TitleReader } from "./detect.ts";

/**
 * 盖住原进度条: find the bar burned into the main footage and put ours over it, with the titles read by the local AI.
 * One edit, so one undo takes it away. Used by the editor (进度条 › ⋯), the AI tool and the localize workbench.
 */

export interface CoverOptions {
  author: Author;
  turnId?: string;
  signal?: AbortSignal;
  /** reads the titles; the local AI by default */
  readTitles?: TitleReader;
}

export interface CoverResult {
  found: boolean;
  version?: number;
  /** seconds on the timeline, and the titles as read */
  segments?: Array<{ start: number; title: string }>;
  box?: FoundBar["bar"]["box"];
  note?: string;
}

export interface SourceBar {
  /** the box to cover, as fractions of the picture (a few px larger than the bar) */
  place: { x: number; y: number; w: number; h: number };
  /** µs of the file; titles as written on the bar */
  segments: Array<{ start: number; end: number; title: string }>;
  palette: { fill: string; track: string; text: string };
  /** everything coverOps needs: pass it with the translated titles */
  burned: BurnedInput;
  note?: string;
}

/**
 * The bar burned into a video file, for the localize workbench: null when there is none. Titles are read by the local AI
 * (no 积分), or by `readTitles`. Put it on a project with `coverOps(project, assetId, bar.burned, translatedTitles)`.
 */
export async function readSourceBar(videoPath: string, signal?: AbortSignal, opts: { readTitles?: TitleReader; usage?: { projectDir: string; label: string } } = {}): Promise<SourceBar | null> {
  const readTitles = opts.readTitles ?? aiTitleReader((prompt, schema, o) => runStructured(prompt, schema, { ...o, ...(opts.usage ? { usage: opts.usage } : {}) }));
  const found = await detectBurnedBar(videoPath, { readTitles, signal });
  if (!found) return null;
  const { box } = found.bar;
  const us = (s: number) => Math.round(s * US);
  return {
    place: { x: box.x / found.width, y: box.y / found.height, w: box.w / found.width, h: box.h / found.height },
    segments: found.segments.map((s, i) => ({ start: us(s.start), end: us(found.segments[i + 1]?.start ?? found.end), title: s.title })),
    palette: found.colors,
    burned: { ...found, box },
    ...(found.note ? { note: found.note } : {}),
  };
}

/** The footage that fills most of the main picture track: where a burned-in bar would be. */
export function mainFootage(p: Project): { asset: Asset; clip: Clip } | null {
  const main = p.tracks.find((t) => t.kind === "video");
  if (!main) return null;
  const time = new Map<string, number>();
  for (const c of main.clips) if (c.assetId) time.set(c.assetId, (time.get(c.assetId) ?? 0) + c.duration);
  const best = [...time.entries()].sort((a, b) => b[1] - a[1])[0];
  const asset = best && p.assets.find((a) => a.id === best[0] && a.kind === "video");
  const clip = asset && main.clips.find((c) => c.assetId === asset.id);
  return asset && clip ? { asset, clip } : null;
}

export async function coverBurnedBar(services: Services, projectId: string, opts: CoverOptions): Promise<CoverResult> {
  const p = await services.store.get(projectId);
  const main = mainFootage(p);
  if (!main) return { found: false, note: "主画面上没有视频" };
  const readTitles = opts.readTitles ?? aiTitleReader((prompt, schema, o) => runStructured(prompt, schema, { ...o, usage: { projectDir: services.store.projectDir(projectId), label: "读进度条段名" } }));
  const found = await detectBurnedBar(main.asset.path, { readTitles, signal: opts.signal });
  if (!found) return { found: false, note: "画面里没有找到进度条" };
  // the project may have changed while the footage was read: the edit is built on what it is now
  const now = await services.store.get(projectId);
  const r = await services.store.edit(projectId, coverOps(now, main.asset.id, { ...found, box: found.bar.box }), { author: opts.author, label: "盖住原进度条", turnId: opts.turnId });
  const bar = barLayout(r.project);
  return {
    found: true, version: r.project.version, box: found.bar.box,
    segments: bar?.segments.map((s) => ({ start: Math.round(s.start / 1000) / 1000, title: s.title })),
    ...(found.note ? { note: found.note } : {}),
  };
}
