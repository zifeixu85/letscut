import { createHash } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { copyFile, mkdir, readFile, stat } from "node:fs/promises";
import { basename, extname, join, resolve, sep } from "node:path";
import { BrandFacts, mergeFacts, ProjectFacts, type EffectiveFacts } from "../../core/brand/facts.ts";
import { DATA_ROOT, PROJECTS_DIR } from "../config.ts";
import { writeAtomic } from "../base/json-file.ts";

/** Anything that knows where a project's folder is (the ProjectStore does). */
export interface ProjectDirs { projectDir(id: string): string }

/** Project folders where the store keeps them, for code that has no store at hand (the 出片体检). */
export const PROJECT_DIRS: ProjectDirs = { projectDir: (id) => {
  if (!/^prj_[A-Za-z0-9_-]+$/.test(id)) throw new Error("无效的项目 id");
  return join(PROJECTS_DIR, id);
} };

/**
 * Where the brand facts live: one global file under the app's data folder, and a brand.json in each project folder
 * that changes it. Logos, fonts and screenshots are copied in next to them (the person's own files stay untouched),
 * so a fact keeps working when the original is moved.
 */

export const BRAND_DIR = join(DATA_ROOT, "brand");
const GLOBAL_FILE = join(BRAND_DIR, "facts.json");
const PROJECT_FILE = "brand.json";
const PROJECT_FILES = "brand-files";

export const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".svg", ".gif"]);
export const FONT_EXT = new Set([".ttf", ".otf", ".woff", ".woff2", ".ttc"]);

async function readJson<T>(file: string, parse: (x: unknown) => T, empty: T): Promise<T> {
  if (!existsSync(file)) return empty;
  try {
    return parse(JSON.parse(await readFile(file, "utf8")));
  } catch (e) {
    throw new Error(`品牌事实文件读不了（${file}）：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
  }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(resolve(file, ".."), { recursive: true });
  await writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

export const readGlobalFacts = (): Promise<BrandFacts> => readJson(GLOBAL_FILE, (x) => BrandFacts.parse(x), BrandFacts.parse({}));

export async function writeGlobalFacts(input: unknown): Promise<BrandFacts> {
  const facts = BrandFacts.parse({ ...(input as object), updatedAt: new Date().toISOString() });
  await writeJson(GLOBAL_FILE, facts);
  return facts;
}

export const projectFactsFile = (store: ProjectDirs, projectId: string): string => join(store.projectDir(projectId), PROJECT_FILE);

export const readProjectFacts = (store: ProjectDirs, projectId: string): Promise<ProjectFacts> =>
  readJson(projectFactsFile(store, projectId), (x) => ProjectFacts.parse(x), ProjectFacts.parse({}));

export async function writeProjectFacts(store: ProjectDirs, projectId: string, input: unknown): Promise<ProjectFacts> {
  if (!existsSync(store.projectDir(projectId))) throw new Error(`项目不存在：${projectId}`);
  const facts = ProjectFacts.parse({ ...(input as object), updatedAt: new Date().toISOString() });
  await writeJson(projectFactsFile(store, projectId), facts);
  return facts;
}

/** The facts that hold for a project (or the global ones without a project). */
export async function effectiveFacts(store: ProjectDirs, projectId?: string): Promise<EffectiveFacts> {
  const global = await readGlobalFacts();
  return mergeFacts(global, projectId ? await readProjectFacts(store, projectId) : null);
}

/** Folder that keeps the copied files for global facts, or for one project's facts. */
export const factFilesDir = (store: ProjectDirs, projectId?: string): string =>
  projectId ? join(store.projectDir(projectId), PROJECT_FILES) : join(BRAND_DIR, "files");

/**
 * Keep a copy of a logo, font or screenshot. The same file copied twice is kept once (named by its content).
 * Only images and fonts: anything else is refused.
 */
export async function keepFactFile(source: string, into: string, kind: "image" | "font"): Promise<string> {
  const ext = extname(source).toLowerCase();
  const allowed = kind === "font" ? FONT_EXT : IMAGE_EXT;
  if (!allowed.has(ext)) throw new Error(kind === "font" ? "字体只收 ttf / otf / woff / woff2 / ttc" : "图片只收 png / jpg / webp / svg / gif");
  const info = await stat(source).catch(() => null);
  if (!info?.isFile()) throw new Error(`找不到文件：${basename(source)}`);
  if (info.size > 40 * 1024 * 1024) throw new Error("文件超过 40 MB");
  const hash = createHash("sha1").update(await readFile(source)).digest("hex").slice(0, 12);
  await mkdir(into, { recursive: true });
  const target = join(into, `${hash}${ext}`);
  if (!existsSync(target)) await copyFile(source, target, constants.COPYFILE_FICLONE);
  return target;
}

/** Is `file` one of the copies kept for facts (global or a project's)? Only those are served to the page. */
export function isFactFile(file: string, store: ProjectDirs, projectId?: string): boolean {
  const full = resolve(file);
  const roots = [factFilesDir(store), ...(projectId ? [factFilesDir(store, projectId)] : [])].map((r) => `${resolve(r)}${sep}`);
  return roots.some((r) => full.startsWith(r));
}
