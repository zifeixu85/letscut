import { existsSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * Is `file` inside the folder `dir` (below it, not the folder itself)? Both are made tidy first (resolve: `..`, `//`,
 * a trailing `/`), and the answer is by folder, not by text: `…/web-s2/x` is not inside `…/web` (2026-11-13, the
 * page server compared `startsWith(WEB_DIST)` and would hand out a sibling folder's files).
 *
 * Symbolic links are not followed: where a link inside could point outside (folders the user picks), compare the
 * realpath of both instead.
 */
export function inside(dir: string, file: string): boolean {
  const rel = relative(resolve(dir), resolve(file));
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * The first of `names` that exists in `folder`, only when `folder` is inside `root`: the folder is checked before the
 * disk is touched, so a path from a request outside it (on Windows a `\\host\share`, which the server would connect
 * to) is never even looked at. null when it is outside or none is there.
 */
export function fileInside(root: string, folder: string, names: string[], exists: (path: string) => boolean = existsSync): string | null {
  if (!inside(root, folder)) return null;
  return names.map((n) => join(folder, n)).find((p) => exists(p)) ?? null;
}
