import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ACTIVE_TAKE, type GenItem, type GenPlan, type TakeStatus } from "../../core/generate/plan.ts";
import { boardPrefixes, cutPoints, shotRef, type BoardPart } from "../../core/generate/storyboard.ts";
import type { Asset, Project } from "../../core/model.ts";
import type { ShotResult, ShotSpec } from "../../core/storyboard/contract.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";
import type { Services } from "../services.ts";
import { needsPick, pickBest, pickCurrent } from "./board-check.ts";
import { centerFor } from "./center.ts";
import { framesDir } from "./client.ts";
import { writeAtomic } from "../base/json-file.ts";

/**
 * What has been made for a storyboard, found again by ref: each shot's
 * frame and video and each anchor's sheet, with every version. A video made for several shots at once is listed under
 * each of them, with the seconds that are that shot's (cut where the video really cuts); a request that asked the AI to
 * pick among its versions uses the one it picked.
 */

/** One version of a piece. */
export interface BoardVersion {
  takeId: string;
  /** 1, 2, … in the order they were asked for, across rerolls (a shot remade alone after a multi-shot video runs on) */
  n: number;
  status: TakeStatus;
  assetId?: string;
  planId: string;
  itemId: string;
  /** the shot's part of a video made with others (seconds into the file) */
  in?: number;
  out?: number;
  /** the AI picked this version among several of one request: why */
  why?: string;
}

/** What has been made for a shot or anchor: its versions and the one to use. */
export interface BoardPiece {
  ref: string;
  part: BoardPart;
  /** waiting (a card waits for the user) · making (being made, or the AI is picking) · done · failed (nothing made) · declined */
  status: "waiting" | "making" | "done" | "failed" | "declined";
  versions: BoardVersion[];
  /** the version to use: the newest request's (its AI pick when it asked for one), unless the user picks another */
  assetId?: string;
  in?: number;
  out?: number;
  why?: string;
}

interface Entry { plan: GenPlan; item: GenItem; slice?: number }

/** Where a video cuts (seconds): measured once with ffmpeg's scene change score, kept next to the frames. */
const cutsKnown = new Map<string, Promise<number[]>>();
async function cutsIn(projectId: string, asset: Asset): Promise<number[]> {
  const key = `${projectId}/${asset.id}`;
  const known = cutsKnown.get(key);
  if (known) return known;
  const job = (async () => {
    const file = join(framesDir(projectId), `cuts-${asset.id}.json`);
    if (existsSync(file)) return JSON.parse(await readFile(file, "utf8")) as number[];
    const r = await run(FFMPEG, ["-hide_banner", "-i", asset.path, "-an", "-vf", "select='gt(scene,0.3)',showinfo", "-f", "null", "-"], { check: false });
    if (r.code !== 0) throw new Error(`找切点失败：${r.stderr.slice(-200)}`);
    const cuts = [...r.stderr.matchAll(/pts_time:([\d.]+)/g)].map((m) => Math.round(Number(m[1]) * 100) / 100);
    // a cache of measured cuts: not kept, they are measured again next time
    await writeAtomic(file, JSON.stringify(cuts)).catch(() => {});
    return cuts;
  })();
  cutsKnown.set(key, job);
  // a failed scan is not remembered (the next look tries again); meanwhile the planned slices are used
  return job.catch((e: unknown) => { cutsKnown.delete(key); console.error("storyboard cut scan failed", e); return []; });
}

/** A shot's seconds of a video made for several shots: the planned slices, moved to the cuts the video really has. */
async function sliceOf(project: Project, item: GenItem, k: number, assetId: string): Promise<{ in?: number; out?: number }> {
  const slices = item.board?.slices;
  const asset = project.assets.find((a) => a.id === assetId);
  if (!slices?.[k] || !asset) return {};
  const made = asset.duration / 1e6;
  const asked = Number(item.params.duration ?? made);
  const points = cutPoints(slices.slice(0, -1).map((s) => s.to), asked, made, await cutsIn(project.id, asset));
  const bounds = [0, ...points, Math.round(made * 100) / 100];
  return { in: bounds[k]!, out: bounds[k + 1]! };
}

/** The version a request stands for: the AI's pick, or its newest finished version; none while the AI has yet to pick. */
function standsFor(item: GenItem): string | undefined {
  const done = item.results.filter((t) => t.status === "done" && t.assetId);
  if (!done.length) return undefined;
  // asked to pick: nothing until the AI has picked among every version made (a version shown before would flip later)
  if (item.board?.choose === "ai" && !pickCurrent(item)) return undefined;
  const picked = item.board?.picked && done.find((t) => t.id === item.board!.picked!.takeId);
  return (picked || done.at(-1)!).id;
}

/** Everything made for one storyboard, by ref and part (cards oldest first; versions in the order they were asked for). */
export async function boardPieces(services: Services, projectId: string, storyboardId: string): Promise<BoardPiece[]> {
  const plans = await centerFor(services).list(projectId);
  const prefixes = boardPrefixes(storyboardId);
  const mine = (ref: string) => prefixes.some((x) => ref.startsWith(x));
  const byKey = new Map<string, { ref: string; part: BoardPart; entries: Entry[] }>();
  const add = (ref: string, part: BoardPart, e: Entry) => {
    const key = `${ref}|${part}`;
    const found = byKey.get(key) ?? { ref, part, entries: [] };
    found.entries.push(e);
    byKey.set(key, found);
  };
  for (const plan of [...plans].reverse()) {
    for (const item of plan.items) {
      const b = item.board;
      if (!b || !mine(b.ref)) continue;
      if (b.slices && b.slices.length > 1) b.slices.forEach((s, k) => add(s.ref, b.part, { plan, item, slice: k }));
      else add(b.ref, b.part, { plan, item });
      // a request whose versions are all finished gets its pick now (the pieces change again when it is made)
      if (needsPick(item)) void pickBest(services, projectId, plan.id, item.id).catch((e: unknown) => console.error("挑一版没能记下，下次再挑", e));
    }
  }
  const project = [...byKey.values()].some((x) => x.entries.some((e) => e.slice !== undefined)) ? await services.store.get(projectId) : undefined;
  return Promise.all([...byKey.values()].map(({ ref, part, entries }) => pieceOf(project, ref, part, entries)));
}

async function pieceOf(project: Project | undefined, ref: string, part: BoardPart, entries: Entry[]): Promise<BoardPiece> {
  const all = entries.flatMap((e) => e.item.results.map((t) => ({ e, t })))
    .sort((a, b) => (a.t.at < b.t.at ? -1 : a.t.at > b.t.at ? 1 : a.t.n - b.t.n));
  const versions: BoardVersion[] = [];
  for (const [k, { e, t }] of all.entries()) {
    const cut = e.slice !== undefined && t.assetId && project ? await sliceOf(project, e.item, e.slice, t.assetId) : {};
    const why = e.item.board?.picked?.takeId === t.id ? e.item.board.picked.why : undefined;
    versions.push({ takeId: t.id, n: k + 1, status: t.status, planId: e.plan.id, itemId: e.item.id, ...(t.assetId ? { assetId: t.assetId } : {}), ...cut, ...(why ? { why } : {}) });
  }
  // the newest request that has something to show stands for the piece
  const newestMade = [...entries].reverse().find((e) => e.item.results.some((t) => t.status === "done" && t.assetId));
  const stand = newestMade ? standsFor(newestMade.item) : undefined;
  const use = stand ? versions.find((v) => v.takeId === stand) : undefined;
  const newest = entries.at(-1)!.item;
  const status: BoardPiece["status"] = versions.some((v) => ACTIVE_TAKE.includes(v.status)) || (newestMade && !stand) ? "making"
    : newest.status === "pending" ? "waiting" : use ? "done" : versions.some((v) => v.status === "failed") ? "failed" : "declined";
  return {
    ref, part, status, versions,
    ...(use?.assetId ? { assetId: use.assetId } : {}), ...(use?.in !== undefined ? { in: use.in, out: use.out } : {}), ...(use?.why ? { why: use.why } : {}),
  };
}

/**
 * Hear when anything made for this storyboard changes (a card confirmed, a version made or failed, the AI's pick): the
 * pieces as they are then. The storyboard runs its consistency check when a shot's video turns done. Returns the unsubscribe.
 */
export function watchBoard(services: Services, projectId: string, storyboardId: string, fn: (pieces: BoardPiece[]) => void): () => void {
  const c = centerFor(services);
  const prefixes = boardPrefixes(storyboardId);
  const on = (plan: GenPlan) => {
    if (plan.projectId !== projectId || !plan.items.some((i) => i.board && prefixes.some((x) => i.board!.ref.startsWith(x)))) return;
    void boardPieces(services, projectId, storyboardId).then(fn, () => {});
  };
  c.on("plan", on);
  return () => { c.off("plan", on); };
}

/** The shot's video for the storyboard, once one is made: the version in use, or the one asked for; with its seconds when it was made with other shots. */
export async function shotResult(services: Services, spec: Pick<ShotSpec, "projectId" | "storyboardId" | "shotId">, assetId?: string): Promise<ShotResult | null> {
  const piece = (await boardPieces(services, spec.projectId, spec.storyboardId)).find((p) => p.ref === shotRef(spec.storyboardId, spec.shotId) && p.part === "video");
  const asked = assetId ? piece?.versions.filter((v) => v.assetId === assetId).at(-1) : undefined;
  const use = asked ?? (piece?.assetId ? { assetId: piece.assetId, in: piece.in, out: piece.out } : undefined);
  if (!use?.assetId) return null;
  const asset = (await services.store.get(spec.projectId)).assets.find((a) => a.id === use.assetId);
  if (!asset) return null;
  const whole = Math.round(asset.duration / 1e4) / 100;
  if (use.in === undefined || use.out === undefined) return { shotId: spec.shotId, assetId: use.assetId, seconds: whole };
  return { shotId: spec.shotId, assetId: use.assetId, seconds: Math.round((use.out - use.in) * 100) / 100, in: use.in, out: use.out };
}
