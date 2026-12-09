import { readFile } from "node:fs/promises";
import { z } from "zod";
import { ENVELOPE_HOP_US, ENVELOPE_WIN_US, measureEnvelope, type Envelope } from "../core/cut-points.ts";
import type { Asset } from "../core/model.ts";
import { jsonFile } from "./base/json-file.ts";
import { speechWav } from "./media.ts";

/**
 * A sound's loudness envelope (src/core/cut-points.ts), measured once per file. It is computed from the 16 kHz mono
 * copy that recognition already makes, and kept next to it in the cache: that folder's key holds the file's path,
 * size and modification time, so an edited source gets a fresh envelope. Nothing goes into the project file.
 *
 * Stored as one signed byte per 5 ms frame (whole dB): an hour is about 0.7 MB.
 */
const Stored = z.object({
  v: z.literal(1),
  hop: z.number(),
  win: z.number(),
  floor: z.number(),
  split: z.number(),
  /** base64 of an Int8Array of whole dB */
  db: z.string(),
});
type Stored = z.infer<typeof Stored>;
/** kept beside its WAV, named after it */
const cacheFile = (wav: string) => jsonFile<Stored | null>({ path: `${wav}.envelope-v1.json`, schema: Stored.nullable(), fallback: () => null, indent: 0 });
const inflight = new Map<string, Promise<Envelope | null>>();

/** The samples (−1…1) and rate of a 16-bit PCM WAV; null when it is not one. */
export function wavSamples(buf: Buffer): { samples: Float32Array; rate: number } | null {
  if (buf.length < 12 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") return null;
  let rate = 0;
  let channels = 1;
  let bits = 0;
  for (let at = 12; at + 8 <= buf.length;) {
    const id = buf.toString("ascii", at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    const body = at + 8;
    if (id === "fmt ") {
      channels = buf.readUInt16LE(body + 2);
      rate = buf.readUInt32LE(body + 4);
      bits = buf.readUInt16LE(body + 14);
    } else if (id === "data") {
      if (bits !== 16 || !rate) return null;
      const end = Math.min(buf.length, body + size);
      const frames = Math.floor((end - body) / (2 * channels));
      const samples = new Float32Array(frames);
      // mixed down to mono when there is more than one channel
      for (let i = 0; i < frames; i++) {
        let sum = 0;
        for (let ch = 0; ch < channels; ch++) sum += buf.readInt16LE(body + 2 * (i * channels + ch));
        samples[i] = sum / channels / 32768;
      }
      return { samples, rate };
    }
    at = body + size + (size % 2);
  }
  return null;
}

function encode(env: Envelope): Stored {
  const bytes = Int8Array.from(Array.from(env.db, (v) => Math.max(-128, Math.min(127, Math.round(v)))));
  return { v: 1, hop: env.hop, win: env.win, floor: env.floor, split: env.split, db: Buffer.from(bytes.buffer).toString("base64") };
}

function decode(s: Stored): Envelope | null {
  if (s.v !== 1 || s.hop !== ENVELOPE_HOP_US || s.win !== ENVELOPE_WIN_US) return null;
  const raw = Buffer.from(s.db, "base64");
  const bytes = new Int8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  return { hop: s.hop, win: s.win, floor: s.floor, split: s.split, db: Float32Array.from(bytes) };
}

/**
 * The envelope of a 16-bit WAV, kept in a file next to it. Starts no process: callers hand it the WAV recognition
 * already made.
 */
export async function envelopeOfWav(wav: string): Promise<Envelope> {
  const file = cacheFile(wav);
  const kept = await file.read();
  const known = kept && decode(kept);
  if (known) return known;
  const pcm = wavSamples(await readFile(wav));
  if (!pcm) throw new Error(`not a 16-bit WAV: ${wav}`);
  const stored = encode(measureEnvelope(pcm.samples, pcm.rate));
  await file.write(stored);
  // the stored envelope is whole dB: hand out the same values a later read gives
  return decode(stored)!;
}

/**
 * The loudness envelope of an asset's sound, or null when it has none or it cannot be measured (cut points then
 * stay where the transcript puts them, as before). Concurrent callers share one measurement.
 */
export function envelopeFor(asset: Asset): Promise<Envelope | null> {
  if (asset.kind === "image" || !(asset.kind === "audio" || asset.hasAudio)) return Promise.resolve(null);
  let job = inflight.get(asset.path);
  if (!job) {
    job = speechWav(asset).then(envelopeOfWav)
      .catch((e: unknown) => {
        console.warn(`loudness envelope of "${asset.name}" could not be measured; its cuts keep the transcript's times`, e);
        return null;
      })
      .finally(() => inflight.delete(asset.path));
    inflight.set(asset.path, job);
  }
  return job;
}
