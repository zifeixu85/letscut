import { describe, expect, it } from "vitest";
import { applyOps, mergeRanges, OpError } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";
import { projectDuration, US, type Asset, type Project } from "../src/core/model.ts";
import { analyzeSpeech, similarity } from "../src/core/speech.ts";
import { diffProjects } from "../src/core/diff.ts";

const talk: Asset = {
  id: "a1",
  kind: "video",
  name: "talk.mp4",
  path: "/tmp/talk.mp4",
  duration: 20 * US,
  width: 1920,
  height: 1080,
  fps: 30,
  hasAudio: true,
  role: "footage",
  tags: [],
  words: [
    { start: 0, end: 400_000, text: "大家" },
    { start: 400_000, end: 800_000, text: "好，" },
    { start: 900_000, end: 1_100_000, text: "嗯" },
    { start: 3_000_000, end: 3_500_000, text: "今天" },
    { start: 3_500_000, end: 4_000_000, text: "聊聊" },
    { start: 4_000_000, end: 4_600_000, text: "剪辑。" },
  ],
};

function base(): Project {
  const p = createProject("测试");
  return applyOps(p, [
    { type: "addAssets", assets: [talk] },
    { type: "addClip", trackKind: "video", clip: { id: "v1", assetId: "a1", start: 0, duration: 10 * US } },
    { type: "addClip", trackKind: "music", clip: { id: "m1", start: 0, duration: 10 * US, text: undefined } },
  ]);
}

describe("ops", () => {
  it("is immutable and bumps version", () => {
    const p = createProject("x");
    const q = applyOps(p, [{ type: "rename", name: "y" }]);
    expect(p.name).toBe("x");
    expect(q.name).toBe("y");
    expect(q.version).toBe(1);
  });

  it("splits and trims clips", () => {
    const p = applyOps(base(), [{ type: "splitClip", clipId: "v1", at: 4 * US }]);
    const v = p.tracks.find((t) => t.kind === "video")!;
    expect(v.clips).toHaveLength(2);
    expect(v.clips[1]!.in).toBe(4 * US);
    const q = applyOps(p, [{ type: "trimClip", clipId: "v1", side: "start", to: US }]);
    const first = q.tracks.find((t) => t.kind === "video")!.clips[0]!;
    expect(first.start).toBe(US);
    expect(first.in).toBe(US);
    expect(first.duration).toBe(3 * US);
  });

  it("rejects overlaps on the same track", () => {
    expect(() => applyOps(base(), [{ type: "addClip", trackId: base().tracks.find((t) => t.kind === "video")!.id, clip: { assetId: "a1", start: 2 * US, duration: US } }])).toThrow(OpError);
  });

  it("auto-creates a second track when the first one is busy", () => {
    const p = applyOps(base(), [{ type: "addClip", trackKind: "music", clip: { start: 2 * US, duration: US } }]);
    expect(p.tracks.filter((t) => t.kind === "music")).toHaveLength(2);
  });

  it("ripple deletes across tracks", () => {
    const p = applyOps(base(), [{ type: "rippleDelete", range: { start: 2 * US, end: 3 * US } }]);
    expect(projectDuration(p)).toBe(9 * US);
    const v = p.tracks.find((t) => t.kind === "video")!.clips;
    expect(v).toHaveLength(2);
    expect(v[1]!.start).toBe(2 * US);
    expect(v[1]!.in).toBe(3 * US);
  });

  it("cuts source ranges (transcript edit) and regenerates captions in sync", () => {
    const p = applyOps(base(), [
      { type: "cutSource", assetId: "a1", ranges: [{ start: 900_000, end: 3_000_000 }] },
      { type: "generateCaptions", maxChars: 16 },
    ]);
    expect(projectDuration(p)).toBe(10 * US - 2_100_000);
    const caps = p.tracks.find((t) => t.kind === "caption")!.clips;
    // one whole sentence, one line (captions split by meaning); its words follow the cut
    expect(caps.map((c) => c.text)).toEqual(["大家好，今天聊聊剪辑"]);
    expect(caps[0]!.words!.find((w) => w.text === "今天")!.t).toBe(900_000);
  });

  it("reports validation errors in Chinese", () => {
    expect(() => applyOps(base(), [{ type: "splitClip", clipId: "v1", at: 0 }])).toThrow("分割点");
  });

  it("diffs projects", () => {
    const a = base();
    const b = applyOps(a, [{ type: "splitClip", clipId: "v1", at: US }]);
    const d = diffProjects(a, b);
    expect(d.added).toHaveLength(1);
    expect(d.changed).toEqual(["v1"]);
  });

  it("merges ranges", () => {
    expect(mergeRanges([[5, 8], [1, 3], [2, 4]])).toEqual([[1, 4], [5, 8]]);
  });
});

describe("speech", () => {
  it("finds fillers and long pauses", () => {
    const s = analyzeSpeech(talk.words!);
    expect(s.some((x) => x.kind === "filler" && x.text === "嗯")).toBe(true);
    expect(s.some((x) => x.kind === "pause")).toBe(true);
  });

  it("detects retakes and keeps the last one", () => {
    const w = (t: string, s: number) => ({ start: s * US, end: (s + 0.9) * US, text: t });
    const words = [w("今天我们来聊一下剪辑。", 0), w("今天我们来聊一聊剪辑技巧。", 2)];
    const s = analyzeSpeech(words);
    const r = s.find((x) => x.kind === "retake");
    expect(r?.start).toBe(0);
    expect(similarity("今天我们来聊一下剪辑", "今天我们来聊一聊剪辑技巧")).toBeGreaterThan(0.6);
  });
});

describe("restore", () => {
  it("puts a cut range back in place", async () => {
    const { restoreSourceOps } = await import("../src/core/ops.ts");
    const cut = applyOps(base(), [{ type: "cutSource", assetId: "a1", ranges: [{ start: 2 * US, end: 3 * US }] }]);
    const back = applyOps(cut, restoreSourceOps(cut, "a1", 2 * US, 3 * US));
    expect(projectDuration(back)).toBe(10 * US);
    const v = back.tracks.find((t) => t.kind === "video")!.clips;
    expect(v.map((c) => [c.start, c.in])).toEqual([[0, 0], [2 * US, 2 * US], [3 * US, 3 * US]]);
  });

  it("keeps text style overrides sparse", () => {
    const p = applyOps(base(), [{ type: "addClip", trackKind: "text", clip: { id: "t1", start: 0, duration: US, text: "标题", style: { color: "#FF0000" } } }]);
    const t = p.tracks.find((x) => x.kind === "text")!.clips[0]!;
    expect(t.style).toEqual({ color: "#FF0000" });
  });
});

describe("ripple on bed tracks", () => {
  it("shortens music instead of chopping it", () => {
    const p = applyOps(base(), [{ type: "rippleDelete", range: { start: 2 * US, end: 3 * US } }]);
    const music = p.tracks.find((t) => t.kind === "music")!.clips;
    expect(music).toHaveLength(1);
    expect(music[0]!.duration).toBe(9 * US);
    expect(music[0]!.in).toBe(0);
  });
});

describe("review regressions", () => {
  it("patches keep fields they do not mention", () => {
    let p = applyOps(base(), [{ type: "updateClip", clipId: "v1", patch: { in: 2 * US, speed: 1.5, volume: 2, fadeIn: 1000 } }]);
    p = applyOps(p, [{ type: "updateClip", clipId: "v1", patch: { label: "hi" } }]);
    const c = p.tracks.find((t) => t.kind === "video")!.clips[0]!;
    expect([c.in, c.speed, c.volume, c.fadeIn, c.label]).toEqual([2 * US, 1.5, 2, 1000, "hi"]);
    const tid = p.tracks.find((t) => t.kind === "music")!.id;
    p = applyOps(p, [{ type: "updateTrack", trackId: tid, patch: { locked: true } }, { type: "updateTrack", trackId: tid, patch: { muted: true } }]);
    expect(p.tracks.find((t) => t.id === tid)).toMatchObject({ locked: true, muted: true });
    p = applyOps(p, [{ type: "updateAsset", assetId: "a1", patch: { tags: ["口播"] } }, { type: "updateAsset", assetId: "a1", patch: { name: "x" } }]);
    expect(p.assets[0]!.tags).toEqual(["口播"]);
    p = applyOps(p, [{ type: "updateSettings", patch: { fps: 25 } }, { type: "updateSettings", patch: { width: 1080 } }]);
    expect(p.settings.fps).toBe(25);
  });

  it("ripple-removing linked clips counts the shared range once", () => {
    let p = applyOps(base(), [{ type: "addClip", trackKind: "voice", clip: { id: "vo", assetId: "a1", start: 0, duration: 10 * US } },
      { type: "addClip", trackKind: "video", clip: { id: "v2", assetId: "a1", start: 10 * US, duration: 5 * US, in: 10 * US } }]);
    p = applyOps(p, [{ type: "removeClips", clipIds: ["v1", "vo"], ripple: true }]);
    const v = p.tracks.find((t) => t.kind === "video")!.clips;
    expect(v.map((c) => [c.id, c.start])).toEqual([["v2", 0]]);
  });

  it("cutSource at a fractional clip tail keeps the timeline sane", () => {
    let p = applyOps(base(), [{ type: "updateClip", clipId: "v1", patch: { speed: 1.5, duration: 1_000_001 } }]);
    p = applyOps(p, [{ type: "cutSource", assetId: "a1", ranges: [{ start: US, end: 3 * US }] }]);
    const v = p.tracks.find((t) => t.kind === "video")!.clips;
    expect(v[0]!.start).toBe(0);
    expect(v[0]!.duration).toBeLessThanOrEqual(1_000_001);
  });

  it("bed clips starting inside a cut keep the footage that remains", () => {
    let p = applyOps(base(), [{ type: "addClip", trackKind: "overlay", clip: { id: "o1", assetId: "a1", start: 8 * US, duration: 6 * US, in: 0 } },
      { type: "updateClip", clipId: "v1", patch: { duration: 16 * US } }]);
    p = applyOps(p, [{ type: "rippleDelete", range: { start: 8 * US, end: 12 * US } }]);
    const o = p.tracks.find((t) => t.kind === "overlay")!.clips[0]!;
    expect([o.start, o.duration, o.in]).toEqual([8 * US, 2 * US, 4 * US]);
  });

  it("restore after a cut puts continuous music back in one piece", async () => {
    const { restoreSourceOps } = await import("../src/core/ops.ts");
    const music: Asset = { ...talk, id: "m", path: "/tmp/m.mp3", kind: "audio", role: "music", words: undefined, duration: 60 * US };
    let p = applyOps(base(), [{ type: "addAssets", assets: [music] }, { type: "removeClips", clipIds: ["m1"] }, { type: "addClip", trackKind: "music", clip: { id: "mm", assetId: "m", start: 0, duration: 10 * US } }]);
    p = applyOps(p, [{ type: "cutSource", assetId: "a1", ranges: [{ start: 5 * US, end: 8 * US }] }]);
    p = applyOps(p, restoreSourceOps(p, "a1", 5 * US, 8 * US));
    const m = p.tracks.find((t) => t.kind === "music")!.clips;
    expect(m.map((c) => [c.start, c.duration, c.in])).toEqual([[0, 10 * US, 0]]);
  });

  it("does not treat a short clause inside a longer sentence as a retake", () => {
    const w = (t: string, s: number) => ({ start: s * US, end: (s + 0.9) * US, text: t });
    const s = analyzeSpeech([w("这个功能，", 0), w("我觉得这个功能很好。", 2)]);
    expect(s.some((x) => x.kind === "retake")).toBe(false);
  });
});

describe("caption templates", () => {
  it("keeps per-word timing that joins back to the caption text", () => {
    const p = applyOps(base(), [{ type: "generateCaptions", maxChars: 16 }]);
    const caps = p.tracks.find((t) => t.kind === "caption")!.clips;
    for (const c of caps) expect(c.words!.map((w) => w.text).join("")).toBe(c.text);
  });

  it("animates karaoke and keywords from the same state function", async () => {
    const { captionState, templateById } = await import("../src/core/captions.ts");
    const clip = { id: "c", start: 0, duration: 2 * US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, text: "今天聊剪辑", keywords: ["剪辑"],
      words: [{ t: 0, d: 400_000, text: "今天" }, { t: 400_000, d: 400_000, text: "聊" }, { t: 800_000, d: 800_000, text: "剪辑" }] };
    const st = captionState(clip, templateById("karaoke"), 500_000, "#FFFFFF");
    expect(st.words.map((w) => w.sweep?.color)).toEqual(["#FFE14D", "#FFE14D", "#FF7A45"]);
    expect(st.words.map((w) => w.sweep?.p)).toEqual([1, 0.25, 0]);
    const tw = captionState(clip, templateById("typewriter"), 500_000, "#FFFFFF");
    expect(tw.words.map((w) => w.visible)).toEqual([true, true, false]);
    const sp = captionState(clip, templateById("spotlight"), 500_000, "#FFFFFF");
    expect(sp.words[2]!.fill).toBe("rgb(255 255 255 / 0.32)");
  });

  it("gives every template finite, settled states and maps old template ids", async () => {
    const { CAPTION_TEMPLATES, captionState, findTemplate, captionPx } = await import("../src/core/captions.ts");
    const clip = { id: "c", start: 0, duration: 2 * US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, text: "今天聊剪辑", keywords: ["剪辑"] };
    for (const tpl of CAPTION_TEMPLATES) {
      for (const t of [0, 50_000, 300_000, 1_000_000, 1_950_000]) {
        const st = captionState(clip, tpl, t, "#FFFFFF");
        for (const v of [st.opacity, st.scale, st.dx, st.dy, st.rotate, st.blur, st.clip, ...st.words.flatMap((w) => [w.size, w.pop, w.dy, w.opacity])]) expect(Number.isFinite(v)).toBe(true);
      }
      const mid = captionState(clip, tpl, 1_000_000, "#FFFFFF");
      expect(mid.opacity, tpl.id).toBeCloseTo(1, 2);
      expect(mid.scale, tpl.id).toBeCloseTo(1, 2);
      expect(mid.clip, tpl.id).toBe(1);
    }
    expect(findTemplate("hormozi")?.id).toBe("wordpop");
    expect(findTemplate("nope")).toBeUndefined();
    expect(captionPx(60, { width: 1080, height: 1920 })).toBe(60);
    expect(captionPx(60, { width: 3840, height: 2160 })).toBe(120);
  });

  it("keeps translations when captions are regenerated with the same text", () => {
    let p = applyOps(base(), [{ type: "generateCaptions", maxChars: 16 }]);
    const id = p.tracks.find((t) => t.kind === "caption")!.clips[0]!.id;
    p = applyOps(p, [{ type: "setCaptionTranslations", lang: "en", items: [{ clipId: id, text: "Hello everyone" }] }, { type: "generateCaptions", maxChars: 16 }]);
    expect(p.tracks.find((t) => t.kind === "caption")!.clips[0]!.translations).toEqual({ en: "Hello everyone" });
  });
});

describe("template switching and caption alignment", () => {
  it("drops per-line caption styles when a template is chosen", () => {
    let p = applyOps(base(), [{ type: "generateCaptions", maxChars: 16 }]);
    const id = p.tracks.find((t) => t.kind === "caption")!.clips[0]!.id;
    p = applyOps(p, [{ type: "updateClip", clipId: id, patch: { style: { color: "#FFFFFF", size: 40 } } }, { type: "setCaptionTemplate", id: "neon" }]);
    const c = p.tracks.find((t) => t.kind === "caption")!.clips[0]!;
    expect(c.style).toBeUndefined();
    expect(p.settings.captionTemplate).toBe("neon");
  });

  it("aligns imported caption text to spoken word timings", () => {
    let p = base();
    p = applyOps(p, [{ type: "addClip", trackKind: "caption", clip: { id: "cap1", start: 3 * US, duration: 1_600_000, text: "今天，聊聊剪辑" } }, { type: "alignCaptionWords" }]);
    const c = p.tracks.find((t) => t.kind === "caption")!.clips.find((x) => x.id === "cap1")!;
    expect(c.words!.map((w) => w.text).join("")).toBe("今天，聊聊剪辑");
    expect(c.words![0]!.t).toBe(0);
    expect(c.words!.length).toBe(3);
  });
});

describe("change summaries", () => {
  it("say how much shorter the edit got and which parts were touched", async () => {
    const { durationChange, spokenDuration } = await import("../src/core/diff.ts");
    const before = base();
    const after = applyOps(before, [{ type: "rippleDelete", range: { start: 2 * US, end: 3.5 * US } }]);
    const d = diffProjects(before, after);
    expect(d.durationBefore - d.durationAfter).toBe(1.5 * US);
    expect(d.summary).toMatch(/^缩短 1\.5秒（00:\d\d → 00:\d\d）/);
    expect(d.summary).toContain("涉及画面");
    expect(spokenDuration(79 * US)).toBe("1分19秒");
    expect(durationChange(10 * US, 10.02 * US)).toBe("");
    expect(diffProjects(before, before).summary).toBe("时间线没有变化");
  });

  it("say 改了分镜 for a step that only changed the storyboard, and the timeline when both changed", () => {
    const before = base();
    const board = applyOps(before, [{ type: "setStoryboard", storyboard: { id: "sb_aaaaaaaa", rev: 1 } }]);
    expect(diffProjects(before, board).summary).toBe("改了分镜");
    const next = applyOps(board, [{ type: "setStoryboard", storyboard: { id: "sb_aaaaaaaa", rev: 2 } }]);
    expect(diffProjects(board, next).summary).toBe("改了分镜");
    expect(diffProjects(next, applyOps(next, [{ type: "setStoryboard", storyboard: null }])).summary).toBe("改了分镜");
    const both = applyOps(next, [{ type: "rippleDelete", range: { start: 2 * US, end: 3.5 * US } }, { type: "setStoryboard", storyboard: { id: "sb_aaaaaaaa", rev: 3 } }]);
    expect(diffProjects(next, both).summary).not.toContain("分镜");
  });
});

describe("speech recognition and caption lines", () => {
  it("joins Latin sub-word tokens, keeps decimals and breaks captions at sentence ends", async () => {
    const { parseWhisper } = await import("../src/server/asr.ts");
    const tok = (text: string, cs: number) => ({ text, id: 0, p: 1, t_dtw: cs, offsets: { from: cs * 10, to: cs * 10 + 80 } });
    const json = { transcription: [{ offsets: { from: 0, to: 3000 }, text: "", tokens: [tok("用", 10), tok("ag", 30), tok("ent", 40), tok("和", 60), tok(" Claude", 80), tok(" Code", 100), tok("提升", 120), tok("0", 140), tok(".", 141), tok("5", 150), tok("倍", 160), tok(".", 161)] }] };
    const words = parseWhisper(json as never, 3 * US).map((w) => w.text);
    expect(words).toEqual(["用", "agent", "和", "Claude", "Code", "提升", "0.", "5", "倍。"]);
    expect(words.join("").replace("ClaudeCode", "Claude Code")).toContain("0.5倍。");
    const { isRtl } = await import("../src/core/captions.ts");
    expect(isRtl("ar-SA")).toBe(true);
    expect(isRtl("en-US")).toBe(false);
  });
});
