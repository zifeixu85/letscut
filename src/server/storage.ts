import { PRODUCT } from "../core/product.ts";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Hono } from "hono";
import { z } from "zod";
import { readDraftJson } from "../jianying/codec.ts";
import { draftExportRunning } from "../jianying/draft.ts";
import { CACHE_DIR, DATA_ROOT, EXPORTS_DIR, JIANYING_DRAFTS, PROJECTS_DIR } from "./config.ts";
import { diskSize, moveToTrash } from "./files.ts";
import { referrers } from "./graphics-retire.ts";
import { windowOnly } from "./window-gate.ts";
import { requestLang, serverLang, wordsOf } from "./base/words.ts";
import type { Msg } from "../core/tasks.ts";

/**
 * 设置 › 清理空间: what the app's folder holds, and cleaning the two things that can go without losing work. ProRes
 * copies are made again when a draft needs them (ensureAltFiles in server/graphics.ts), but a draft points straight
 * at its copy and a draft read into a project brings the file along as footage, so both are checked first. Everything
 * goes to the Trash, and only from the window.
 */

const GRAPHICS_DIR = join(DATA_ROOT, "graphics");
const PRORES = "graphic.mov";
/** What ensureAltFiles leaves when the app stops in the middle of a transcode. */
const LEFTOVER = /^graphic\.mov\..+\.mov$/;
/** Where the AI's package managers and environments live in a project's agent folder (toolCaches in server/agent.ts). */
const AI_TOOLS = [".cache", ".venv"];
const DRAFTS_AT_ONCE = 6;
const EXPORTING: Msg = { key: "storage.server.exporting" };
const CHATTING: Msg = { key: "storage.server.chatting" };
const CLEANING: Msg = { key: "storage.server.cleaning" };

export interface StorageReport {
  total: number;
  /** `free`: no draft uses it and it can be made again. `blocked`: why nothing can be told apart right now. */
  prores: { free: number; inUse: number; blocked?: string; blockedMsg?: Msg };
  tools: number;
  exports: number;
  cache: number;
}

interface Item { path: string; bytes: number; /** where it goes in the folder sent to the Trash */ rel: string }

const DRAFT_NAMES = /graphics\/([^/"]+)\/graphic\.mov/g;
/** A project asset whose own file is the copy (altPath is not this), also inside JSON kept as a string. */
const FOOTAGE_NAMES = /\\?"path\\?"\s*:\s*\\?"[^"]*graphics\/([^/"\\]+)\/graphic\.mov/g;

/** Reading these files takes a decrypt or many megabytes: what they name is remembered until they change. */
const named = new Map<string, { stamp: string; folders: string[] }>();

async function foldersNamedIn(file: string, read: (file: string) => Promise<string>, pattern: RegExp): Promise<string[]> {
  const { mtimeMs, size } = await stat(file);
  const stamp = `${mtimeMs}:${size}`;
  const known = named.get(file);
  if (known?.stamp === stamp) return known.folders;
  const folders = [...(await read(file)).matchAll(pattern)].map((m) => m[1]!);
  named.set(file, { stamp, folders });
  return folders;
}

/** The graphics folders 剪映 drafts point at, and how many drafts could not be read. */
async function draftUse(): Promise<{ folders: Set<string>; unread: number }> {
  const all = await readdir(JIANYING_DRAFTS, { recursive: true });
  const files = all.filter((f) => basename(f) === "draft_info.json").map((f) => join(JIANYING_DRAFTS, f));
  const decrypted = async (file: string) => JSON.stringify(await readDraftJson(file));
  const folders = new Set<string>();
  let unread = 0;
  for (let i = 0; i < files.length; i += DRAFTS_AT_ONCE) {
    for (const r of await Promise.allSettled(files.slice(i, i + DRAFTS_AT_ONCE).map((f) => foldersNamedIn(f, decrypted, DRAFT_NAMES)))) {
      if (r.status === "fulfilled") r.value.forEach((f) => folders.add(f));
      else unread++;
    }
  }
  return { folders, unread };
}

/** The graphics folders whose copy a project or a workbench session uses as its footage. */
async function footageUse(): Promise<Set<string>> {
  const folders = new Set<string>();
  for (const file of await referrers()) (await foldersNamedIn(file, (f) => readFile(f, "utf8"), FOOTAGE_NAMES)).forEach((f) => folders.add(f));
  return folders;
}

async function proresCopies(): Promise<{ free: Item[]; inUse: number; blocked?: Msg }> {
  const noDrafts = !existsSync(JIANYING_DRAFTS);
  const [{ folders, unread }, footage] = await Promise.all([noDrafts ? { folders: new Set<string>(), unread: 0 } : draftUse(), footageUse()]);
  const free: Item[] = [];
  let inUse = 0;
  for (const folder of existsSync(GRAPHICS_DIR) ? await readdir(GRAPHICS_DIR) : []) {
    const dir = join(GRAPHICS_DIR, folder);
    const names = await readdir(dir).catch(() => [] as string[]); // .DS_Store
    for (const name of names.filter((n) => n === PRORES || LEFTOVER.test(n))) {
      const path = join(dir, name);
      const bytes = await diskSize(path);
      const canGo = LEFTOVER.test(name) || (!folders.has(folder) && !footage.has(folder) && names.includes("graphic.webm"));
      if (canGo) free.push({ path, bytes, rel: join(folder, name) });
      else inUse += bytes;
    }
  }
  if (!unread && !noDrafts) return { free, inUse };
  const blocked: Msg = noDrafts ? { key: "storage.server.noDraftsFolder" } : { key: "storage.server.unreadDrafts", params: { n: unread } };
  return { free: [], inUse: inUse + free.reduce((n, i) => n + i.bytes, 0), blocked };
}

/** Python environments the AI made in its work folder, whatever it named them (`pyvenv.cfg` marks one); the rest of that folder is its work. */
async function workEnvs(project: string): Promise<string[]> {
  const work = join(PROJECTS_DIR, project, "agent", "work");
  const names = existsSync(work) ? await readdir(work) : [];
  return names.filter((name) => existsSync(join(work, name, "pyvenv.cfg"))).map((name) => join("work", name));
}

async function aiTools(): Promise<Item[]> {
  const found: Item[] = [];
  for (const project of existsSync(PROJECTS_DIR) ? await readdir(PROJECTS_DIR) : []) {
    for (const name of [...AI_TOOLS, ...(await workEnvs(project))]) {
      const path = join(PROJECTS_DIR, project, "agent", name);
      const bytes = await diskSize(path);
      if (bytes) found.push({ path, bytes, rel: join(project, name) });
    }
  }
  return found;
}

export async function storageReport(): Promise<StorageReport> {
  const [total, { free, inUse, blocked }, tools, exports, finished, cache] = await Promise.all([
    diskSize(DATA_ROOT), proresCopies(), aiTools(), diskSize(EXPORTS_DIR), diskSize(join(DATA_ROOT, "多语言成片")), diskSize(CACHE_DIR),
  ]);
  return {
    total,
    prores: { free: free.reduce((n, i) => n + i.bytes, 0), inUse, ...(blocked ? { blocked: wordsOf(serverLang(), blocked.key, blocked.params), blockedMsg: blocked } : {}) },
    tools: tools.reduce((n, i) => n + i.bytes, 0),
    exports: exports + finished,
    cache,
  };
}

/** One folder in the Trash, with a list of where everything came from; when the Trash refuses, it all goes back. */
async function sendToTrash(items: Item[]): Promise<number> {
  if (!items.length) return 0;
  const box = await mkdtemp(join(DATA_ROOT, `${PRODUCT.storage.dataDir}-清理-${new Date().toISOString().slice(0, 10)}-`));
  await writeFile(join(box, "清单-原位置.tsv"), `${items.map((i) => `${i.path}\t${i.rel}`).join("\n")}\n`);
  const moved: Item[] = [];
  try {
    for (const item of items) {
      await mkdir(dirname(join(box, item.rel)), { recursive: true });
      await rename(item.path, join(box, item.rel));
      moved.push(item);
    }
    await moveToTrash(box);
  } catch (e) {
    const stuck = (await Promise.all(moved.map((i) => rename(join(box, i.rel), i.path).then(() => 0, () => 1)))).reduce((n: number, x) => n + x, 0);
    if (stuck) throw new Error(`${e instanceof Error ? e.message : String(e)}；还有 ${stuck} 项没能放回原处，在 ${box}`);
    await rm(box, { recursive: true, force: true });
    throw e;
  }
  return items.reduce((n, i) => n + i.bytes, 0);
}

const CleanBody = z.object({ target: z.enum(["prores", "tools"]) });

async function cleanProres(): Promise<{ freedBytes: number } | { refused: Msg }> {
  if (draftExportRunning()) return { refused: EXPORTING };
  const { free, blocked } = await proresCopies();
  if (blocked) return { refused: blocked };
  if (draftExportRunning()) return { refused: EXPORTING }; // reading the drafts takes a while
  return { freedBytes: await sendToTrash(free) };
}

async function cleanTools(chatRunning: (projectId: string) => boolean): Promise<{ freedBytes: number } | { refused: Msg }> {
  // any chat, not just this project's: one handed over to another project keeps working in the first one's folder
  if ((existsSync(PROJECTS_DIR) ? await readdir(PROJECTS_DIR) : []).some(chatRunning)) return { refused: CHATTING };
  return { freedBytes: await sendToTrash(await aiTools()) };
}

export function registerStorageRoutes(app: Hono, chatRunning: (projectId: string) => boolean): void {
  let cleaning = false;

  app.get("/api/storage", async (c) => c.json(await storageReport()));

  app.post("/api/storage/clean", async (c) => {
    const denied = windowOnly(c);
    if (denied) return denied;
    const { target } = CleanBody.parse(await c.req.json());
    // a refusal in the asking page's language, with its key
    const refuse = (m: Msg) => c.json({ error: wordsOf(requestLang(c.req.header("x-aicut-lang")), m.key, m.params), code: m.key, ...(m.params ? { params: m.params } : {}) }, 409);
    if (cleaning) return refuse(CLEANING);
    cleaning = true;
    try {
      const r = target === "tools" ? await cleanTools(chatRunning) : await cleanProres();
      return "refused" in r ? refuse(r.refused) : c.json({ ok: true, freedBytes: r.freedBytes });
    } finally {
      cleaning = false;
    }
  });
}
