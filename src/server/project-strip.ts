import { existsSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { projectDuration, type Project } from "../core/model.ts";
import { DATA_ROOT } from "./config.ts";
import { timelineFrames } from "./graphics.ts";
import { FFMPEG } from "./media.ts";
import { run } from "./process.ts";
import type { ProjectStore } from "./store.ts";

/**
 * Pictures of the edited video for the home page: a poster and a filmstrip sampled across the whole timeline,
 * composited like the export (captions are not drawn), so hovering a project card shows what the video looks
 * like at that moment. Cached per project version; a strip of 24 frames takes about 2 s.
 */

export const STRIP_FRAMES = 24;
const STRIP_H = 120;
const DIR = join(DATA_ROOT, "cache", "strips");

const inflight = new Map<string, Promise<string | null>>();
/** One job at a time per kind (the home page asks for every card at once); posters never wait behind strips. */
function lane() {
  let queue: Promise<unknown> = Promise.resolve();
  return <T>(job: () => Promise<T>): Promise<T> => {
    const next = queue.then(job, job);
    queue = next.catch(() => {});
    return next;
  };
}
const lanes = { strip: lane(), poster: lane() };

/** Sample times (seconds), one in the middle of each of `n` equal parts of the video. */
export function stripTimes(durationUs: number, n = STRIP_FRAMES): number[] {
  const s = durationUs / 1e6;
  return Array.from({ length: n }, (_, i) => Math.round((((i + 0.5) * s) / n) * 1000) / 1000);
}

/** The poster moment: a fifth in (openings are often a fade from black), never past the middle. */
export const posterTime = (durationUs: number): number => Math.round(Math.min(durationUs * 0.2, durationUs / 2) / 1000) / 1000;

async function build(key: string, kind: "strip" | "poster", p: Project, make: (out: string) => Promise<void>): Promise<string> {
  const out = join(DIR, `${p.id}-${kind}-${key}.jpg`);
  if (existsSync(out)) return out;
  await mkdir(DIR, { recursive: true });
  await make(out);
  // older versions of this picture are no longer needed
  for (const f of await readdir(DIR)) if (f.startsWith(`${p.id}-${kind}-`) && !f.endsWith(`-${key}.jpg`)) await rm(join(DIR, f), { force: true });
  return out;
}

async function framesToFiles(p: Project, times: number[], dir: string): Promise<string[]> {
  const frames = await timelineFrames(p, times);
  const files: string[] = [];
  for (const [i, f] of frames.entries()) {
    const file = join(dir, `f${String(i).padStart(2, "0")}.jpg`);
    if (f.data) await writeFile(file, Buffer.from(f.data, "base64"));
    else await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", `color=c=black:s=${p.settings.width >= p.settings.height ? "640x360" : "400x712"}`, "-frames:v", "1", file]);
    files.push(file);
  }
  return files;
}

function once(id: string, kind: "strip" | "poster", p: Project, job: () => Promise<string>): Promise<string | null> {
  const key = `${id}|${kind}|${p.version}`;
  let pending = inflight.get(key);
  if (!pending) {
    pending = lanes[kind](job).finally(() => inflight.delete(key));
    inflight.set(key, pending);
  }
  return pending;
}

/** Filmstrip of the whole video (STRIP_FRAMES frames side by side, STRIP_H px tall); null for an empty timeline. */
export async function projectStrip(store: ProjectStore, projectId: string): Promise<string | null> {
  const p = await store.get(projectId);
  const duration = projectDuration(p);
  if (duration <= 0) return null;
  return once(projectId, "strip", p, () => build(String(p.version), "strip", p, async (out) => {
    const tmp = `${out}.frames`;
    await mkdir(tmp, { recursive: true });
    try {
      const files = await framesToFiles(p, stripTimes(duration), tmp);
      const inputs = files.flatMap((f) => ["-i", f]);
      const scaled = files.map((_, i) => `[${i}:v]scale=-2:${STRIP_H},setsar=1[s${i}]`).join(";");
      await run(FFMPEG, ["-y", "-v", "error", ...inputs, "-filter_complex", `${scaled};${files.map((_, i) => `[s${i}]`).join("")}hstack=inputs=${files.length}[o]`, "-map", "[o]", "-frames:v", "1", "-q:v", "5", out]);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }));
}

/** One picture of the video for its card; null for an empty timeline. */
export async function projectPoster(store: ProjectStore, projectId: string): Promise<string | null> {
  const p = await store.get(projectId);
  const duration = projectDuration(p);
  if (duration <= 0) return null;
  return once(projectId, "poster", p, () => build(String(p.version), "poster", p, async (out) => {
    const [f] = await timelineFrames(p, [posterTime(duration)]);
    if (f?.data) await writeFile(out, Buffer.from(f.data, "base64"));
    else await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=640x360", "-frames:v", "1", out]);
  }));
}
