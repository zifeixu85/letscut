import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { clipsShowing, type GenItem } from "../../core/generate/plan.ts";
import type { Records, Tally } from "../../core/generate/recommend.ts";
import { Project } from "../../core/model.ts";
import type { GenerationCenter } from "./center.ts";

/**
 * 「你的记录」: per model, how many versions the user has made and how
 * many are on a timeline now, overall and per need (空镜, 人物…), and for video per tier (草稿 / 定稿). Worked out from the projects' cards and timelines on
 * this computer, never sent anywhere. A request counts once (a music request's second piece is not another try), and
 * a version counts as kept while it, or a copy fitted from it, is on its project's timeline. Pictures are not counted
 * yet: covers and first frames are used without ever being on a timeline.
 */

const FRESH_MS = 30_000;
const cache = new WeakMap<GenerationCenter, { at: number; value: Promise<Records> }>();
const watched = new WeakSet<GenerationCenter>();

/** a card changed (or a clip was taken off a timeline): the next read counts again */
export const forgetRecords = (c: GenerationCenter): void => { cache.delete(c); };

export function generationRecords(c: GenerationCenter): Promise<Records> {
  if (!watched.has(c)) { watched.add(c); c.on("plan", () => forgetRecords(c)); }
  const hit = cache.get(c);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.value;
  const value = collect(c);
  cache.set(c, { at: Date.now(), value });
  value.catch(() => { if (cache.get(c)?.value === value) cache.delete(c); });
  return value;
}

async function collect(c: GenerationCenter): Promise<Records> {
  const out: Records = {};
  const tally = (t: Tally, item: GenItem, kept: boolean) => {
    t.made++;
    if (kept) t.used++;
    if (!item.use) return;
    const u = ((t.by ??= {})[item.use] ??= { made: 0, used: 0 });
    u.made++;
    if (kept) u.used++;
  };
  const add = (item: GenItem, kept: boolean) => {
    const r = (out[item.model] ??= { made: 0, used: 0 });
    tally(r, item, kept);
    // cards from before tiers were kept were all drafts
    if (item.kind === "video") tally(((r.tiers ??= {})[item.stage ?? "draft"] ??= { made: 0, used: 0 }), item, kept);
  };
  const { store } = c.services;
  for (const { id } of await store.list()) {
    const dir = store.projectDir(id);
    if (!existsSync(join(dir, "generations.json"))) continue;
    // the saved timeline, read without loading the project (and its undo history) into the editor's memory
    const project = await readFile(join(dir, "project.json"), "utf8").then((t) => Project.parse(JSON.parse(t)), () => null);
    if (!project) continue;
    for (const item of (await c.list(id).catch(() => [])).flatMap((p) => p.items)) {
      if (item.kind === "image") continue;
      const made = item.results.filter((t) => t.status === "done" && t.assetId && !t.from);
      if (!made.length) continue;
      const showing = new Set(clipsShowing(project, new Set(item.results.flatMap((t) => (t.assetId ? [t.assetId] : [])))).map((x) => x.version));
      for (const t of made) {
        const pieces = [t, ...item.results.filter((x) => x.from === t.id)];
        add(item, pieces.some((x) => x.assetId && showing.has(x.assetId)));
      }
    }
  }
  return out;
}
