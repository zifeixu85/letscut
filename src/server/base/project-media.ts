import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { copyFile, link, mkdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, extname, join, relative } from "node:path";
import { nanoid } from "nanoid";
import { CACHE_DIR } from "../config.ts";
import { ensureRoom, sameDisk } from "./disk.ts";
import { inside } from "./paths.ts";

/**
 * A generated file a project uses lives in the project's own folder (server-base.md 10.5): the cache
 * is for what can be made again, and enhanced audio and talking-head videos (paid) were put into projects straight
 * from there, so cleaning the cache would have taken them out of the projects.
 *
 * keepForProject puts a file into `<project>/media/`: a file from the cache keeps its place below the cache folder
 * (cache/enhanced/<key>/x.mp4 → media/enhanced/<key>/x.mp4), anything else goes to media/<kind>/<name>. On the same disk
 * it is a hard link (no room taken; the cache keeps its copy for reuse and may later be cleaned); on another disk a copy
 * (room checked first, written under a temporary name). Asking again for the same file gives the same path; a different
 * file under a name already taken gets a numbered name. Deleting the project takes the folder along.
 */

/** what kind of generated file: names the folder for a file that is not from the cache */
export type MediaKind = "enhanced" | "talking" | "voice" | (string & {});

async function sameContent(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([stat(a), stat(b)]);
  if (x.ino === y.ino && x.dev === y.dev) return true;
  if (x.size !== y.size) return false;
  const sum = (f: string) => new Promise<string>((done, fail) => {
    const h = createHash("sha1");
    createReadStream(f).on("data", (c) => h.update(c)).on("end", () => done(h.digest("hex"))).on("error", fail);
  });
  return (await sum(a)) === (await sum(b));
}

/** where `file` goes in the project (before a name already taken is numbered) */
export function mediaPath(file: string, projectDir: string, kind: MediaKind, cacheDir = CACHE_DIR): string {
  return inside(cacheDir, file) ? join(projectDir, "media", relative(cacheDir, file)) : join(projectDir, "media", kind, basename(file));
}

/** Keep `file` in the project's own folder; returns the path the project should use. */
export async function keepForProject(file: string, projectDir: string, kind: MediaKind, cacheDir = CACHE_DIR): Promise<string> {
  if (inside(projectDir, file)) return file;
  const first = mediaPath(file, projectDir, kind, cacheDir);
  let dest = first;
  for (let n = 2; existsSync(dest); n++) {
    if (await sameContent(file, dest)) return dest;
    dest = join(dirname(first), `${basename(first, extname(first))}-${n}${extname(first)}`);
  }
  await mkdir(dirname(dest), { recursive: true });
  if (await sameDisk(file, dirname(dest))) {
    await link(file, dest);
    return dest;
  }
  await ensureRoom(dirname(dest), (await stat(file)).size, "把生成的文件收进项目");
  const tmp = `${dest}.${nanoid(6)}.part`;
  try {
    await copyFile(file, tmp);
    await rename(tmp, dest);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
  return dest;
}
