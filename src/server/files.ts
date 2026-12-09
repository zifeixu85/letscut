import { PRODUCT } from "../core/product.ts";
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, rename } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { basename, join } from "node:path";
import { BUNDLED } from "./config.ts";
import { run } from "./process.ts";
import { recycleOnWindows } from "./base/os.ts";

/** Total size of a file or folder in bytes (symlinks are not followed). */
export async function diskSize(path: string): Promise<number> {
  const s = await lstat(path).catch(() => null);
  if (!s) return 0;
  if (!s.isDirectory()) return s.size;
  let total = 0;
  for (const e of await readdir(path)) total += await diskSize(join(path, e));
  return total;
}

/**
 * The user's Trash. Tests (tests/arch-setup-all.ts sets AICUT_TEST_TRASH) never use the real one: while HOME is still
 * the user's own home, a test's deletions go to its temp folder; a test that points HOME elsewhere keeps that home's
 * .Trash. A packaged app ignores the switch.
 */
function trashDir(): string {
  const forTests = process.env.AICUT_TEST_TRASH;
  if (forTests && !BUNDLED && homedir() === userInfo().homedir) return forTests;
  return join(homedir(), ".Trash");
}

/**
 * Move a file or folder to the user's Trash (recoverable from Finder) instead of deleting it.
 * Same-volume rename keeps it instant; names are de-duplicated like Finder does. `as`: the name it gets in the Trash
 * (a folder set aside under a hidden name still shows there as what it was; Finder's own way keeps the name it has).
 */
export async function moveToTrash(path: string, as?: string): Promise<string | null> {
  if (!existsSync(path)) return null;
  const trash = trashDir();
  // Windows: the Recycle Bin (it keeps the item's own name; `as` has no place there). Tests keep their own folder above
  if (process.platform === "win32" && trash === join(homedir(), ".Trash")) {
    if ((await recycleOnWindows(path)) && !existsSync(path)) return null;
    throw new Error("无法移到回收站，请在资源管理器里手动删除");
  }
  // only a plain name: one with a slash, "." / "..", or nothing falls back to the item's own name
  const base = as && !/[/\\]/.test(as) && as !== "." && as !== ".." ? as : basename(path);
  let target = join(trash, base);
  for (let n = 2; existsSync(target); n++) target = join(trash, `${base} ${n}`);
  try {
    await mkdir(trash, { recursive: true });
    await rename(path, target);
    return target;
  } catch (e) {
    // a test's own Trash: Finder would use the real one, so say what went wrong instead
    if (trash !== join(homedir(), ".Trash")) throw e;
    // privacy protection or another volume: let Finder do it (it also enables "Put Back")
    const script = `tell application "Finder" to delete (POSIX file ${JSON.stringify(path)} as alias)`;
    const ok = await run("osascript", ["-e", script], { check: false }).then((r) => r.code === 0, () => false);
    if (!ok || existsSync(path)) throw new Error(`无法移到废纸篓，请在 Finder 中手动删除，或在「系统设置 → 隐私与安全性」允许 ${PRODUCT.name} 访问文件`);
    return null;
  }
}
