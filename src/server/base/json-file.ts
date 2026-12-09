import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { copyFile, link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { nanoid } from "nanoid";
import type { z } from "zod";
import { keyedMutex } from "./mutex.ts";

/**
 * 一个 JSON 文件的读写底座。以后写 JSON 都走它（tests/arch-json.test.ts 拦新的散写）：
 * - 原子写：先写临时文件再改名，读的人不会读到写了一半的文件；
 * - 同一个文件串行：update(fn) 读、改、写在一把锁里，两处同时保存不会互相覆盖；
 * - zod 校验：写之前校验，读出来的不合法就按 `recover` 处理；
 * - 版本号：给了 `version` 时，对象文件里多存一个 `schemaVersion`，读时低版本先过 `migrate`；
 * - 坏文件留副本：读不了（不是 JSON、整份不合法）或是更新版本写的，下次写之前先另存一份，不覆盖。
 *
 * 做法照 85a9b77 里设置文件的读写（一个字段不合法就整份回到默认、下次保存把默认写回去，那次修掉的）。
 */

export interface JsonFileOptions<T> {
  /** where it lives; a function when the path depends on something read later (AICUT_HOME in tests) */
  path: string | (() => string);
  schema: z.ZodType<T>;
  /** what reading a missing (or unrecoverable) file gives */
  fallback: () => T;
  /**
   * when the content does not fit the schema: "fallback" (default) gives the fallback; "drop-fields" (object files only)
   * drops the top-level fields that no longer fit and keeps the rest.
   */
  recover?: "fallback" | "drop-fields";
  /** current schema version; stored as `schemaVersion` beside the data (object files only) */
  version?: number;
  /** turn data written by an older version (0 = written before there was a version) into the current shape */
  migrate?: (raw: unknown, from: number) => unknown;
  /** JSON.stringify indent (default 2) */
  indent?: number;
  /** file permissions, e.g. 0o600 for a file holding keys */
  mode?: number;
}

export interface ReadResult<T> {
  value: T;
  /** the file is there but could not be used as it is: it is kept as a copy before the next write */
  damaged: boolean;
  /** some fields were dropped to read it */
  repaired: boolean;
}

export interface JsonFile<T> {
  readonly path: string;
  read(): Promise<T>;
  /** read with what happened on the way */
  inspect(): Promise<ReadResult<T>>;
  /** replace the whole content */
  write(value: T): Promise<T>;
  /** read, change, write under the file's lock */
  update(change: (current: T) => T | Promise<T>): Promise<T>;
}

const locks = keyedMutex();

/** run `work` holding the lock for `path` (shared with every jsonFile on that path) */
export const withFileLock = <T>(path: string, work: () => Promise<T>): Promise<T> => locks(path, work);

export function jsonFile<T>(opts: JsonFileOptions<T>): JsonFile<T> {
  const pathOf = typeof opts.path === "function" ? opts.path : () => opts.path as string;
  const file: JsonFile<T> = {
    get path() { return pathOf(); },
    read: async () => (await load(opts, pathOf())).value,
    inspect: () => load(opts, pathOf()),
    write: (value) => locks(pathOf(), async () => save(opts, pathOf(), value, await load(opts, pathOf()))),
    update: (change) => locks(pathOf(), async () => {
      const current = await load(opts, pathOf());
      return save(opts, pathOf(), await change(current.value), current);
    }),
  };
  return file;
}

async function load<T>(opts: JsonFileOptions<T>, path: string): Promise<ReadResult<T>> {
  const fresh = (damaged: boolean): ReadResult<T> => ({ value: opts.fallback(), damaged, repaired: false });
  if (!existsSync(path)) return fresh(false);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch {
    return fresh(true);
  }
  let data = raw;
  let newer = false;
  if (opts.version !== undefined && isObject(raw)) {
    const { schemaVersion, ...rest } = raw;
    const from = typeof schemaVersion === "number" && Number.isInteger(schemaVersion) ? schemaVersion : 0;
    newer = from > opts.version;
    data = from < opts.version && opts.migrate ? opts.migrate(rest, from) : rest;
  }
  const direct = opts.schema.safeParse(data);
  if (direct.success) return { value: direct.data, damaged: newer, repaired: false };
  if (opts.recover === "drop-fields" && isObject(data)) {
    const kept = dropBadFields(opts.schema, data);
    if (kept) return { value: kept, damaged: newer, repaired: true };
  }
  return fresh(true);
}

/** drop the top-level fields the schema rejects, a few rounds at most; undefined when the rest still does not fit */
export function dropBadFields<T>(schema: z.ZodType<T>, data: Record<string, unknown>): T | undefined {
  const kept: Record<string, unknown> = { ...data };
  for (let round = 0; round < 8; round++) {
    const r = schema.safeParse(kept);
    if (r.success) return r.data;
    const bad = new Set(r.error.issues.map((i) => String(i.path[0] ?? "")));
    if (bad.has("") || ![...bad].some((k) => k in kept)) return undefined;
    for (const k of bad) delete kept[k];
  }
  return undefined;
}

async function save<T>(opts: JsonFileOptions<T>, path: string, value: T, before: ReadResult<T>): Promise<T> {
  const checked = opts.schema.parse(value);
  await mkdir(dirname(path), { recursive: true });
  // a file we could not use as it was (or one a newer version wrote) is kept beside the new one, not written over
  if (before.damaged && existsSync(path)) await copyFile(path, `${path}.unreadable-${Date.now()}`);
  const body = opts.version !== undefined && isObject(checked) ? { schemaVersion: opts.version, ...checked } : checked;
  await writeAtomic(path, JSON.stringify(body, null, opts.indent ?? 2), opts.mode);
  return checked;
}

/**
 * The one way the app writes a file whole (seven hand-made versions before, some with a fixed
 * temporary name two writers would share, some leaving the temporary file behind on an error): a temporary file of
 * its own beside it, then a rename; on an error the temporary file is removed and the error passed on.
 * write through a temporary file and a rename, so a reader never sees half a file */
export async function writeAtomic(path: string, data: string | Uint8Array, mode?: number): Promise<void> {
  const tmp = `${path}.${nanoid(6)}.tmp`;
  try {
    await writeFile(tmp, data, mode === undefined ? undefined : { mode });
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true }); // the temporary file is ours; the error below is what the caller sees
    throw e;
  }
}

/**
 * Replace several files together, all of them or none (a project's project.json and history.json):
 * 1. every new content is written to a temporary file first: running out of space or a write error stops here, with
 *    nothing on disk changed and the temporary files removed;
 * 2. the current files are hard-linked aside (`keep`: to `<path>.bak`, kept as the previous good copy; otherwise to a
 *    temporary name removed at the end), then the new ones renamed into place in the order given;
 * 3. a rename that fails puts the ones already renamed back.
 * A crash between two renames can still leave the first new and the second old; order the files so that a reader can
 * tell (the store writes history.json first and drops undo steps newer than the project).
 */
export async function replaceTogether(files: ReadonlyArray<{ path: string; data: string; keep?: boolean }>): Promise<void> {
  const id = nanoid(6);
  const tmps = files.map((f) => `${f.path}.${id}.tmp`);
  try {
    for (const [k, f] of files.entries()) await writeFile(tmps[k]!, f.data);
  } catch (e) {
    await Promise.all(tmps.map((t) => rm(t, { force: true })));
    throw e;
  }
  const backups: Array<string | null> = [];
  for (const f of files) {
    const aside = f.keep ? `${f.path}.bak` : `${f.path}.${id}.old`;
    try {
      await rm(aside, { force: true });
      await link(f.path, aside);
      backups.push(aside);
    } catch {
      backups.push(null); // no current file (a new project), or not a file: nothing to put back
    }
  }
  let done = 0;
  try {
    for (const [k, f] of files.entries()) { await rename(tmps[k]!, f.path); done = k + 1; }
  } catch (e) {
    for (let k = 0; k < done; k++) {
      const aside = backups[k];
      // the previous content back in place (a kept .bak stays as it is: it is a copy)
      if (aside) await (files[k]!.keep ? copyFile(aside, files[k]!.path) : rename(aside, files[k]!.path)).catch(() => undefined);
    }
    await Promise.all(tmps.map((t) => rm(t, { force: true })));
    throw e;
  } finally {
    await Promise.all(files.map((f, k) => (!f.keep && backups[k] ? rm(backups[k]!, { force: true }) : undefined)));
  }
}

/** 20261116-153012: a file name that sorts by time and says when */
export const fileStamp = (d: Date = new Date()): string => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

/** an error from the file system in words the user can act on (the code stays for the log) */
export function diskErrorText(e: unknown): string {
  const code = (e as { code?: string } | null)?.code;
  if (code === "ENOSPC") return "磁盘空间不够了，清出一些空间后再试";
  if (code === "EACCES" || code === "EPERM") return "没有写入这个文件夹的权限";
  if (code === "EROFS") return "这个磁盘是只读的";
  if (code === "ENOENT") return "文件夹不见了（可能被移走或删掉了）";
  if (code === "EISDIR" || code === "ENOTEMPTY" || code === "ENOTDIR") return "要写的位置被一个文件夹占着";
  return e instanceof Error ? e.message : String(e);
}

/** writeAtomic for code that cannot wait (the task records, written while the server stops) */
export function writeAtomicSync(path: string, data: string | Uint8Array, mode?: number): void {
  const tmp = `${path}.${nanoid(6)}.tmp`;
  try {
    writeFileSync(tmp, data, mode === undefined ? undefined : { mode });
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true }); // our own temporary file; the error goes to the caller
    throw e;
  }
}

const isObject = (x: unknown): x is Record<string, unknown> => Boolean(x) && typeof x === "object" && !Array.isArray(x);
