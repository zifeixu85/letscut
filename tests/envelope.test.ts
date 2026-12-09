import { vi } from "vitest";
const env = vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-envelope-${process.pid}`;
  process.env.AICUT_HOME = root;
  return { root };
});
import { existsSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Asset, US } from "../src/core/model.ts";
import { placeCut, tierAt } from "../src/core/cut-points.ts";
import { envelopeFor, envelopeOfWav, wavSamples } from "../src/server/envelope.ts";

const RATE = 16_000;
/** 16-bit mono WAV of quiet noise with 300 ms "words" (440 Hz) at the given times (ms). */
function wav(totalMs: number, words: Array<[number, number]>, channels = 1): Buffer {
  const frames = Math.round((totalMs / 1000) * RATE);
  const data = Buffer.alloc(frames * 2 * channels);
  let seed = 3;
  for (let i = 0; i < frames; i++) {
    const t = (i / RATE) * 1000;
    const loud = words.some(([a, b]) => t >= a && t < b);
    const noise = ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 30;
    const v = Math.round(noise + (loud ? 3000 * Math.sin((2 * Math.PI * 440 * i) / RATE) : 0));
    for (let ch = 0; ch < channels; ch++) data.writeInt16LE(v, 2 * (i * channels + ch));
  }
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + data.length, 4); head.write("WAVE", 8);
  head.write("fmt ", 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(channels, 22);
  head.writeUInt32LE(RATE, 24); head.writeUInt32LE(RATE * 2 * channels, 28); head.writeUInt16LE(2 * channels, 32); head.writeUInt16LE(16, 34);
  head.write("data", 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

const media = join(env.root, "media");
const voice = join(media, "voice.wav");
const asset = Asset.parse({ id: "ast_voice", kind: "audio", name: "voice.wav", path: voice, duration: 2 * US, hasAudio: true });

beforeAll(async () => {
  await mkdir(media, { recursive: true });
  await writeFile(voice, wav(2000, [[300, 600], [800, 1100], [1300, 1600]]));
});
afterAll(async () => { await rm(env.root, { recursive: true, force: true }); });

describe("wavSamples", () => {
  it("reads 16-bit PCM and mixes stereo down to mono", () => {
    const mono = wavSamples(wav(100, [[0, 100]]))!;
    const stereo = wavSamples(wav(100, [[0, 100]], 2))!;
    expect(mono.rate).toBe(RATE);
    expect(stereo.samples.length).toBe(mono.samples.length);
    expect(stereo.samples[50]).toBeCloseTo(mono.samples[50]!, 6);
  });

  it("says no to what is not a WAV", () => {
    expect(wavSamples(Buffer.from("not a wav at all"))).toBeNull();
  });
});

describe("envelopeOfWav", () => {
  it("measures a file once, keeps it next to the WAV, and the cut rules work on it", async () => {
    const first = await envelopeOfWav(voice);
    expect(first.split).toBeGreaterThan(first.floor + 10);
    // the second word (800–1100 ms) cut where a transcript would put it: both ends land in silence outside it
    const words = [300, 800, 1300].map((s, i) => ({ text: `w${i}`, start: (s + 70) * 1000, end: (s + 300 - 90) * 1000 }));
    const cut = placeCut(first, words, words[1]!.start, words[1]!.end);
    expect(cut.tiers).toEqual(["silence", "silence"]);
    expect(cut.start).toBeLessThanOrEqual(780_000);
    expect(cut.end).toBeGreaterThanOrEqual(1_120_000);
    expect(tierAt(first, cut.start)).toBe("silence");

    expect((await readdir(media)).filter((f) => f.endsWith(".json"))).toEqual(["voice.wav.envelope-v1.json"]);
    const again = await envelopeOfWav(voice);
    expect(Array.from(again.db)).toEqual(Array.from(first.db));
  });

  it("fails on a file that is not there (envelopeFor turns that into null)", async () => {
    const gone = join(media, "missing.wav");
    expect(existsSync(gone)).toBe(false);
    await expect(envelopeOfWav(gone)).rejects.toThrow();
  });
});

describe("envelopeFor", () => {
  it("has nothing to measure for a picture or a silent video", async () => {
    expect(await envelopeFor({ ...asset, kind: "image" })).toBeNull();
    expect(await envelopeFor({ ...asset, kind: "video", hasAudio: false })).toBeNull();
  });

});
