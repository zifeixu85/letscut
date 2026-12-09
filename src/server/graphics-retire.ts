import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Project } from "../core/model.ts";
import { DATA_ROOT, PROJECTS_DIR } from "./config.ts";
import { diskSize, moveToTrash } from "./files.ts";

const GRAPHICS_DIR = join(DATA_ROOT, "graphics");
const WORKBENCHES_DIR = join(DATA_ROOT, "workbenches");

/** Files that can name a graphic: other projects' timelines and undo history, and workbench sessions (a 混剪台 session reuses its end card). */
export async function referrers(deleted?: string): Promise<string[]> {
  const projects = (await readdir(PROJECTS_DIR)).filter((id) => id !== deleted).flatMap((id) => [join(PROJECTS_DIR, id, "project.json"), join(PROJECTS_DIR, id, "history.json")]);
  const sessions = existsSync(WORKBENCHES_DIR) ? (await readdir(WORKBENCHES_DIR, { recursive: true })).filter((f) => f.endsWith(".json")).map((f) => join(WORKBENCHES_DIR, f)) : [];
  return [...projects, ...sessions].filter((f) => existsSync(f));
}

/**
 * Deleting a project takes the graphics only it used to the Trash too; returns the bytes moved. Two kinds stay:
 * `h_` folders are a cache any project may be about to use, and a graphic with a ProRes copy has one because of a
 * 剪映 draft, which points straight at that file.
 */
export async function retireGraphics(p: Project): Promise<number> {
  const mine = [...new Set(p.assets.map((a) => dirname(a.path)))].filter((dir) => dirname(dir) === GRAPHICS_DIR && basename(dir).startsWith("gfx_") && !existsSync(join(dir, "graphic.mov")));
  if (!mine.length) return 0;
  const named = new Set<string>();
  for (const file of await referrers(p.id)) {
    const text = await readFile(file, "utf8");
    for (const dir of mine) if (text.includes(basename(dir))) named.add(dir);
  }
  let freed = 0;
  for (const dir of mine.filter((d) => !named.has(d))) {
    freed += await diskSize(dir);
    await moveToTrash(dir);
  }
  return freed;
}
