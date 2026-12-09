import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { nanoid } from "nanoid";
import { US, clipEnd, type Asset, type Project } from "../../core/model.ts";
import { normalizeText } from "../../core/parity/text.ts";
import { asrAvailable, transcribe } from "../asr.ts";
import { CACHE_DIR } from "../config.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";

/**
 * Voice leak check: the bed under the narration (music and effects, without the voice) is mixed alone, brought
 * up to speech loudness and run through speech recognition. Recognised text is not a failure by itself (the
 * recogniser invents words over music); a leak is a recognised run of the script, i.e. real narration
 * hiding in the bed — what happened once when a filter graph mixed the voice into the music.
 */

const DIR = join(CACHE_DIR, "parity");

/** The project's music and effects tracks mixed alone (as in the export, without ducking), loud. */
export async function backgroundStem(p: Project): Promise<string | null> {
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const clips = p.tracks.filter((t) => (t.kind === "music" || t.kind === "sfx") && !t.muted).flatMap((t) => t.clips)
    .filter((c) => c.assetId && c.volume > 0 && assets.get(c.assetId)?.kind !== "image" && existsSync(assets.get(c.assetId)!.path));
  if (!clips.length) return null;
  const s = (us: number) => (us / US).toFixed(3);
  const key = createHash("sha1").update(JSON.stringify(clips.map((c) => [assets.get(c.assetId!)!.path, c.start, c.in, c.duration, c.volume, c.fadeIn, c.fadeOut]))).digest("hex").slice(0, 16);
  const out = join(DIR, `bed-${key}.wav`);
  if (existsSync(out)) return out;
  await mkdir(DIR, { recursive: true });
  const args = ["-y", "-v", "error"];
  const parts: string[] = [];
  clips.forEach((c, i) => {
    args.push("-ss", s(c.in), "-t", s(c.duration * c.speed), "-i", assets.get(c.assetId!)!.path);
    parts.push(`[${i}:a]asetpts=PTS-STARTPTS,volume=${c.volume},aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:${s(c.duration)}${c.fadeIn ? `,afade=t=in:st=0:d=${s(c.fadeIn)}` : ""}${c.fadeOut ? `,afade=t=out:st=${s(Math.max(0, c.duration - c.fadeOut))}:d=${s(c.fadeOut)}` : ""},adelay=${Math.round(c.start / 1000)}:all=1[a${i}]`);
  });
  const end = Math.max(...clips.map(clipEnd));
  const mix = `${parts.join(";")};${clips.map((_c, i) => `[a${i}]`).join("")}amix=inputs=${clips.length}:normalize=0:dropout_transition=0,atrim=0:${s(end)},loudnorm=I=-16:TP=-1.5:LRA=11[out]`;
  const tmp = `${out}.${nanoid(5)}.wav`;
  try {
    await run(FFMPEG, [...args, "-filter_complex", mix, "-map", "[out]", "-ar", "48000", tmp], { nice: true });
    await rename(tmp, out);
  } finally {
    await rm(tmp, { force: true });
  }
  return out;
}

export interface LeakResult { ok: boolean; available: boolean; heard: string; matches: string[]; note?: string }

/** Runs of at least `min` script characters found in the recognised text. */
export function scriptRunsIn(heard: string, script: string, min = 8): string[] {
  const h = normalizeText(heard);
  const s = normalizeText(script);
  const found = new Set<string>();
  for (let i = 0; i + min <= h.length; i++) {
    const piece = h.slice(i, i + min);
    if (s.includes(piece)) {
      let k = i + min;
      while (k < h.length && s.includes(h.slice(i, k + 1))) k++;
      found.add(h.slice(i, k));
      i = k - 1;
    }
  }
  return [...found];
}

/** Recognise the bed and look for the script in it. */
export async function voiceLeak(bed: string, script: string, seconds: number): Promise<LeakResult> {
  const avail = asrAvailable();
  if (!avail.ok) return { ok: true, available: false, heard: "", matches: [], note: avail.reason };
  const asset: Asset = { id: "bed", kind: "audio", name: "背景声", path: bed, duration: Math.round(seconds * US), hasAudio: true, role: "music", tags: [] };
  const words = await transcribe(asset);
  const heard = words.map((w) => w.text).join("");
  const matches = scriptRunsIn(heard, script);
  return { ok: matches.length === 0, available: true, heard, matches };
}
