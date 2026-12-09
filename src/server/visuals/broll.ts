import { basename, dirname, extname, resolve, sep } from "node:path";
import { inside } from "../base/paths.ts";
import { z } from "zod";
import type { Asset, Project } from "../../core/model.ts";
import { similarity } from "../../core/speech.ts";
import { CACHE_DIR } from "../config.ts";
import { mediaKind, probe, scanMedia } from "../media.ts";
import { readVisualSettings } from "./settings.ts";
import { availableProviders, searchStock, type StockItem } from "./stock.ts";

/**
 * B-roll: footage that shows what is being said. Candidates come from the project's own assets, the user's
 * footage folders, a folder picked for this search, and online stock (with a key). Local candidates are
 * ranked by how well their file name, folder names and tags match the words spoken.
 */

export type BrollSource = "project" | "library" | "folder" | "stock";

export interface BrollCandidate {
  source: BrollSource;
  /** asset id (project) or absolute path (library / folder) or "provider:id" (stock) */
  ref: string;
  name: string;
  kind: "video" | "image";
  path?: string;
  assetId?: string;
  duration?: number;
  width?: number;
  height?: number;
  score: number;
  /** words that matched, for the hover hint */
  why?: string;
  stock?: StockItem;
}

export const BrollQuery = z.object({
  query: z.string().trim().max(80).default(""),
  /** English words for stock search (stock libraries index English best) */
  queryEn: z.string().trim().max(80).optional(),
  sources: z.array(z.enum(["project", "library", "folder", "stock"])).default(["project", "library", "stock"]),
  folder: z.string().optional(),
  kind: z.enum(["video", "image", "any"]).default("any"),
  orientation: z.enum(["landscape", "portrait", "square"]).optional(),
  limit: z.number().int().min(1).max(60).default(24),
});
export type BrollQuery = z.infer<typeof BrollQuery>;

/** Words of a file path that describe it: name and up to two parent folders, separators as spaces. */
export function describePath(path: string): string {
  const parts = [basename(path, extname(path)), basename(dirname(path)), basename(dirname(dirname(path)))];
  return parts.join(" ").replace(/[_\-.]+/g, " ").replace(/\b(IMG|DSC|VID|MVI|C\d{4})\b/gi, " ").trim();
}

/** Relevance of a candidate text to the query: bigram overlap plus a bonus per query word found. */
export function matchScore(query: string, text: string): { score: number; why: string[] } {
  if (!query.trim()) return { score: 0.01, why: [] };
  const words = query.toLowerCase().split(/[\s,，、;；/|]+/).filter((w) => w.length >= 1);
  const lower = text.toLowerCase();
  const hits = words.filter((w) => (w.length >= 2 || /[一-鿿]/.test(w)) && lower.includes(w));
  return { score: similarity(query, text) + hits.length * 0.35, why: hits };
}

const probeCache = new Map<string, Promise<Asset | null>>();
export function probeCached(path: string): Promise<Asset | null> {
  let p = probeCache.get(path);
  if (!p) {
    p = probe(path).catch(() => null);
    probeCache.set(path, p);
  }
  return p;
}

/** Files under the configured footage folders, the stock cache or a project asset may be previewed. */
export async function previewAllowed(path: string, project?: Project): Promise<boolean> {
  const abs = resolve(path);
  if (project?.assets.some((a) => a.path === abs)) return true;
  const roots = [...(await readVisualSettings()).brollFolders, resolve(CACHE_DIR, "stock")].map((r) => resolve(r));
  return roots.some((r) => abs === r || abs.startsWith(r.endsWith(sep) ? r : r + sep)) && Boolean(mediaKind(abs));
}

export async function searchBroll(p: Project, q: BrollQuery): Promise<{ items: BrollCandidate[]; notes: string[] }> {
  const notes: string[] = [];
  const out: BrollCandidate[] = [];
  const wantKind = (k: string) => q.kind === "any" || q.kind === k;
  const onMain = new Set(p.tracks.filter((t) => t.kind === "video").flatMap((t) => t.clips.map((c) => c.assetId)));
  if (q.sources.includes("project")) {
    for (const a of p.assets) {
      if ((a.kind !== "video" && a.kind !== "image") || a.role === "graphic" || onMain.has(a.id) || !wantKind(a.kind)) continue;
      const m = matchScore(q.query, `${a.name} ${a.tags.join(" ")} ${describePath(a.path)}`);
      out.push({ source: "project", ref: a.id, assetId: a.id, path: a.path, name: a.name, kind: a.kind, duration: a.duration, width: a.width, height: a.height, score: m.score + 0.15, why: m.why.join("、") });
    }
  }
  const settings = await readVisualSettings();
  const folders = [...(q.sources.includes("library") ? settings.brollFolders : []), ...(q.sources.includes("folder") && q.folder ? [q.folder] : [])];
  if (folders.length) {
    const known = new Set(p.assets.map((a) => a.path));
    const files = await scanMedia(folders, 2000);
    for (const f of files) {
      const kind = mediaKind(f);
      if ((kind !== "video" && kind !== "image") || known.has(f) || !wantKind(kind)) continue;
      const m = matchScore(q.query, describePath(f));
      out.push({ source: q.folder && inside(q.folder, f) ? "folder" : "library", ref: f, path: f, name: basename(f), kind, score: m.score, why: m.why.join("、") });
    }
  } else if (q.sources.includes("library")) notes.push("还没有设置素材库文件夹：在「素材来源」里添加你的素材文件夹，AI 就能从里面挑画面。");
  out.sort((a, b) => b.score - a.score);
  const local = out.slice(0, q.limit);
  // sizes and lengths for the shown local files
  await Promise.all(local.filter((c) => c.source !== "project" && c.path).map(async (c) => {
    const a = await probeCached(c.path!);
    if (a) Object.assign(c, { duration: a.duration, width: a.width, height: a.height });
  }));
  const stock: BrollCandidate[] = [];
  if (q.sources.includes("stock") && (q.queryEn || q.query)) {
    if (!availableProviders(settings).length) notes.push("在线素材库没有开启：在「素材来源」里填 Pexels 或 Pixabay 的免费 API 密钥即可搜索正版免费素材。");
    else {
      const r = await searchStock(settings, { query: q.queryEn || q.query, kind: q.kind === "image" ? "image" : "video", orientation: q.orientation, perPage: 10 });
      notes.push(...r.errors);
      for (const it of r.items) stock.push({ source: "stock", ref: `${it.provider}:${it.id}`, name: it.title, kind: it.kind, duration: it.duration ? Math.round(it.duration * 1e6) : undefined, width: it.width, height: it.height, score: 0.5, stock: it });
    }
  }
  return { items: [...local, ...stock], notes };
}
