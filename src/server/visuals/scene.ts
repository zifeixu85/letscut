import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { nanoid } from "nanoid";
import type { Project } from "../../core/model.ts";
import { busyGrid, type BusyGrid } from "../../core/visuals/scene.ts";
import { CACHE_DIR } from "../config.ts";
import { timelineFrames } from "../graphics.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";

/** Pixel check of the original picture: how busy each part of the frame is at given times. */

const W = 96;
const H = 54;

/** The project without packaging (what the video itself shows). */
export const rawPicture = (p: Project): Project => ({ ...p, tracks: p.tracks.filter((t) => !t.id.startsWith("trk_pkg_")) });

async function grayOf(jpeg: Buffer): Promise<Uint8Array> {
  const dir = join(CACHE_DIR, "looks");
  await mkdir(dir, { recursive: true });
  const id = nanoid(8);
  const src = join(dir, `${id}.jpg`);
  const out = join(dir, `${id}.gray`);
  try {
    await writeFile(src, jpeg);
    await run(FFMPEG, ["-y", "-v", "error", "-i", src, "-vf", `scale=${W}:${H}:flags=area,format=gray`, "-f", "rawvideo", out]);
    return new Uint8Array(await readFile(out));
  } finally {
    await rm(src, { force: true });
    await rm(out, { force: true });
  }
}

/** Busy grids of the original picture at timeline times (seconds), with the frames themselves. */
export async function pictureAt(p: Project, times: number[]): Promise<Array<{ time: number; grid: BusyGrid; jpeg: Buffer }>> {
  const frames = await timelineFrames(rawPicture(p), times);
  const out: Array<{ time: number; grid: BusyGrid; jpeg: Buffer }> = [];
  for (const f of frames) {
    if (!f.data) continue;
    const jpeg = Buffer.from(f.data, "base64");
    const gray = await grayOf(jpeg);
    if (gray.length < W * H) continue;
    out.push({ time: f.time, grid: busyGrid(gray, W, H), jpeg });
  }
  return out;
}

const cache = new Map<string, Promise<BusyGrid | undefined>>();

/** Busy grid of the original picture at one moment (cached per project version and second). */
export function busyNear(p: Project, seconds: number): Promise<BusyGrid | undefined> {
  const key = `${p.id}|${p.version}|${Math.round(seconds)}|${p.settings.width}x${p.settings.height}`;
  let hit = cache.get(key);
  if (!hit) {
    hit = pictureAt(p, [Math.max(0, seconds)]).then((r) => r[0]?.grid).catch(() => undefined);
    cache.set(key, hit);
    if (cache.size > 200) cache.delete(cache.keys().next().value!);
  }
  return hit;
}
