import { describe, expect, it } from "vitest";
import { applyOps, OpError } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";
import { US, type Asset, type Project } from "../src/core/model.ts";
import { DUCK_DOWN, DUCK_UP, duckGain, duckLevel, duckPoints, isSpeakingClip, SPEECH_LAG, SPEECH_LEAD, speechSpans } from "../src/core/speech-spans.ts";

const asset = (id: string, over: Partial<Asset> = {}): Asset => ({
  id, kind: "video", name: `${id}.mp4`, path: `/media/${id}.mp4`, duration: 60 * US, width: 1920, height: 1080, fps: 30,
  hasAudio: true, role: "footage", tags: [], ...over,
});

// words at 1.0–1.4, 1.5–2.0 (one breath), then 4.0–4.5 after a 2 s pause
const talk = asset("talk", { words: [{ start: 1_000_000, end: 1_400_000, text: "大家" }, { start: 1_500_000, end: 2_000_000, text: "好。" }, { start: 4_000_000, end: 4_500_000, text: "开始。" }] });
const voiceover = asset("vo", { kind: "audio", role: "voice", width: undefined, height: undefined, fps: undefined, hasAudio: false, duration: 3 * US });
const silentFootage = asset("case", { words: [{ start: 0, end: 2_000_000, text: "原来的台词" }] });
const mute = asset("mute", { hasAudio: false });

function project(): Project {
  return applyOps(createProject("避让"), [
    { type: "addAssets", assets: [talk, voiceover, silentFootage, mute] },
    { type: "addClip", trackKind: "video", clip: { id: "v1", assetId: "talk", start: 0, duration: 5 * US } },
    { type: "addClip", trackKind: "video", clip: { id: "v2", assetId: "case", start: 20 * US, duration: 2 * US, volume: 0 } },
    { type: "addClip", trackKind: "voice", clip: { id: "n1", assetId: "vo", start: 10 * US, duration: 3 * US } },
    { type: "addClip", trackKind: "music", clip: { id: "m1", start: 0, duration: 30 * US } },
  ]);
}

const track = (p: Project, kind: string) => p.tracks.find((t) => t.kind === kind)!;

describe("who is heard speaking", () => {
  it("counts the main and voice tracks only while they can be heard", () => {
    const p = project();
    const main = track(p, "video");
    expect(isSpeakingClip(main, main.clips[0]!)).toBe(true);
    expect(isSpeakingClip(main, main.clips[1]!)).toBe(false); // volume 0: used for its picture only
    expect(isSpeakingClip({ ...main, muted: true }, main.clips[0]!)).toBe(false);
    expect(isSpeakingClip({ ...main, volume: 0 }, main.clips[0]!)).toBe(false);
    expect(isSpeakingClip({ ...main, kind: "overlay" }, main.clips[0]!)).toBe(false);
    const music = track(p, "music");
    expect(isSpeakingClip(music, music.clips[0]!)).toBe(false);
  });

  it("follows the words, joins short pauses and widens each stretch", () => {
    const spans = speechSpans(project());
    // the words (0.1 s apart) are one stretch, the 2 s pause splits; the voiceover (no words) counts whole; the silent case clip not at all
    expect(spans).toEqual([
      { start: 1_000_000 - SPEECH_LEAD, end: 2_000_000 + SPEECH_LAG },
      { start: 4_000_000 - SPEECH_LEAD, end: 4_500_000 + SPEECH_LAG },
      { start: 10 * US - SPEECH_LEAD, end: 13 * US + SPEECH_LAG },
    ]);
  });

  it("maps words through the clip's in-point and speed", () => {
    const p = applyOps(project(), [{ type: "updateClip", clipId: "v1", patch: { in: 1_000_000, speed: 2, duration: 500_000 } }]);
    const [first] = speechSpans(p);
    // source 1.0–2.0 s plays at timeline 0–0.5 s
    expect(first).toEqual({ start: 0, end: 500_000 + SPEECH_LAG });
  });

  it("joins pauses under 1.2 s and splits longer ones", () => {
    const words = (gap: number) => asset("w", { words: [{ start: 0, end: 500_000, text: "一" }, { start: 500_000 + gap, end: 1_000_000 + gap, text: "二" }] });
    const spansFor = (gap: number) => speechSpans(applyOps(createProject("x"), [
      { type: "addAssets", assets: [words(gap)] },
      { type: "addClip", trackKind: "video", clip: { assetId: "w", start: 0, duration: 10 * US } },
    ]));
    expect(spansFor(1_100_000)).toHaveLength(1);
    expect(spansFor(1_300_000)).toHaveLength(2);
  });

  it("leaves out clips taken out of ducking and footage without sound", () => {
    const p = applyOps(project(), [
      { type: "updateClip", clipId: "n1", patch: { duck: false } },
      { type: "addClip", trackKind: "video", clip: { assetId: "mute", start: 30 * US, duration: 2 * US } },
    ]);
    expect(speechSpans(p).map((s) => s.start)).toEqual([1_000_000 - SPEECH_LEAD, 4_000_000 - SPEECH_LEAD]);
  });
});

describe("ducking curve", () => {
  const spans = [{ start: 1 * US, end: 3 * US }];

  it("can be switched off, keeping the level for when it is switched back on", () => {
    const off = applyOps(project(), [{ type: "updateSettings", patch: { duckTo: 0.1, ducking: false } }]);
    expect(duckLevel(off.settings)).toBe(1);
    expect(off.settings.duckTo).toBe(0.1);
    expect(duckPoints(spans, 0, 5 * US, duckLevel(off.settings))).toEqual([]);
    const on = applyOps(off, [{ type: "updateSettings", patch: { ducking: true } }]);
    expect(duckLevel(on.settings)).toBe(0.1);
    expect(duckLevel({ duckTo: 0.3 })).toBe(0.3); // unset = on (projects made before the switch)
  });

  it("goes down over DUCK_DOWN, stays, and comes back over DUCK_UP", () => {
    expect(duckGain(spans, 0.5 * US, 0.2)).toBe(1);
    expect(duckGain(spans, 1 * US + DUCK_DOWN / 2, 0.2)).toBeCloseTo(0.6);
    expect(duckGain(spans, 2 * US, 0.2)).toBeCloseTo(0.2);
    expect(duckGain(spans, 3 * US + DUCK_UP / 2, 0.2)).toBeCloseTo(0.6);
    expect(duckGain(spans, 3 * US + DUCK_UP, 0.2)).toBe(1);
    expect(duckGain(spans, 2 * US, 1)).toBe(1);
  });

  it("gives the corners of the curve inside a range", () => {
    expect(duckPoints(spans, 0, 5 * US, 0.25)).toEqual([
      { t: 0, gain: 1 }, { t: 1 * US, gain: 1 }, { t: 1 * US + DUCK_DOWN, gain: 0.25 }, { t: 3 * US, gain: 0.25 }, { t: 3 * US + DUCK_UP, gain: 1 }, { t: 5 * US, gain: 1 },
    ]);
    expect(duckPoints(spans, 1.5 * US, 2.5 * US, 0.25)).toEqual([{ t: 1.5 * US, gain: 0.25 }, { t: 2.5 * US, gain: 0.25 }]);
    expect(duckPoints(spans, 5 * US, 8 * US, 0.25)).toEqual([]);
    expect(duckPoints(spans, 0, 5 * US, 1)).toEqual([]);
  });
});

describe("track ops", () => {
  it("sets a track's volume and moves tracks", () => {
    const p = project();
    const music = track(p, "music");
    const sfx = track(p, "sfx");
    const q = applyOps(p, [{ type: "updateTrack", trackId: music.id, patch: { volume: 0.6 } }, { type: "moveTrack", trackId: sfx.id, index: p.tracks.indexOf(music) }]);
    expect(track(q, "music").volume).toBe(0.6);
    expect(q.tracks.findIndex((t) => t.kind === "sfx")).toBeLessThan(q.tracks.findIndex((t) => t.kind === "music"));
    expect(p.tracks.findIndex((t) => t.kind === "sfx")).toBeGreaterThan(p.tracks.findIndex((t) => t.kind === "music"));
  });

  it("keeps the main picture under the picture-in-picture tracks", () => {
    const p = project();
    const main = track(p, "video");
    const overlay = track(p, "overlay");
    expect(() => applyOps(p, [{ type: "moveTrack", trackId: main.id, index: 0 }])).toThrow(OpError);
    expect(() => applyOps(p, [{ type: "moveTrack", trackId: overlay.id, index: p.tracks.indexOf(main) }])).toThrow(OpError);
    expect(() => applyOps(p, [{ type: "moveTrack", trackId: overlay.id, index: 0 }])).not.toThrow();
  });

  it("makes captions only from speech that can be heard", () => {
    const p = applyOps(project(), [{ type: "generateCaptions", maxChars: 16 }]);
    const lines = track(p, "caption").clips.map((c) => c.text);
    expect(lines).toEqual(["大家好", "开始"]);
  });

  it("can change a voiceover's script", () => {
    const p = applyOps(project(), [{ type: "updateAsset", assetId: "vo", patch: { code: "新的旁白" } }]);
    expect(p.assets.find((a) => a.id === "vo")!.code).toBe("新的旁白");
  });
});

describe("ducking in the export", () => {
  it("writes the same curve as the preview into the FFmpeg volume expression", async () => {
    const { duckExpr } = await import("../src/server/render.ts");
    const spans = [{ start: 1 * US, end: 3 * US }, { start: 6 * US, end: 7 * US }];
    const expr = duckExpr(spans, 0, 10 * US, 0.25)!;
    // evaluate the expression the way FFmpeg would (t in seconds; clip, min and max as in libavutil/eval)
    type Fn = (...x: number[]) => number;
    const gain = new Function("t", "clip", "min", "max", `return ${expr};`) as (t: number, clip: Fn, min: Fn, max: Fn) => number;
    const clip = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
    for (let t = 0; t <= 10 * US; t += 50_000) expect(gain(t / US, clip as Fn, Math.min, Math.max)).toBeCloseTo(duckGain(spans, t, 0.25), 3);
    expect(duckExpr(spans, 4 * US, 5.9 * US, 0.25)).toBeNull();
    expect(duckExpr(spans, 0, 10 * US, 1)).toBeNull();
  });

  it("stays within what FFmpeg can parse under a long talk", async () => {
    const { duckExpr } = await import("../src/server/render.ts");
    const { FFMPEG } = await import("../src/server/media.ts");
    const { execFileSync } = await import("node:child_process");
    // 300 stretches of speech under one music clip (a 20-minute talk)
    const spans = Array.from({ length: 300 }, (_, i) => ({ start: i * 4 * US, end: i * 4 * US + 2 * US }));
    const expr = duckExpr(spans, 0, 1200 * US, 0.25)!;
    expect(() => execFileSync(FFMPEG, ["-v", "error", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono", "-t", "0.2", "-af", `volume='${expr}':eval=frame`, "-f", "null", "-"], { stdio: "pipe" })).not.toThrow();
  });
});

describe("dropping a track", () => {
  it("finds the place by id, also after the project was replaced", async () => {
    const { moveIndex, slotAnchor, shownTracks } = await import("../src/web/timeline/track-order.ts");
    const p = project();
    const shown = shownTracks(p.tracks);
    const sfx = track(p, "sfx");
    const replaced = structuredClone(p.tracks);
    const music = shown.findIndex((t) => t.kind === "music");
    // above the music track, and below the last shown track
    expect(moveIndex(replaced, sfx.id, slotAnchor(shown, music))).toBe(replaced.findIndex((t) => t.kind === "music"));
    expect(moveIndex(replaced, sfx.id, slotAnchor(shown, shown.length))).toBe(replaced.findIndex((t) => t.id === shown[shown.length - 1]!.id) + (shown[shown.length - 1]!.id === sfx.id ? 0 : 1));
    expect(moveIndex(replaced.filter((t) => t.kind !== "music"), sfx.id, slotAnchor(shown, music))).toBeNull();
  });
});

describe("track volume in 剪映 drafts", () => {
  it("multiplies each segment by its track's volume", async () => {
    const { buildDraftInfo } = await import("../src/jianying/draft.ts");
    const p = project();
    const q = applyOps(p, [{ type: "updateTrack", trackId: track(p, "voice").id, patch: { volume: 0.5 } }, { type: "updateClip", clipId: "n1", patch: { volume: 1.2 } }]);
    const info = buildDraftInfo(q, "D", "/tmp/d", "5.9.0") as { tracks: Array<{ type: string; segments: Array<{ volume: number }> }> };
    const volumes = info.tracks.filter((t) => t.type === "audio").flatMap((t) => t.segments.map((s) => s.volume));
    expect(volumes).toContainEqual(expect.closeTo(0.6, 6));
  });
});
