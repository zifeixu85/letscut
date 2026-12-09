import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { isTalking, QUIET_WINDOW_S, type FilmKind } from "../../core/checkup/bed.ts";
import type { Project } from "../../core/model.ts";
import { PROJECT_DIRS, type ProjectDirs } from "../brand/store.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";
import { writeAtomic } from "../base/json-file.ts";

/** 背景声: which films are explainers, and the finished file's level every QUIET_WINDOW_S. */

const RATE = 8000;

/** Level (dBFS) of the whole mix every QUIET_WINDOW_S. */
export async function mixLevels(file: string, signal?: AbortSignal): Promise<number[]> {
  const dir = await mkdtemp(join(tmpdir(), "aicut-bed-"));
  try {
    const raw = join(dir, "a.f32");
    await run(FFMPEG, ["-y", "-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(RATE), "-f", "f32le", raw], { signal, nice: true });
    const b = await readFile(raw);
    const x = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.length & ~3)));
    const per = Math.round(RATE * QUIET_WINDOW_S);
    return Array.from({ length: Math.floor(x.length / per) }, (_, i) => {
      let s = 0;
      for (let k = i * per; k < (i + 1) * per; k++) s += x[k]! * x[k]!;
      return 10 * Math.log10(s / per + 1e-12);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const Declared = z.object({ film: z.enum(["explainer", "talking"]) });
const declaredFile = (dirs: ProjectDirs, id: string) => join(dirs.projectDir(id), "checkup.json");

/** The user said what kind of film this is (the AI passes it to check_video); kept with the project. */
export async function declareFilm(id: string, film: FilmKind, dirs: ProjectDirs = PROJECT_DIRS): Promise<boolean> {
  try {
    if (!existsSync(dirs.projectDir(id))) return false;
    await writeAtomic(declaredFile(dirs, id), `${JSON.stringify({ film })}\n`);
    return true;
  } catch {
    return false;
  }
}

async function declared(id: string, dirs: ProjectDirs): Promise<FilmKind | null> {
  try {
    const f = declaredFile(dirs, id);
    return existsSync(f) ? Declared.parse(JSON.parse(await readFile(f, "utf8"))).film : null;
  } catch {
    return null;
  }
}

/** Made in 分镜台 (its boards name the project they make). */
async function fromStoryboard(id: string): Promise<boolean> {
  try {
    const { BoardStore } = await import("../storyboard/store.ts");
    return Boolean(await new BoardStore().byProject(id));
  } catch {
    return false;
  }
}

/**
 * What kind of film this is, for the 背景声 check: what the user said; else a talking-head video by its footage; else an
 * explainer when 分镜台 made it; else not known (null: not checked).
 */
export async function filmKind(p: Project, dirs: ProjectDirs = PROJECT_DIRS): Promise<FilmKind | null> {
  const said = await declared(p.id, dirs).catch(() => null);
  if (said) return said;
  if (isTalking(p)) return "talking";
  return (await fromStoryboard(p.id)) ? "explainer" : null;
}
