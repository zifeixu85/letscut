import { createWriteStream, existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { nanoid } from "nanoid";
import { CACHE_DIR } from "../config.ts";
import type { VisualSettings } from "./settings.ts";
import { AppError } from "../base/app-error.ts";

/**
 * Online stock footage through official APIs with the user's own key (never by scraping pages). A provider
 * turns a query into items; a picked item is downloaded once into the cache and imported like any file.
 * News footage needs a news provider with a licence and key; none is built in.
 */

export interface StockItem {
  provider: StockProviderId;
  id: string;
  kind: "video" | "image";
  title: string;
  thumb: string;
  /** small video for hover preview */
  preview?: string;
  download: string;
  width: number;
  height: number;
  duration?: number;
  author: string;
  page: string;
  license: string;
}

export type StockProviderId = "pexels" | "pixabay";
export type Orientation = "landscape" | "portrait" | "square";
export interface StockQuery { query: string; kind: "video" | "image"; orientation?: Orientation; perPage?: number }
type Fetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; body?: unknown }>;

export interface StockProvider {
  id: StockProviderId;
  name: string;
  license: string;
  /** hosts its media may be downloaded from */
  hosts: RegExp;
  keyOf: (s: VisualSettings) => string | undefined;
  search: (q: StockQuery, key: string, fetchFn: Fetch) => Promise<StockItem[]>;
}

interface PexelsVideo { id: number; width: number; height: number; duration: number; url: string; image: string; user: { name: string }; video_files: Array<{ quality: string; file_type: string; width: number; height: number; link: string }> }
interface PexelsPhoto { id: number; width: number; height: number; url: string; alt?: string; photographer: string; src: Record<string, string> }
interface PixabayVideo { id: number; pageURL: string; tags: string; duration: number; user: string; videos: Record<string, { url: string; width: number; height: number; thumbnail?: string }> }
interface PixabayImage { id: number; pageURL: string; tags: string; user: string; previewURL: string; webformatURL: string; largeImageURL: string; imageWidth: number; imageHeight: number }

/** The rendition closest to (and preferably at least) the target width. */
function bestFile<T extends { width: number }>(files: T[], target = 1920): T | undefined {
  const sorted = [...files].sort((a, b) => a.width - b.width);
  return sorted.find((f) => f.width >= target * 0.95) ?? sorted.at(-1);
}

const isChinese = (s: string) => /[一-鿿]/.test(s);

export const PROVIDERS: StockProvider[] = [
  {
    id: "pexels", name: "Pexels", license: "Pexels License（可免费商用，无需署名）", hosts: /(^|\.)pexels\.com$/,
    keyOf: (s) => s.pexelsKey,
    search: async (q, key, fetchFn) => {
      const params = new URLSearchParams({ query: q.query, per_page: String(q.perPage ?? 12), ...(q.orientation ? { orientation: q.orientation } : {}), ...(isChinese(q.query) ? { locale: "zh-CN" } : {}) });
      const url = q.kind === "video" ? `https://api.pexels.com/videos/search?${params}` : `https://api.pexels.com/v1/search?${params}`;
      const r = await fetchFn(url, { headers: { Authorization: key } });
      if (!r.ok) throw new Error(r.status === 401 ? "Pexels 密钥无效" : `Pexels 搜索失败（${r.status}）`);
      const data = (await r.json()) as { videos?: PexelsVideo[]; photos?: PexelsPhoto[] };
      if (q.kind === "video") {
        return (data.videos ?? []).flatMap((v) => {
          const files = v.video_files.filter((f) => f.file_type === "video/mp4" && f.width);
          const file = bestFile(files);
          if (!file) return [];
          const small = bestFile(files, 480);
          return [{ provider: "pexels" as const, id: String(v.id), kind: "video" as const, title: `Pexels ${v.id}`, thumb: v.image, preview: small?.link, download: file.link, width: file.width, height: file.height, duration: v.duration, author: v.user.name, page: v.url, license: "Pexels License" }];
        });
      }
      return (data.photos ?? []).map((ph) => ({ provider: "pexels" as const, id: String(ph.id), kind: "image" as const, title: ph.alt || `Pexels ${ph.id}`, thumb: ph.src.medium ?? ph.src.small ?? "", download: ph.src.large2x ?? ph.src.original ?? "", width: ph.width, height: ph.height, author: ph.photographer, page: ph.url, license: "Pexels License" }));
    },
  },
  {
    id: "pixabay", name: "Pixabay", license: "Pixabay Content License（可免费商用）", hosts: /(^|\.)pixabay\.com$/,
    keyOf: (s) => s.pixabayKey,
    search: async (q, key, fetchFn) => {
      const params = new URLSearchParams({ key, q: q.query, per_page: String(Math.max(3, q.perPage ?? 12)), safesearch: "true", ...(isChinese(q.query) ? { lang: "zh" } : {}), ...(q.orientation && q.orientation !== "square" && q.kind === "image" ? { orientation: q.orientation === "landscape" ? "horizontal" : "vertical" } : {}) });
      const url = q.kind === "video" ? `https://pixabay.com/api/videos/?${params}` : `https://pixabay.com/api/?${params}&image_type=photo`;
      const r = await fetchFn(url);
      if (!r.ok) throw new Error(r.status === 400 || r.status === 401 ? "Pixabay 密钥无效" : `Pixabay 搜索失败（${r.status}）`);
      const data = (await r.json()) as { hits?: Array<PixabayVideo | PixabayImage> };
      if (q.kind === "video") {
        return ((data.hits ?? []) as PixabayVideo[]).flatMap((v) => {
          const files = Object.values(v.videos ?? {}).filter((f) => f.url && f.width);
          const file = bestFile(files);
          if (!file) return [];
          const small = bestFile(files, 480);
          return [{ provider: "pixabay" as const, id: String(v.id), kind: "video" as const, title: v.tags || `Pixabay ${v.id}`, thumb: small?.thumbnail ?? file.thumbnail ?? "", preview: small?.url, download: file.url, width: file.width, height: file.height, duration: v.duration, author: v.user, page: v.pageURL, license: "Pixabay Content License" }];
        });
      }
      return ((data.hits ?? []) as PixabayImage[]).map((h) => ({ provider: "pixabay" as const, id: String(h.id), kind: "image" as const, title: h.tags || `Pixabay ${h.id}`, thumb: h.webformatURL || h.previewURL, download: h.largeImageURL, width: h.imageWidth, height: h.imageHeight, author: h.user, page: h.pageURL, license: "Pixabay Content License" }));
    },
  },
];

export const providerById = (id: string) => PROVIDERS.find((p) => p.id === id);

/** Providers the user has a key for. */
export function availableProviders(s: VisualSettings): StockProvider[] {
  return PROVIDERS.filter((p) => p.keyOf(s));
}

export async function searchStock(s: VisualSettings, q: StockQuery, fetchFn: Fetch = fetch as unknown as Fetch): Promise<{ items: StockItem[]; errors: string[] }> {
  const items: StockItem[] = [];
  const errors: string[] = [];
  await Promise.all(availableProviders(s).map(async (p) => {
    try { items.push(...(await p.search(q, p.keyOf(s)!, fetchFn))); } catch (e) { errors.push(e instanceof Error ? e.message : String(e)); }
  }));
  return { items, errors };
}

/** Only https media from the provider's own hosts may be downloaded. */
export function allowedDownload(item: Pick<StockItem, "provider" | "download">): boolean {
  const p = providerById(item.provider);
  try {
    const u = new URL(item.download);
    return Boolean(p) && u.protocol === "https:" && p!.hosts.test(u.hostname);
  } catch {
    return false;
  }
}

const STOCK_DIR = join(CACHE_DIR, "stock");

/** Download a picked item once into the cache; returns the local file. */
export async function downloadStock(item: StockItem, signal?: AbortSignal): Promise<string> {
  if (!allowedDownload(item)) throw new AppError("errors.visualsNotOfficial");
  await mkdir(STOCK_DIR, { recursive: true });
  const ext = item.kind === "video" ? ".mp4" : /\.png(\?|$)/i.test(item.download) ? ".png" : ".jpg";
  const file = join(STOCK_DIR, `${item.provider}-${item.id.replace(/[^\w-]/g, "")}${ext}`);
  if (existsSync(file)) return file;
  const r = await fetch(item.download, { signal: signal ?? AbortSignal.timeout(5 * 60_000), redirect: "follow" });
  if (!r.ok || !r.body) throw new AppError("errors.visualsDownloadFailed", { status: r.status }, { status: 502 });
  const finalHost = new URL(r.url || item.download).hostname;
  if (!/(^|\.)(pexels\.com|pixabay\.com)$/.test(finalHost)) throw new AppError("errors.visualsRedirectedAway");
  const tmp = `${file}.${nanoid(5)}.part`;
  try {
    await pipeline(Readable.fromWeb(r.body as never), createWriteStream(tmp));
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
  return file;
}
