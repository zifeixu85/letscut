import { describe, expect, it } from "vitest";
import { originalOf, shiftWords, withEffect } from "../src/core/derived.ts";
import { applyOps } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";
import { projectDuration, US, type Asset, type Project } from "../src/core/model.ts";

const words = [
  { start: 0, end: 500_000, text: "大家" },
  { start: 500_000, end: 1_000_000, text: "好" },
  { start: 4_000_000, end: 4_600_000, text: "今天" },
  { start: 9_800_000, end: 10_400_000, text: "剪辑" },
];

const original: Asset = {
  id: "a1", kind: "video", name: "talk.mp4", path: "/tmp/talk.mp4", duration: 20 * US, width: 1920, height: 1080, fps: 30,
  hasAudio: true, role: "footage", tags: [], words,
};

/** a processed copy covering 3s–13s of the original */
const copy: Asset = {
  ...original, id: "fx1", name: "talk（背景处理）", path: "/tmp/fx/enhanced.mp4", duration: 10 * US,
  words: shiftWords(words, 3 * US, 10 * US),
  derivedFrom: { assetId: "a1", offset: 3 * US, effects: [{ id: "background", params: { mode: "blur" } }] },
};

function project(): Project {
  return applyOps(createProject("增强"), [
    { type: "addAssets", assets: [original, copy] },
    // plays original 4s–9s through the copy (copy time 1s–6s)
    { type: "addClip", trackKind: "video", clip: { id: "v1", assetId: "fx1", start: 0, duration: 5 * US, in: 1 * US } },
  ]);
}

describe("processed copies", () => {
  it("adds, replaces and removes effects in a chain", () => {
    const voice = { id: "voice", params: { denoise: 0.5 } };
    const bg = { id: "background", params: { mode: "remove" } };
    let chain = withEffect([], voice);
    chain = withEffect(chain, bg);
    expect(chain.map((e) => e.id)).toEqual(["voice", "background"]);
    chain = withEffect(chain, { id: "voice", params: { denoise: 0.9 } });
    expect(chain.map((e) => e.id)).toEqual(["background", "voice"]);
    expect(chain[1]!.params.denoise).toBe(0.9);
    expect(withEffect(chain, bg, true).map((e) => e.id)).toEqual(["voice"]);
  });

  it("shifts transcript words into the copy's time and clips them to its length", () => {
    const w = shiftWords(words, 3 * US, 7 * US)!;
    expect(w.map((x) => [x.text, x.start, x.end])).toEqual([["今天", 1_000_000, 1_600_000], ["剪辑", 6_800_000, 7_000_000]]);
    expect(shiftWords(words, 15 * US, 2 * US)).toBeUndefined();
    expect(shiftWords(undefined, 0, US)).toBeUndefined();
  });

  it("finds the original of a copy", () => {
    const p = project();
    expect(originalOf(p, copy).id).toBe("a1");
    expect(originalOf(p, original).id).toBe("a1");
  });

  it("cuts in the original's time also cut clips playing the copy", () => {
    // original 5s–6s = copy 2s–3s = timeline 1s–2s
    const p = applyOps(project(), [{ type: "cutSource", assetId: "a1", ranges: [{ start: 5 * US, end: 6 * US }] }]);
    expect(projectDuration(p)).toBe(4 * US);
    const v = p.tracks.find((t) => t.kind === "video")!.clips;
    expect(v.map((c) => [c.start, c.in, c.duration])).toEqual([[0, 1 * US, 1 * US], [1 * US, 3 * US, 3 * US]]);
  });

  it("cuts in the copy's own time work as for any asset", () => {
    const p = applyOps(project(), [{ type: "cutSource", assetId: "fx1", ranges: [{ start: 2 * US, end: 3 * US }] }]);
    expect(projectDuration(p)).toBe(4 * US);
  });

  it("removing a copy after switching clips back keeps the timeline", () => {
    const p = applyOps(project(), [
      { type: "updateClip", clipId: "v1", patch: { assetId: "a1", in: 4 * US } },
      { type: "removeAsset", assetId: "fx1" },
    ]);
    expect(p.assets.map((a) => a.id)).toEqual(["a1"]);
    expect(p.tracks.find((t) => t.kind === "video")!.clips.map((c) => [c.assetId, c.in])).toEqual([["a1", 4 * US]]);
  });
});

describe("enhance planning", () => {
  it("processes the whole file for voice only, and the used part (±1 s) otherwise", async () => {
    const { planRange } = await import("../src/server/enhance/index.ts");
    const p = project();
    expect(planRange(p, original, [{ id: "voice", params: {} }])).toEqual({ offset: 0, duration: 20 * US });
    // the clip plays original 4s–9s (through the copy at offset 3s)
    expect(planRange(p, original, [{ id: "background", params: {} }])).toEqual({ offset: 3 * US, duration: 7 * US });
  });

  it("builds the voice chain: mono in, RNNoise or spectral denoise, stereo 48 kHz out", async () => {
    const { voiceFilter, VoiceParams } = await import("../src/server/enhance/index.ts");
    const full = voiceFilter(VoiceParams.parse({}));
    expect(full.startsWith("aformat=channel_layouts=mono,highpass=f=75,")).toBe(true);
    expect(full).toMatch(/arnndn=m=.*rnnoise-std\.rnnn:mix=1\.00/);
    expect(full).toContain("loudnorm=I=-16");
    expect(full.endsWith("aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo")).toBe(true);
    const plain = voiceFilter(VoiceParams.parse({ denoise: 0, clarity: false, level: false }));
    expect(plain).toBe("aformat=channel_layouts=mono,highpass=f=75,aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo");
  });
});

describe("text that follows something in the picture", () => {
  const path = { points: [{ t: 0, x: 0, y: 0 }, { t: 1_000_000, x: 0.1, y: -0.05 }, { t: 2_000_000, x: 0.1, y: 0.05 }] };

  it("interpolates between points and holds at the ends", async () => {
    const { followAt } = await import("../src/core/follow.ts");
    expect(followAt({ follow: path }, -500_000)).toEqual({ x: 0, y: 0 });
    const mid = followAt({ follow: path }, 500_000);
    expect(mid.x).toBeCloseTo(0.05); expect(mid.y).toBeCloseTo(-0.025);
    expect(followAt({ follow: path }, 1_500_000).y).toBeCloseTo(0);
    expect(followAt({ follow: path }, 9_000_000)).toEqual({ x: 0.1, y: 0.05 });
    expect(followAt({}, 1)).toEqual({ x: 0, y: 0 });
  });

  it("keeps following the same moments after a split or a start trim", async () => {
    const { followAt } = await import("../src/core/follow.ts");
    let p = applyOps(createProject("跟随"), [{ type: "addClip", trackKind: "text", clip: { id: "t1", start: US, duration: 3 * US, text: "标签", follow: path } }]);
    // split at 2.5 s on the timeline = 1.5 s into the clip
    p = applyOps(p, [{ type: "splitClip", clipId: "t1", at: 2.5 * US }]);
    const [left, right] = p.tracks.find((t) => t.kind === "text")!.clips;
    expect(followAt(left!, 1_500_000 - 1).y).toBeCloseTo(followAt({ follow: path }, 1_500_000).y, 3);
    expect(followAt(right!, 0).y).toBeCloseTo(followAt({ follow: path }, 1_500_000).y, 3);
    expect(followAt(right!, 500_000)).toEqual({ x: 0.1, y: 0.05 });
    // trimming the start by 0.5 s keeps the position at each timeline moment
    p = applyOps(p, [{ type: "trimClip", clipId: left!.id, side: "start", to: 1.5 * US }]);
    const trimmed = p.tracks.find((t) => t.kind === "text")!.clips[0]!;
    expect(followAt(trimmed, 0).x).toBeCloseTo(0.05);
  });

  it("can be removed again", () => {
    let p = applyOps(createProject("跟随"), [{ type: "addClip", trackKind: "text", clip: { id: "t1", start: 0, duration: US, text: "标签", follow: path } }]);
    p = applyOps(p, [{ type: "unsetClipFields", clipId: "t1", fields: ["follow"] }]);
    expect(p.tracks.find((t) => t.kind === "text")!.clips[0]!.follow).toBeUndefined();
  });
});
