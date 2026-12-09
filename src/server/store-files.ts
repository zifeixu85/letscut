import { existsSync } from "node:fs";
import { copyFile, readdir, readFile, rename } from "node:fs/promises";
import { basename, join } from "node:path";
import { Project } from "../core/model.ts";
import { fileStamp, replaceTogether, writeAtomic } from "./base/json-file.ts";
import { decodeHistory, encodeHistory, type DecodedHistory } from "./history-file.ts";
import type { Transaction } from "./store.ts";
import { PRODUCT } from "../core/product.ts";
import { AppError } from "./base/app-error.ts";

/**
 * A project's two files on disk (底座加固第一批): project.json (the project) and history.json (its undo
 * steps, each a whole snapshot). What ProjectStore needs from them:
 * - saved together or not at all (base/json-file.ts replaceTogether); the previous project.json kept as
 *   project.json.bak, the copy a project that cannot be read is restored from;
 * - a project.json that cannot be read says so in Chinese (no zod output), is kept as project.json.unreadable-<时间>
 *   once, and stays where it is so the home page can list it;
 * - a history.json that cannot be read, or is not a list of undo steps, is moved aside (never read as empty and then
 *   written over), and the project opens with no undo steps.
 */

export const PROJECT_FILE = "project.json";
export const HISTORY_FILE = "history.json";
const BACKUP = `${PROJECT_FILE}.bak`;

/**
 * The format of project.json this code writes, kept in the file as `schemaVersion`. A file without
 * one was written before there was a number: format 1. Raise it when a change needs the old files rewritten, and add
 * the step from the old format to MIGRATIONS. A file written in a newer format opens read-only (`readOnly` says so)
 * and is never written back: fields this version does not know would be lost.
 */
export const PROJECT_FORMAT = 1;

/** from format n to n + 1, for files written before a change of format (none yet) */
const MIGRATIONS: Record<number, (raw: Record<string, unknown>) => Record<string, unknown>> = {};

const NEWER = `这个项目是新版本的 ${PRODUCT.name} 做的`;

/** a project file this version cannot make sense of (changed by hand or by another program, or damaged) */
const UNKNOWN = "文件里的内容这一版认不出来，可能被别的程序改过或损坏了";

/** `written`: the file's content as it is (parsed, without schemaVersion), the start the undo steps are read back from */
export type ProjectRead = { ok: true; project: Project; written: unknown; readOnly?: string } | { ok: false; problem: string };

/** what is wrong with a project file's text, or the project in it (moved up to this format; newer ones read-only) */
export function parseProject(text: string): ProjectRead {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, problem: text.trim() ? "文件不完整，可能是保存到一半被打断了" : "文件是空的，可能是保存到一半被打断了" };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, problem: UNKNOWN };
  const { schemaVersion, ...data } = raw as Record<string, unknown>;
  const format = typeof schemaVersion === "number" && Number.isInteger(schemaVersion) && schemaVersion >= 1 ? schemaVersion : 1;
  if (format > PROJECT_FORMAT) {
    const r = Project.safeParse(data);
    // the format numbers go to the log, not to the user
    console.warn(`项目格式 ${format}，这一版认得到 ${PROJECT_FORMAT}：只读打开`);
    return r.success
      ? { ok: true, project: r.data, written: data, readOnly: `${NEWER}，这里只能看、不能改：改了会丢掉新版本加的内容。更新 ${PRODUCT.name} 后就能改了` }
      : { ok: false, problem: `${NEWER}，这一版打不开。更新 ${PRODUCT.name} 后再打开` };
  }
  let moved = data;
  for (let v = format; v < PROJECT_FORMAT; v++) moved = MIGRATIONS[v]?.(moved) ?? moved;
  const r = Project.safeParse(moved);
  return r.success ? { ok: true, project: r.data, written: moved } : { ok: false, problem: UNKNOWN };
}

async function readProject(file: string): Promise<ProjectRead> {
  try {
    return parseProject(await readFile(file, "utf8"));
  } catch (e) {
    const code = (e as { code?: string }).code;
    return { ok: false, problem: code === "EACCES" || code === "EPERM" ? "没有读取这个文件的权限" : "这个文件打不开" };
  }
}

/** keep a copy of an unreadable file beside it, once: an identical copy already there is enough. Returns its name */
async function keepCopy(file: string): Promise<string> {
  const dir = join(file, "..");
  const body = await readFile(file).catch(() => Buffer.alloc(0));
  for (const name of await readdir(dir)) {
    if (!name.startsWith(`${basename(file)}.unreadable-`)) continue;
    // a copy that cannot be read is not the same copy: one more is made
    const other = await readFile(join(dir, name)).catch(() => null);
    if (other && other.equals(body)) return name;
  }
  const kept = `${basename(file)}.unreadable-${fileStamp()}`;
  await copyFile(file, join(dir, kept));
  console.error(`项目文件读不出来，原文件另存为 ${join(dir, kept)}`);
  return kept;
}

export interface Unreadable {
  id: string;
  /** the project's name from its previous good copy; the folder name when there is none */
  name: string;
  problem: string;
  /** a previous good copy (project.json.bak) is there to restore from */
  canRestore: boolean;
  /** the unreadable file, kept under this name in the project folder */
  keptAs: string;
}

/**
 * The project in `dir` (with `readOnly` set when a newer version wrote it), or an error saying in Chinese what is
 * wrong and what is left (the file is kept once).
 */
export async function loadProject(dir: string): Promise<{ project: Project; written: unknown; readOnly?: string }> {
  const file = join(dir, PROJECT_FILE);
  const read = await readProject(file);
  if (read.ok) return { project: read.project, written: read.written, readOnly: read.readOnly };
  const kept = await keepCopy(file);
  const backup = await readProject(join(dir, BACKUP));
  if (read.problem.startsWith(NEWER)) throw new Error(read.problem);
  throw new AppError(backup.ok ? "errors.projectUnreadable" : "errors.projectUnreadableNoBackup", { problem: read.problem, kept }, { status: 500 });
}

/** this project folder's problem, or null when it opens */
export async function unreadableIn(dir: string): Promise<Unreadable | null> {
  const file = join(dir, PROJECT_FILE);
  if (!existsSync(file)) return null;
  const read = await readProject(file);
  if (read.ok) return null;
  const backup = await readProject(join(dir, BACKUP));
  const problem = read.problem.startsWith(NEWER) ? read.problem : `项目文件读不出来：${read.problem}`;
  return { id: basename(dir), name: backup.ok ? backup.project.name : basename(dir), problem, canRestore: backup.ok, keptAs: await keepCopy(file) };
}

/** Put the previous good copy back in place of an unreadable project.json (that one stays kept aside). */
export async function restoreProject(dir: string): Promise<Project> {
  const backup = await readProject(join(dir, BACKUP));
  if (!backup.ok) throw new AppError("errors.noBackup", { status: 409 });
  const file = join(dir, PROJECT_FILE);
  if (existsSync(file)) await keepCopy(file);
  await writeAtomic(file, await readFile(join(dir, BACKUP), "utf8"));
  return backup.project;
}

/** a list of undo steps as the store writes them (checked before it is used, never just cast) */
export const isUndoSteps = (x: unknown): x is Transaction[] => Array.isArray(x) && x.every(isStep);

const isStep = (t: unknown): t is Transaction => {
  const x = t as Partial<Transaction> | null;
  return Boolean(x && typeof x === "object" && typeof x.id === "string" && typeof x.label === "string"
    && typeof x.afterVersion === "number" && x.before && typeof x.before === "object" && Array.isArray((x.before as Project).tracks));
};

/**
 * The project's undo steps. A file that cannot be read, or is not a list of undo steps, is moved aside and read as no
 * steps; steps newer than the project (a crash between the two renames of a save) are dropped.
 */
export interface LoadedHistory {
  undo: Transaction[];
  /** said to the user when some steps could not be brought back (which ones, and where undo now goes back to) */
  note?: string;
  /** written by a newer version: the project must not be written back (it would drop that history) */
  readOnly?: string;
}

/**
 * The project's undo steps (history-file.ts: the format of today, or the list of whole snapshots written before). A
 * file that cannot be read, or is not a history, is moved aside and read as no steps; steps newer than the project (a
 * crash between the two renames of a save) are dropped; steps whose snapshot cannot be brought back exactly are dropped
 * down to the nearest whole snapshot, and `note` says which.
 */
export async function loadHistory(dir: string, project: Project, written: unknown): Promise<LoadedHistory> {
  const file = join(dir, HISTORY_FILE);
  if (!existsSync(file)) return { undo: [] };
  let decoded: DecodedHistory | null = null;
  try { decoded = decodeHistory(JSON.parse(await readFile(file, "utf8")), written, project.id); } catch { decoded = null; }
  if (decoded?.newer) return { undo: [], readOnly: `这个项目的撤销记录是新版本的 ${PRODUCT.name} 写的，这里只能看、不能改：改了会丢掉它。更新 ${PRODUCT.name} 后就能改了` };
  if (!decoded || !isUndoSteps(decoded.undo)) {
    const aside = `${file}.unreadable-${fileStamp()}`;
    await rename(file, aside);
    console.error(`撤销记录读不出来，另存为 ${aside}；这个项目从没有撤销步骤开始`);
    return { undo: [] };
  }
  const undo = decoded.undo.filter((t) => t.afterVersion <= project.version);
  if (!decoded.lost?.length) return { undo };
  const lost = decoded.lost;
  console.error(`撤销记录里有 ${lost.length} 步读不回来（${lost.join("、")}），撤销会从它们跳过`);
  return { undo, note: `撤销记录里有 ${lost.length} 步读不回来（${lost.slice(0, 5).join("、")}${lost.length > 5 ? " 等" : ""}）：撤销到那里时会一次退过这几步` };
}

/** Save both files together: history first, so a crash between the two leaves undo steps the reader can drop. */
export function saveProject(dir: string, project: Project, undo: readonly Transaction[]): Promise<void> {
  return replaceTogether([
    { path: join(dir, HISTORY_FILE), data: encodeHistory(undo, project) },
    { path: join(dir, PROJECT_FILE), data: JSON.stringify({ schemaVersion: PROJECT_FORMAT, ...project }, null, 1), keep: true },
  ]);
}
