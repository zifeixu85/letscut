import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { nanoid } from "nanoid";
import type { Envelope } from "../../core/checkup/balance.ts";
import type { Project } from "../../core/model.ts";
import { CACHE_DIR } from "../config.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";
import { writeAtomic } from "../base/json-file.ts";

/** A file's level over time, read once and kept: the timeline's cuts and volumes are worked out from it afterwards. */

const DIR = join(CACHE_DIR, "checkup");
const RATE = 8000;
const STEP = 250_000;

/** Root mean square of each stretch of `per` samples. */
export function levels(samples: Float32Array, per: number): number[] {
  return Array.from({ length: Math.floor(samples.length / per) }, (_, i) => {
    let sum = 0;
    for (let k = i * per; k < (i + 1) * per; k++) sum += samples[k]! * samples[k]!;
    return Math.round(Math.sqrt(sum / per) * 1e5) / 1e5;
  });
}

async function envelopeOf(path: string, signal?: AbortSignal): Promise<Envelope> {
  const info = await stat(path);
  const key = createHash("sha1").update(JSON.stringify([path, info.size, info.mtimeMs, RATE, STEP])).digest("hex").slice(0, 16);
  const file = join(DIR, `level-${key}.json`);
  if (existsSync(file)) return JSON.parse(await readFile(file, "utf8")) as Envelope;
  await mkdir(DIR, { recursive: true });
  const raw = join(DIR, `${key}.${nanoid(5)}.f32`);
  try {
    await run(FFMPEG, ["-y", "-v", "error", "-i", path, "-vn", "-ac", "1", "-ar", String(RATE), "-f", "f32le", raw], { signal, nice: true });
    const buf = await readFile(raw);
    const samples = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + (buf.length & ~3)));
    const env: Envelope = { step: STEP, rms: levels(samples, (RATE * STEP) / 1e6) };
    await writeAtomic(file, JSON.stringify(env));
    return env;
  } finally {
    await rm(raw, { force: true });
  }
}

/** Levels of every file heard in the project that is on disk, by asset id. */
export async function soundLevels(p: Project, signal?: AbortSignal): Promise<Map<string, Envelope>> {
  const used = new Set(p.tracks.filter((t) => t.kind === "video" || t.kind === "voice" || t.kind === "music").flatMap((t) => t.clips.map((c) => c.assetId)));
  const heard = p.assets.filter((a) => used.has(a.id) && (a.kind === "audio" || (a.kind === "video" && a.hasAudio)) && existsSync(a.path));
  const out = new Map<string, Envelope>();
  for (const a of heard) out.set(a.id, await envelopeOf(a.path, signal));
  return out;
}
