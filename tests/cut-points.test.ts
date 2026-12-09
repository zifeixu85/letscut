import { describe, expect, it } from "vitest";
import { CUT_MARGIN_US, measureEnvelope, placeCut, placePoint, quietLevel, tierAt, tightenPause } from "../src/core/cut-points.ts";
import type { Word } from "../src/core/model.ts";

const RATE = 16_000;
const ms = (n: number) => n * 1_000;

/** Deterministic noise floor around −70 dBFS plus 220 Hz tones around −20 dBFS ("words"), and softer stretches. */
function synth(parts: Array<{ ms: number; db?: number }>): Float32Array {
  const total = parts.reduce((n, p) => n + Math.round((p.ms / 1000) * RATE), 0);
  const out = new Float32Array(total);
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * 5.5e-4;
  let at = 0;
  for (const p of parts) {
    const n = Math.round((p.ms / 1000) * RATE);
    const amp = p.db === undefined ? 0 : Math.SQRT2 * 10 ** (p.db / 20);
    for (let i = 0; i < n; i++) out[at + i] = noise() + amp * Math.sin((2 * Math.PI * 220 * (at + i)) / RATE);
    at += n;
  }
  return out;
}

/** Recognised words are narrower than the sound: the tail goes on 90 ms after the end, the onset starts 70 ms early. */
const asr = (text: string, soundStart: number, soundEnd: number): Word => ({ text, start: ms(soundStart + 70), end: ms(soundEnd - 90) });

describe("measureEnvelope", () => {
  it("finds the noise floor and a split between it and the words", () => {
    const env = measureEnvelope(synth([{ ms: 400 }, { ms: 300, db: -20 }, { ms: 400 }, { ms: 300, db: -20 }, { ms: 400 }]), RATE);
    expect(env.floor).toBeGreaterThan(-75);
    expect(env.floor).toBeLessThan(-65);
    expect(env.split).toBeGreaterThan(env.floor + 10);
    expect(env.split).toBeLessThan(-25);
    expect(quietLevel(env)).toBeLessThanOrEqual(env.floor + 9);
  });

  it("handles silence only and an empty file", () => {
    expect(measureEnvelope(synth([{ ms: 500 }]), RATE).db.length).toBeGreaterThan(0);
    expect(measureEnvelope(new Float32Array(0), RATE).db.length).toBe(0);
  });
});

describe("placeCut", () => {
  // sound: A 400–700, B 900–1200, C 1400–1700 (ms); 200 ms of silence between them
  const env = measureEnvelope(synth([{ ms: 400 }, { ms: 300, db: -20 }, { ms: 200 }, { ms: 300, db: -20 }, { ms: 200 }, { ms: 300, db: -20 }, { ms: 400 }]), RATE);
  const words = [asr("A", 400, 700), asr("B", 900, 1200), asr("C", 1400, 1700)];

  it("moves both ends of a deleted word out of its sound and into the silence around it", () => {
    const b = words[1]!;
    const placed = placeCut(env, words, b.start, b.end);
    expect(placed.tiers).toEqual(["silence", "silence"]);
    // the whole sound of B goes, and each end keeps the fade margin from it
    expect(placed.start).toBeLessThanOrEqual(ms(900) - CUT_MARGIN_US);
    expect(placed.end).toBeGreaterThanOrEqual(ms(1200) + CUT_MARGIN_US);
    // and nothing of A or C goes with it
    expect(placed.start).toBeGreaterThanOrEqual(ms(700) + CUT_MARGIN_US);
    expect(placed.end).toBeLessThanOrEqual(ms(1400) - CUT_MARGIN_US);
    expect(tierAt(env, placed.start)).toBe("silence");
    expect(tierAt(env, placed.end)).toBe("silence");
  });

  it("leaves a point that is already well inside silence where it is", () => {
    expect(placePoint(env, words, ms(800))).toEqual({ at: ms(800), tier: "silence" });
  });
});

describe("cut points without silence", () => {
  it("cuts at a clear dip between two words that run together", () => {
    // A 300–700, a 40 ms dip 25 dB below the words, B 740–1100: no silence between them
    const env = measureEnvelope(synth([{ ms: 300 }, { ms: 400, db: -20 }, { ms: 40, db: -45 }, { ms: 360, db: -20 }, { ms: 300 }]), RATE);
    const words = [asr("A", 300, 700), asr("B", 740, 1100)];
    const p = placePoint(env, words, words[1]!.start);
    expect(p.tier).toBe("valley");
    expect(p.at).toBeGreaterThanOrEqual(ms(700));
    expect(p.at).toBeLessThanOrEqual(ms(740));
  });

  it("calls running speech running speech, and placeCut leaves such an end where it was", () => {
    const env = measureEnvelope(synth([{ ms: 300 }, { ms: 900, db: -20 }, { ms: 300 }]), RATE);
    const words = [asr("A", 300, 600), asr("B", 600, 900), asr("C", 900, 1200)];
    expect(placePoint(env, words, words[1]!.start).tier).toBe("speech");
    const placed = placeCut(env, words, words[1]!.start, words[1]!.end);
    expect(placed.tiers).toEqual(["speech", "speech"]);
    expect([placed.start, placed.end]).toEqual([words[1]!.start, words[1]!.end]);
  });

  it("never reaches for a quiet stop inside a kept word", () => {
    // kept word A has a 60 ms closure 100 ms before its recognised end; A runs straight into B
    const env = measureEnvelope(synth([{ ms: 300 }, { ms: 250, db: -20 }, { ms: 60 }, { ms: 350, db: -20 }, { ms: 300, db: -20 }, { ms: 300 }]), RATE);
    const a: Word = { text: "A", start: ms(370), end: ms(700) };
    const b: Word = { text: "B", start: ms(960), end: ms(1170) };
    const p = placePoint(env, [a, b], b.start);
    expect(p.at).toBeGreaterThan(ms(700) - ms(40));
    expect(p.tier).not.toBe("silence");
  });

  it("does not move a cut further than 300 ms to find silence", () => {
    // a long gap whose only quiet part is far from the cut (a hum fills the rest)
    const env = measureEnvelope(synth([{ ms: 300, db: -20 }, { ms: 300 }, { ms: 900, db: -38 }, { ms: 300, db: -20 }, { ms: 300 }]), RATE);
    const words: Word[] = [{ text: "A", start: 0, end: ms(210) }, { text: "B", start: ms(1570), end: ms(1710) }];
    const p = placePoint(env, words, words[1]!.start);
    expect(Math.abs(p.at - words[1]!.start)).toBeLessThanOrEqual(ms(300));
  });
});

describe("tightenPause", () => {
  it("tightens inside the longest quiet stretch, keeping half the pause at each end of it", () => {
    // A ends at 600; 1600 ms gap with a soft breath 1200–1400; B starts at 2200
    const env = measureEnvelope(synth([{ ms: 300 }, { ms: 300, db: -20 }, { ms: 600 }, { ms: 200, db: -42 }, { ms: 800 }, { ms: 300, db: -20 }, { ms: 300 }]), RATE);
    const words = [asr("A", 300, 600), asr("B", 2200, 2500)];
    const cut = tightenPause(env, words, words[0]!.end + ms(125), words[1]!.start - ms(125), ms(250))!;
    expect(cut).not.toBeNull();
    // the longest quiet stretch is the one after the breath (1400–2200): the breath stays
    expect(cut.start).toBeGreaterThanOrEqual(ms(1400) + ms(125) - ms(10));
    expect(cut.end).toBeLessThanOrEqual(ms(2200) - ms(125) + ms(10));
    expect(tierAt(env, cut.start)).toBe("silence");
    expect(tierAt(env, cut.end)).toBe("silence");
  });

  it("leaves a pause alone when its quiet part is too short to tighten", () => {
    const env = measureEnvelope(synth([{ ms: 300 }, { ms: 300, db: -20 }, { ms: 150 }, { ms: 500, db: -42 }, { ms: 150 }, { ms: 300, db: -20 }, { ms: 300 }]), RATE);
    const words = [asr("A", 300, 600), asr("B", 1400, 1700)];
    expect(tightenPause(env, words, words[0]!.end + ms(125), words[1]!.start - ms(125), ms(250))).toBeNull();
  });
});
