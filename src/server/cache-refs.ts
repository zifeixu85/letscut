import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { inside } from "./base/paths.ts";
import { decodeHistory } from "./history-file.ts";
import { parseProject } from "./store-files.ts";

/**
 * Which projects use files kept in the cache folder (server-base.md 10.4 and 九): the cache is meant
 * to hold only what can be made again, but enhanced audio (cache/enhanced), talking-head results (cache/talking, paid)
 * and voiceovers (cache/voice) are put into projects from there. Until they live elsewhere, nothing in the cache may be
 * cleaned. Read only: project.json and every undo snapshot (undo could bring an asset back) are read, nothing is written,
 * nothing is moved aside.
 */

export interface CacheRef {
  projectId: string;
  projectName: string;
  /** cache/<folder>/…: enhanced, talking, voice, … */
  folder: string;
  path: string;
  /** where in the project, e.g. assets[3].path */
  at: string;
  /** only an undo step uses it, not the project as it is now */
  historyOnly: boolean;
  exists: boolean;
}

/** every string under `root` in a JSON value, with where it is */
function* stringsUnder(value: unknown, root: string, at = ""): Generator<{ at: string; path: string }> {
  if (typeof value === "string") {
    if (inside(root, value)) yield { at, path: value };
  } else if (Array.isArray(value)) {
    for (const [k, v] of value.entries()) yield* stringsUnder(v, root, `${at}[${k}]`);
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) yield* stringsUnder(v, root, at ? `${at}.${k}` : k);
  }
}

async function snapshots(dir: string, written: unknown, id: string): Promise<unknown[]> {
  const file = join(dir, "history.json");
  if (!existsSync(file)) return [];
  try {
    const decoded = decodeHistory(JSON.parse(await readFile(file, "utf8")), written, id);
    return decoded.undo.map((t) => t.before);
  } catch {
    return []; // a history that cannot be read is not looked into here (the store sets it aside when it opens)
  }
}

/** The project files under `projectsDir` that point into `cacheDir`, project by project. */
export async function cacheReferences(projectsDir: string, cacheDir: string): Promise<CacheRef[]> {
  const root = cacheDir;
  const out: CacheRef[] = [];
  const names = existsSync(projectsDir) ? await readdir(projectsDir) : [];
  for (const id of names) {
    const dir = join(projectsDir, id);
    const file = join(dir, "project.json");
    if (!existsSync(file)) continue;
    const read = parseProject(await readFile(file, "utf8").catch(() => ""));
    if (!read.ok) continue;
    const seen = new Set<string>();
    const add = (path: string, at: string, historyOnly: boolean) => {
      if (seen.has(path)) return;
      seen.add(path);
      out.push({ projectId: id, projectName: read.project.name, folder: relative(root, path).split(sep)[0] ?? "", path, at, historyOnly, exists: existsSync(path) });
    };
    for (const s of stringsUnder(read.written, root)) add(s.path, s.at, false);
    for (const snap of await snapshots(dir, read.written, read.project.id)) for (const s of stringsUnder(snap, root)) add(s.path, s.at, true);
  }
  return out;
}
