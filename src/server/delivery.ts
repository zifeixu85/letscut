import { constants, existsSync, statSync } from "node:fs";
import { copyFile, link, lstat, mkdir, open, readdir, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";
import { nanoid } from "nanoid";
import { BUNDLED } from "./config.ts";
import { readSettings } from "./services.ts";
import { ensureRoom, sameDisk } from "./base/disk.ts";
import { userText } from "./base/app-error.ts";
import { serverLang, wordsOf } from "./base/words.ts";
import type { Msg } from "../core/tasks.ts";
import { diskSize } from "./files.ts";

/**
 * Where finished videos are handed to the user: the export folder from the settings, by default the Downloads
 * folder (Mac and Windows alike; the Desktop or the home folder when there is none). The app keeps rendering
 * and checking in its own exports folder; the finished file is then placed in the export folder as an APFS
 * clone on a Mac (instant, no extra disk space until one copy changes; a plain copy elsewhere).
 */

export function defaultExportDir(home?: string): string {
  // tests only (tests/arch-setup-all.ts): the default is a temp folder, so a test whose chosen folder is missing
  // never falls back to the user's real Downloads (2026-11-13: one did, and left a file there). The app never sets this.
  const forTests = process.env.AICUT_DEFAULT_EXPORT_DIR;
  // like the Keychain switch (process.ts): a packaged app ignores it
  if (home === undefined && forTests && !BUNDLED) return forTests;
  const base = home ?? homedir();
  for (const dir of [join(base, "Downloads"), join(base, "Desktop")]) if (existsSync(dir)) return dir;
  return base;
}

const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** The folder in use: the chosen one when it still exists, else the default. */
export async function exportFolder(): Promise<{ path: string; isDefault: boolean; missing?: string }> {
  const chosen = (await readSettings()).exportDir;
  if (chosen && isDir(chosen)) return { path: chosen, isDefault: false };
  return { path: defaultExportDir(), isDefault: true, ...(chosen ? { missing: chosen } : {}) };
}

/** `name` in `dir`, or `name (2)`, `name (3)`… when taken (never overwrites the user's files). */
export function freeName(dir: string, name: string, taken: (p: string) => boolean = existsSync): string {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 1; ; i++) {
    const candidate = join(dir, i === 1 ? name : `${stem} (${i})${ext}`);
    if (!taken(candidate)) return candidate;
  }
}

/**
 * A copy is made under a hidden name beside where it goes (`.<name>.aicut-<process id>-<6>.part`) and only then given
 * its name, so the user's folder never holds half a video under a real name, not even when the app closes during the
 * copy. A folder's hidden copy holds a marker file (MARK) from the moment it is made.
 *
 * Such a half copy left by a closed app is cleared, and only then, when the same name is delivered to the same folder
 * again: its name is exactly of that shape for exactly that name, the process that made it is gone (one still running
 * may be copying right now), and a folder also holds the marker. Nothing else in the user's folder is ever touched,
 * and each removal is logged with its path.
 */
const PART_ID = 6;
const MARK = ".aicut-part";
const partOf = (dir: string, name: string) => join(dir, `.${name}.aicut-${process.pid}-${nanoid(PART_ID)}.part`);
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** whether a process is still there (one of another user's counts as there) */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** our own half copies of exactly `name` in `dir`, left by a process that is gone (see above) */
async function clearLeftovers(dir: string, name: string, folder: boolean): Promise<void> {
  const ours = new RegExp(`^\\.${escape(name)}\\.aicut-(\\d+)-[A-Za-z0-9_-]{${PART_ID}}\\.part$`);
  // the folder was just made or checked: one that cannot be listed has nothing of ours to clear
  const names = await readdir(dir).catch(() => [] as string[]);
  for (const f of names) {
    const m = ours.exec(f);
    if (!m || running(Number(m[1]))) continue;
    const path = join(dir, f);
    const st = await lstat(path).catch(() => null); // gone meanwhile: nothing to clear
    if (!st || (folder ? !st.isDirectory() || !existsSync(join(path, MARK)) : !st.isFile())) continue;
    await rm(path, { recursive: folder, force: true });
    process.stdout.write(`[交付] 清掉上次没拷完的${folder ? "文件夹" : "文件"}：${path}\n`);
  }
}

/**
 * Give a finished copy its name: 「name」, or 「name (2)」… when taken. The name is taken first and the copy put under
 * it after, so nothing of anyone else's is ever replaced, not even something that appears under that name right then:
 * - a file is linked to its name (a link fails when the name is taken: the next one is tried);
 * - a folder: an empty folder is made under the name first (fails when taken), then the copy is renamed onto it, so
 *   what that rename replaces is the empty folder just made;
 * - a file on a disk without hard links (exFAT…): an empty file is made under the name exclusively first, then the
 *   copy renamed onto it.
 * Two deliveries of one name at once: one gets it, the other the next one. The app closing between taking the name and
 * the rename leaves that empty folder or empty file under the name (the hidden copy is cleared by the rule above);
 * a rename that fails gives the name back.
 */
async function place(part: string, dir: string, name: string, folder: boolean): Promise<string> {
  for (;;) {
    const out = freeName(dir, name);
    if (folder) {
      if (!(await claim(out, true))) continue;
      await onto(part, out, true);
      return out;
    }
    try {
      await link(part, out);
      // if removing the hidden name fails here, a hidden hard link stays in the folder (whole, the same data as the
      // file just named): it is cleared by the rule above the next time this name is delivered
      await rm(part, { force: true });
      return out;
    } catch (e) {
      const code = errCode(e);
      if (code === "EEXIST") continue;
      // a disk without hard links (exFAT…): take the name with an empty file, then rename onto it
      if (code !== "EPERM" && code !== "ENOTSUP" && code !== "EOPNOTSUPP") throw e;
      if (!(await claim(out, false))) continue;
      await onto(part, out, false);
      return out;
    }
  }
}

const errCode = (e: unknown) => (e as NodeJS.ErrnoException).code;

/** Take `out` for this copy: an empty folder, or an empty file made exclusively. False when the name is taken. */
async function claim(out: string, folder: boolean): Promise<boolean> {
  try {
    if (folder) await mkdir(out);
    else await (await open(out, "wx")).close();
    return true;
  } catch (e) {
    if (errCode(e) === "EEXIST") return false;
    throw e;
  }
}

/** Put the copy onto the name just taken; when that fails, give the name back while it is still our empty claim. */
async function onto(part: string, out: string, folder: boolean): Promise<void> {
  try {
    await rename(part, out);
  } catch (e) {
    if (folder) await rmdir(out).catch(() => {}); // rmdir removes only an empty folder: one with something in it is not ours to remove
    else if ((await stat(out).catch(() => null))?.size === 0) await rm(out, { force: true }); // gone or not empty: left as it is
    throw e;
  }
}

/** where a result is now; `error` (and the same as table words, `errorMsg`) when it stayed where it was made */
export interface Delivered { path: string; error?: string; errorMsg?: Msg }

function notDelivered(path: string, folder: string, e: unknown): Delivered {
  const errorMsg: Msg = { key: "errors.deliverFailed", params: { folder, reason: userText(e) } };
  return { path, error: wordsOf(serverLang(), errorMsg.key, errorMsg.params), errorMsg };
}

/**
 * Put a finished export into the export folder; returns where it is now. When that fails (folder gone, no
 * permission, disk full) the file stays where it was rendered and that path is returned with the reason; the half
 * copy is removed and nothing in the folder is changed.
 */
export async function deliverExport(file: string): Promise<Delivered> {
  const { path: dir } = await exportFolder();
  const name = basename(file);
  let part: string | null = null;
  try {
    await mkdir(dir, { recursive: true });
    // a clone on the same disk takes no room; on another disk (an external drive) the whole file does
    if (!(await sameDisk(file, dir))) await ensureRoom(dir, await diskSize(file), "放进导出文件夹");
    await clearLeftovers(dir, name, false);
    part = partOf(dir, name);
    await copyFile(file, part, constants.COPYFILE_FICLONE);
    return { path: await place(part, dir, name, false) };
  } catch (e) {
    if (part) await rm(part, { force: true }).catch(() => {}); // only our own half copy; the error is what we report
    return notDelivered(file, dir, e);
  }
}

async function cloneTree(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const e of await readdir(from, { withFileTypes: true })) {
    if (e.isDirectory()) await cloneTree(join(from, e.name), join(to, e.name));
    else if (e.isFile()) await copyFile(join(from, e.name), join(to, e.name), constants.COPYFILE_FICLONE);
  }
}

/**
 * The same for a folder of results (a batch of clips, every language of a video): placed in the export folder
 * under its own name, or 「name (2)」 when taken, once every file is in it. Workbenches call this once their batch is
 * finished.
 */
export async function deliverFolder(dir: string): Promise<Delivered> {
  const { path: target } = await exportFolder();
  const name = basename(dir);
  let part: string | null = null;
  try {
    await mkdir(target, { recursive: true });
    if (!(await sameDisk(dir, target))) await ensureRoom(target, await diskSize(dir), "放进导出文件夹");
    await clearLeftovers(target, name, true);
    part = partOf(target, name);
    // the marker first: a half folder is only ever cleared with it inside
    await mkdir(part);
    await writeFile(join(part, MARK), `${process.pid} ${new Date().toISOString()}\n`); // a marker, never read back: plain text
    await cloneTree(dir, part);
    // the delivered folder holds only the results
    await rm(join(part, MARK), { force: true });
    return { path: await place(part, target, name, true) };
  } catch (e) {
    if (part) await rm(part, { recursive: true, force: true }).catch(() => {}); // only our own half copy; the error is what we report
    return notDelivered(dir, target, e);
  }
}
