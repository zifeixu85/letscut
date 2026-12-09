import { vi } from "vitest";
const temp = vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-selfcheck-test-${process.pid}`;
  process.env.AICUT_HOME = `${root}/data`;
  return { root };
});
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FactColor, type FactName } from "../src/core/brand/facts.ts";
import { declaredColorFindings, declaredColors, explainedBrandColors, measuredColorFindings } from "../src/core/checkup/colors.ts";
import { faceFindings } from "../src/core/checkup/faces.ts";
import { fileFindings } from "../src/core/checkup/file.ts";
import { firstFrameFindings, pixelText } from "../src/core/checkup/first-frame.ts";
import { firstLook } from "../src/server/checkup/frames.ts";
import { runCheckup } from "../src/server/checkup/index.ts";
import { bedBreaks, bedFindings, isTalking, musicSpans, quietShare, sfxPerMinute } from "../src/core/checkup/bed.ts";
import { declareFilm, filmKind, mixLevels } from "../src/server/checkup/bed.ts";
import { gaps, heardSpans, idleFindings, idleSpans, stillSpans, withoutIdle } from "../src/core/checkup/idle.ts";
import { readingFindings, readOut } from "../src/core/checkup/reading.ts";
import { layoutFindings } from "../src/core/checkup/layout.ts";
import { addedRuleFindings, AddedRule, BUILT_IN_RULES, lookForRules } from "../src/core/checkup/ledger.ts";
import type { Finding, FindingKind, TextSample } from "../src/core/checkup/model.ts";
import { nameFindings, shownTexts } from "../src/core/checkup/names.ts";
import { sheetMoments } from "../src/core/checkup/sheet.ts";
import { speechSeamFindings } from "../src/core/checkup/seams.ts";
import { measureSeams } from "../src/server/checkup/seams.ts";
import { beats, heldToWords, spokenWords, syncFindings } from "../src/core/checkup/sync.ts";
import { pictureFindings } from "../src/core/checkup/timeline.ts";
import { Project, type Clip, type Track } from "../src/core/model.ts";
import { measureFile, soundOnset } from "../src/server/checkup/file.ts";
import { addedRules, addRule } from "../src/server/checkup/ledger.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { skipWithout } from "./local-tools.ts";

afterAll(async () => rm(temp.root, { recursive: true, force: true }));

const S = 1_000_000;
const clip = (o: Partial<Clip> & { id: string; start: number; duration: number }): Clip => ({ in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, ...o });
const track = (kind: Track["kind"], clips: Clip[], extra: Partial<Track> = {}): Track => ({ id: `t_${kind}_${clips[0]?.id ?? "x"}`, kind, name: kind, muted: false, hidden: false, locked: false, clips, ...extra });
const asset = (id: string, o: Record<string, unknown> = {}) => ({ id, kind: "video", name: id, path: `/x/${id}.mp4`, duration: 600 * S, width: 1080, height: 1920, hasAudio: true, ...o });
const project = (tracks: Track[], assets: unknown[] = [asset("v")], settings: Record<string, unknown> = {}) =>
  Project.parse({ id: "prj_t", name: "p", createdAt: "", updatedAt: "", settings: { width: 1080, height: 1920, ...settings }, assets, tracks });
const sample = (o: Partial<TextSample> = {}): TextSample => ({ t: 0.02, from: "caption", key: "c1", text: "三步剪完一条口播", rect: [100, 1300, 980, 1380], ...o });
const graphic = (id: string, o: Record<string, unknown> = {}) => asset(id, { role: "graphic", hasAudio: false, path: `/x/${id}.webm`, ...o });

describe("第一帧", () => {
  const main = (o: Partial<Clip> = {}) => track("video", [clip({ id: "a", start: 0, duration: 10 * S, assetId: "v", ...o })]);

  it("a first clip fading in: one finding, and no text there is said in it, not again", () => {
    const f = firstFrameFindings(project([main({ fadeIn: S })]), { luma: 0.02, later: 0.5 }, []);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: "must", kind: "first-frame", title: "片头在淡入", basis: "observed" });
    expect(f[0]!.detail).toContain("是黑的，也没有字");
    expect(f[0]!.how).toContain("去掉第一段的淡入");
  });

  it("the picture starting a moment late is a black first frame; a second late is the hole check's", () => {
    expect(firstFrameFindings(project([main({ start: 400_000 })]), null, [sample()])[0]).toMatchObject({ kind: "first-frame", title: "第一帧是黑的" });
    expect(firstFrameFindings(project([main({ start: 2 * S })]), null, [sample()])).toEqual([]);
  });

  it("a graphic that fades itself in is seen in its brightness", () => {
    const p = project([track("overlay", [clip({ id: "g", start: 0, duration: 5 * S, assetId: "g" })])], [graphic("g")]);
    expect(firstFrameFindings(p, { luma: 0.03, later: 0.45 }, [sample()])[0]).toMatchObject({ title: "片头在淡入" });
    expect(firstFrameFindings(p, { luma: 0.03, later: 0.04 }, [sample()])[0]).toMatchObject({ title: "第一帧是黑的" });
  });

  it("no readable text on the first frame is a suggestion; a small header does not count", () => {
    const p = project([main()]);
    expect(firstFrameFindings(p, { luma: 0.6, later: 0.6 }, [sample()])).toEqual([]);
    expect(firstFrameFindings(p, { luma: 0.6, later: 0.6 }, [])[0]).toMatchObject({ level: "suggest", kind: "first-text", basis: "observed" });
    const small = firstFrameFindings(p, { luma: 0.6, later: 0.6 }, [sample({ rect: [40, 40, 400, 60] })]);
    expect(small[0]!.detail).toContain("只有很小的字");
  });

  it("words drawn into the picture count: a code animation's title in its video (分镜台真档 11-10 误报)", () => {
    // the opening shot is a rendered video: no caption, no graphic text to measure, but its first frame says it all
    const p = project([main()]);
    expect(firstFrameFindings(p, { luma: 0.7, later: 0.7, text: true }, [])).toEqual([]);
    expect(firstFrameFindings(p, { luma: 0.7, later: 0.7, text: false }, [])[0]).toMatchObject({ kind: "first-text" });
    // and when the frame is black the title in its pixels is not reported missing on top
    expect(firstFrameFindings(p, { luma: 0.03, later: 0.04, text: true }, [])[0]!.detail).not.toContain("也没有字");
  });

  it("not measured: captions at 0:00 count, footage alone is only worked out", () => {
    const withCaption = project([main(), track("caption", [clip({ id: "c", start: 0, duration: 2 * S, text: "开场" })])]);
    expect(firstFrameFindings(withCaption, { luma: 0.6, later: 0.6 }, null)).toEqual([]);
    expect(firstFrameFindings(project([main()]), { luma: 0.6, later: 0.6 }, null)[0]).toMatchObject({ kind: "first-text", basis: "inferred" });
  });
});

const fact = (o: Partial<FactName> & { text: string }): FactName => ({ id: o.text, kind: "product", wrong: [], ...o });

describe("画面里的字", () => {
  const FONT = ["/System/Library/Fonts/Helvetica.ttc", "/System/Library/Fonts/Supplemental/Arial.ttf"].find((f) => existsSync(f));
  const frame = async (name: string, filter: string, w = 360, h = 640) => {
    const file = join(temp.root, name);
    await mkdir(temp.root, { recursive: true });
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", `color=c=0xEEF0EE:s=${w}x${h}:d=1:r=25`, "-vf", filter, "-c:v", "mpeg4", "-q:v", "2", file]);
    return file;
  };
  const pixels = async (file: string, w = 360, h = 640) => {
    const raw = join(temp.root, `${Date.now()}.rgb`);
    await run(FFMPEG, ["-y", "-v", "error", "-i", file, "-frames:v", "1", "-vf", `scale=${w}:${h},format=rgb24`, "-f", "rawvideo", raw]);
    return new Uint8Array(await readFile(raw));
  };

  it.skipIf(!FONT || skipWithout("drawtext"))("finds a big title drawn into the frame, not small print or plain shapes", async () => {
    const title = await frame("title.mp4", `drawtext=fontfile='${FONT}':text='Why does ice float':fontsize=34:fontcolor=0x222222:x=24:y=80`);
    expect(pixelText(await pixels(title), 360, 640).length).toBe(1);
    const small = await frame("small.mp4", `drawtext=fontfile='${FONT}':text='small credit line':fontsize=8:fontcolor=0x222222:x=24:y=80`);
    expect(pixelText(await pixels(small), 360, 640)).toEqual([]);
    const shapes = await frame("shapes.mp4", "drawbox=x=120:y=300:w=120:h=120:color=0x4A9A8A:t=fill,drawbox=x=0:y=500:w=360:h=2:color=0x333333:t=fill");
    expect(pixelText(await pixels(shapes), 360, 640)).toEqual([]);
  }, 60_000);

  it.skipIf(!FONT || skipWithout("drawtext"))("the finished file's first frame decides: a title only in the video is seen", async () => {
    const film = await frame("film.mp4", `drawtext=fontfile='${FONT}':text='Why does ice float':fontsize=34:fontcolor=0x222222:x=24:y=80`);
    const p = project([track("video", [clip({ id: "a", start: 0, duration: S, assetId: "v" })])], [asset("v", { path: film, width: 360, height: 640, hasAudio: false })], { width: 360, height: 640 });
    const look = await firstLook(p, film);
    expect(look).toMatchObject({ text: true });
    expect(firstFrameFindings(p, look, [])).toEqual([]);
  }, 60_000);
});

describe("名字写错", () => {
  it("reads captions, titles and graphics' text, one line per place", () => {
    const p = project([track("caption", [clip({ id: "c", start: 3 * S, duration: 2 * S, text: "打开 AI 画板" })]), track("text", [clip({ id: "t", start: 0, duration: 2 * S, text: "AI画板" })])]);
    const texts = shownTexts(p, [sample({ from: "graphic", key: "g:1", t: 8, text: "Ai画板 新版" })]);
    const f = nameFindings(texts, [fact({ text: "AI画板", wrong: ["Ai画板"] })]);
    expect(f[0]).toMatchObject({ level: "must", kind: "name", count: 2, times: [3, 8] });
    expect(f[0]!.detail).toContain("「AI 画板」应写成「AI画板」");
    expect(nameFindings(texts, [])).toEqual([]);
  });
});

describe("卡点", () => {
  const words = [{ start: 0, end: 300_000, text: "三" }, { start: 300_000, end: 600_000, text: "步" }, { start: 2 * S, end: 2.4 * S, text: "关键" }];
  const voiced = (extra: Track[] = [], assets: unknown[] = []) => project([
    track("video", [clip({ id: "v1", start: 0, duration: 5 * S, assetId: "v" })]),
    track("voice", [clip({ id: "vo", start: S, duration: 4 * S, assetId: "vo" })]),
    ...extra,
  ], [asset("v"), asset("vo", { kind: "audio", role: "voice", words }), asset("ding", { kind: "audio", role: "sfx", name: "重点叮.wav" }), graphic("pop", { width: 300, height: 200 }), graphic("scene"), ...assets]);

  it("words are where they are heard on the timeline", () => {
    expect(spokenWords(voiced()).map((w) => [w.t, w.text])).toEqual([[1, "三"], [1.3, "步"], [3, "关键"]]);
  });

  it("a sound effect a little off its word is reported with the milliseconds; its silent lead-in counts", () => {
    const p = voiced([track("sfx", [clip({ id: "s", start: 1.12 * S, duration: S, assetId: "ding" })])]);
    const f = syncFindings(spokenWords(p), beats(p));
    expect(f[0]).toMatchObject({ level: "suggest", kind: "sync", basis: "inferred" });
    expect(f[0]!.detail).toBe("0:01 音效「重点叮」比「三」晚 120 毫秒");
    // the file is silent for its first 0.17 s: it is heard at 1.29 s, on 「步」
    expect(syncFindings(spokenWords(p), beats(p, new Map([["ding", 0.17]])))).toEqual([]);
  });

  it("on the word, or nowhere near a word, is fine", () => {
    const on = voiced([track("sfx", [clip({ id: "s", start: 3.05 * S, duration: S, assetId: "ding" })])]);
    const far = voiced([track("sfx", [clip({ id: "s", start: 4.5 * S, duration: S, assetId: "ding" })])]);
    expect(syncFindings(spokenWords(on), beats(on))).toEqual([]);
    expect(syncFindings(spokenWords(far), beats(far))).toEqual([]);
  });

  it("a pop may come a little early; a graphic filling the frame is a new scene, not a beat", () => {
    const early = (at: number, id: string) => voiced([track("overlay", [clip({ id: "o", start: at * S, duration: S, assetId: id, transform: { x: 0.5, y: 0.5, scale: 0.3, rotation: 0, opacity: 1 } })])]);
    expect(syncFindings(spokenWords(early(2.88, "pop")), beats(early(2.88, "pop")))).toEqual([]);
    expect(syncFindings(spokenWords(early(2.75, "pop")), beats(early(2.75, "pop")))[0]!.detail).toContain("早 250 毫秒");
    const scene = voiced([track("overlay", [clip({ id: "o", start: 2.75 * S, duration: S, assetId: "scene" })])]);
    expect(beats(scene)).toEqual([]);
  });

  const timedCaption = () => track("caption", [clip({ id: "c", start: 2 * S, duration: 2 * S, text: "关键一步", words: [{ t: 0, d: 400_000, text: "关键" }, { t: 400_000, d: 400_000, text: "一步" }] })]);
  const untranscribed = (extra: Partial<Track> = {}) => project([timedCaption(), track("voice", [clip({ id: "vo", start: 0, duration: 5 * S, assetId: "vo" })], extra)], [asset("vo", { kind: "audio", role: "voice" })]);

  it("a voice heard but not transcribed yet: the captions' word timings stand for it", () => {
    expect(spokenWords(untranscribed())).toEqual([{ t: 2, text: "关键", d: 0.4 }, { t: 2.4, text: "一步", d: 0.4 }]);
  });

  it("nothing heard speaking (voice muted: a music-and-text version, or no voice at all): no words, captions or not", () => {
    expect(spokenWords(untranscribed({ muted: true }))).toEqual([]);
    expect(spokenWords(project([timedCaption()]))).toEqual([]);
  });

  it("in an explainer sound effects are not held to words, pops still are", () => {
    const all = [{ t: 1, what: "叮", kind: "sound" as const }, { t: 2, what: "标题", kind: "motion" as const }];
    expect(heldToWords(all, "explainer")).toEqual([all[1]]);
    expect(heldToWords(all, null)).toEqual(all);
    expect(heldToWords(all, "talking")).toEqual(all);
  });
});

describe("颜色", () => {
  const brand = [FactColor.parse({ id: "m", name: "主色", hex: "#F08A3C", role: "main" }), FactColor.parse({ id: "c", name: "字幕色", hex: "#FFFFFF", role: "caption" })];

  it("a colour a little off a brand colour is a typo of it; exactly it, or clearly another colour, is fine", () => {
    const p = project([track("text", [clip({ id: "t1", start: 2 * S, duration: S, text: "标题", style: { color: "#E07A35" } }), clip({ id: "t2", start: 4 * S, duration: S, text: "另一个", style: { color: "#F08A3C" } }), clip({ id: "t3", start: 6 * S, duration: S, text: "蓝", style: { color: "#2F6BFF" } })])]);
    const declared = declaredColors(p);
    const f = declaredColorFindings(declared, brand);
    expect(f[0]).toMatchObject({ kind: "color", count: 1, times: [2] });
    expect(f[0]!.detail).toContain("#E07A35，品牌主色 #F08A3C");
    expect(explainedBrandColors(declared, brand)).toEqual(new Set(["#F08A3C"]));
  });

  it("colours in graphics' settings and pages count too", () => {
    const p = project([track("overlay", [clip({ id: "g", start: S, duration: S, assetId: "g" })])], [graphic("g", { html: "<div style='color:#e98236'>x</div>", visual: { template: "t", params: { accent: "#F08A3C" } } })]);
    expect(declaredColors(p).map((d) => d.hex)).toEqual(expect.arrayContaining(["#E98236", "#F08A3C"]));
  });

  it("in the file: a brand colour only seen a little off is reported once; seen right, it is fine", () => {
    const off = [{ t: 3, swatches: [{ hex: "#E07A35", share: 0.2 }] }, { t: 6, swatches: [{ hex: "#E07A36", share: 0.1 }] }];
    expect(measuredColorFindings(off, [], { brand })[0]).toMatchObject({ kind: "color", title: "品牌色偏了", times: [3] });
    expect(measuredColorFindings([...off, { t: 9, swatches: [{ hex: "#EF8B3D", share: 0.05 }] }], [], { brand })).toEqual([]);
    expect(measuredColorFindings(off, [], { brand, explained: new Set(["#F08A3C"]) })).toEqual([]);
  });

  it("caption letters measured in another colour than they should be", () => {
    const looks = [1, 2, 3].map((t) => ({ t, text: "字幕", swatches: [{ hex: "#FFD400", share: 0.3 }, { hex: "#101010", share: 0.5 }] }));
    const f = measuredColorFindings([], looks, { brand, caption: { hex: "#FFFFFF", from: "brand" } });
    expect(f[0]).toMatchObject({ title: "字幕颜色不对" });
    expect(f[0]!.detail).toContain("（3/3 处不对）");
    const fine = looks.map((l) => ({ ...l, swatches: [{ hex: "#FDFDFD", share: 0.3 }] }));
    expect(measuredColorFindings([], fine, { brand, caption: { hex: "#FFFFFF", from: "brand" } })).toEqual([]);
  });
});

describe("成片文件", () => {
  it("sound and picture of different length: a little is a suggestion, much must be fixed", () => {
    expect(fileFindings({ video: 30, audio: 29.95 })).toEqual([]);
    expect(fileFindings({ video: 30, audio: 29.7 })[0]).toMatchObject({ level: "suggest", kind: "av-length" });
    expect(fileFindings({ video: 30, audio: 28 })[0]).toMatchObject({ level: "must" });
    expect(fileFindings({ video: 30, audio: 28 })[0]!.detail).toContain("最后 2.00 秒没有声音");
  });

  it("clipped sound must be fixed", () => {
    expect(fileFindings({ video: 5, audio: 5, peak: 0, peakCount: 40 })[0]).toMatchObject({ level: "must", kind: "clipping" });
    expect(fileFindings({ video: 5, audio: 5, peak: -1.2, peakCount: 2, truePeak: -1.2 })).toEqual([]);
  });

  it("loudness follows a reference only when the reference is one platforms play", () => {
    expect(fileFindings({ video: 5, audio: 5, lufs: -19 }, { lufs: -14, name: "参考" })[0]).toMatchObject({ kind: "loudness", how: "整体调响一点" });
    expect(fileFindings({ video: 5, audio: 5, lufs: -16 }, { lufs: -26 })).toEqual([]);
  });

  it("measures a real file: lengths of both streams, peaks, loudness", async () => {
    await mkdir(temp.root, { recursive: true });
    const file = join(temp.root, "short-sound.mkv");
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "color=c=gray:s=160x90:d=3:r=25", "-f", "lavfi", "-i", "aevalsrc=1.6*sin(440*2*PI*t):d=2:s=48000",
      "-c:v", "mpeg4", "-c:a", "pcm_s16le", file]);
    const m = await measureFile(file);
    expect(m.video).toBeCloseTo(3, 1);
    expect(m.audio).toBeCloseTo(2, 1);
    expect(m.peak).toBeGreaterThan(-0.1);
    const kinds = fileFindings(m).map((f) => f.kind);
    expect(kinds).toEqual(["av-length", "clipping"]);
  }, 60_000);

  it("finds where a sound effect is really heard", async () => {
    const file = join(temp.root, "late-ding.wav");
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "aevalsrc='if(gte(t,0.2),0.8*sin(880*2*PI*t),0)':d=1:s=48000", file]);
    expect(await soundOnset(file)).toBeCloseTo(0.2, 1);
  }, 60_000);
});

describe("整片小样", () => {
  it("the first frame, each part, each transition and the last frame, in order", () => {
    const p = project([
      track("video", [clip({ id: "a", start: 0, duration: 4 * S, assetId: "v", transition: { type: "fade", duration: 500_000 } }), clip({ id: "b", start: 4 * S, duration: 4 * S, assetId: "v" })]),
      track("overlay", [clip({ id: "pop", start: S, duration: 500_000, assetId: "g" })]),
    ], [asset("v"), graphic("g")]);
    expect(sheetMoments(p).map((m) => [m.kind, m.t])).toEqual([["first", 0], ["part", 2], ["transition", 4], ["part", 6], ["last", 7.9]]);
  });

  it("a long film is cut down to the most tiles a sheet holds", () => {
    const clips = Array.from({ length: 60 }, (_, i) => clip({ id: `c${i}`, start: i * 2 * S, duration: 2 * S, assetId: "v" }));
    const m = sheetMoments(project([track("video", clips)]));
    expect(m).toHaveLength(24);
    expect(m[0]!.kind).toBe("first");
    expect(m.at(-1)!.kind).toBe("last");
  });
});

describe("读得完", () => {
  const caption = (text: string, seconds: number, start = 0) => clip({ id: `c${start}`, start: start * S, duration: seconds * S, text });

  it("words read out while they show may go at speech pace; nobody reading them, at 4.5 a second", () => {
    const p = project([track("caption", [caption("十个字的一句字幕刚好", 1.5)])]);
    expect(readingFindings(p)).toEqual([]);
    expect(readingFindings(p, [])).toHaveLength(1);
    const f = readingFindings(p, [])[0]!;
    expect(f).toMatchObject({ kind: "reading", how: "延长这句的显示时间，或拆成两句" });
    expect(f.detail).toBe("0:00 「十个字的一句字幕刚好」只停 1.5 秒，没人念要 2.3 秒");
    // short by less than 0.15 s is not said (10 characters need 2.22 s)
    expect(readingFindings(project([track("caption", [caption("十个字的一句字幕刚好", 2.1)])]), [])).toEqual([]);
  });

  it("a title the voice reads out counts as read out; one the voice talks past does not", () => {
    const title = project([track("text", [clip({ id: "t", start: 2 * S, duration: S, text: "三步剪完口播" })])]);
    const says = (text: string) => [...text].map((ch, i) => ({ t: 2 + i * 0.15, text: ch, d: 0.15 }));
    expect(readingFindings(title, says("三步剪完口播"))).toEqual([]);
    expect(readingFindings(title, says("我们先看一个例子"))[0]).toMatchObject({ kind: "reading-text" });
    expect(readOut("AI 画板", 0, 1, [{ t: 0.2, text: "ai" }, { t: 0.4, text: "画板" }], false)).toBe(true);
    expect(readOut("AI 画板", 0, 1, [{ t: 0.2, text: "ai" }, { t: 0.4, text: "很好" }], false)).toBe(false);
    expect(readOut("AI 画板", 0, 1, [{ t: 3, text: "画板" }], false)).toBe(false);
  });

  it("graphics: only text big enough to read on a phone, all of it within the graphic's length", () => {
    const p = project([track("overlay", [clip({ id: "g", start: S, duration: 2 * S, assetId: "g" })])], [graphic("g")]);
    const row = (y: number, h: number, text: string): TextSample => sample({ from: "graphic", key: `g:${y}`, t: 1.5, rect: [100, y, 980, y + h], text });
    expect(readingFindings(p, [], [row(100, 20, "一行很小的说明文字不用逐字读完它")])).toEqual([]);
    const f = readingFindings(p, [], [row(100, 60, "大标题有七个字"), row(300, 40, "下面还有一句同样要读的说明")]);
    expect(f[0]).toMatchObject({ kind: "reading-text", times: [1] });
    expect(f[0]!.detail).toContain("只停 2.0 秒，没人念要 4.5 秒");
  });
});

describe("空转", () => {
  it("finds stretches with nothing new heard", () => {
    expect(gaps({ start: 0, end: 10 }, [{ start: 1, end: 2 }, { start: 6, end: 6.4 }])).toEqual([{ start: 2, end: 6 }, { start: 6.4, end: 10 }]);
    expect(gaps({ start: 0, end: 10 }, [{ start: 2, end: 8 }])).toEqual([]);
    expect(heardSpans([{ t: 1, text: "好", d: 0.3 }], [{ t: 4, what: "叮", kind: "sound" }, { t: 5, what: "标题", kind: "motion" }])).toEqual([{ start: 1, end: 1.3 }, { start: 4, end: 4.4 }]);
  });

  it("before export only stills stand still; footage and graphics may move", () => {
    const p = project([
      track("video", [clip({ id: "i", start: 0, duration: 8 * S, assetId: "img" }), clip({ id: "v", start: 8 * S, duration: 8 * S, assetId: "v" })]),
      track("caption", [clip({ id: "c", start: 4 * S, duration: S, text: "一句" })]),
    ], [asset("img", { kind: "image", hasAudio: false }), asset("v")]);
    // the caption coming and going is a change; the footage after 8 s may move
    expect(stillSpans(p)).toEqual([{ start: 0, end: 4 }, { start: 5, end: 8 }]);
  });

  it("idle stretches say whether only music plays, and take over picture standing still there", () => {
    const p = project([track("music", [clip({ id: "m", start: 0, duration: 20 * S, assetId: "mu" })])], [asset("mu", { kind: "audio", role: "music" })]);
    const idle = idleSpans([{ start: 10, end: 16 }], [{ start: 9, end: 11 }]);
    const f = idleFindings(p, idle, true);
    expect(f[0]).toMatchObject({ kind: "idle", basis: "observed", times: [11] });
    expect(f[0]!.detail).toBe("0:11 起 5.0 秒画面不动、只有配乐");
    const frozen = { level: "suggest" as const, kind: "frozen" as const, title: "画面冻住", detail: "", count: 1, times: [10] };
    const elsewhere = { ...frozen, times: [30] };
    expect(withoutIdle([frozen, elsewhere], idle)).toEqual([elsewhere]);
  });
});

describe("背景声", () => {
  const music = (clips: Array<[number, number]>, extra: Partial<Track> = {}) => track("music", clips.map(([a, b], i) => clip({ id: `m${i}`, start: a * S, duration: (b - a) * S, assetId: "mu" })), extra);
  const film = (tracks: Track[]) => project([track("overlay", [clip({ id: "g", start: 0, duration: 60 * S, assetId: "g" })]), ...tracks], [graphic("g"), asset("mu", { kind: "audio", role: "music" }), asset("ding", { kind: "audio", role: "sfx" })]);

  it("no music at all must be fixed, and says how quiet the file is", () => {
    const f = bedFindings(film([]), 0.163);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: "must", kind: "bed", title: "没有背景音乐", basis: "observed" });
    expect(f[0]!.detail).toBe("全片 60 秒都没有配乐，16.3% 的时间几乎无声（参考片 0.4–6.7%）");
  });

  it("a bed with breaks, or one too quiet in the file, is a suggestion; a bed all the way through is fine", () => {
    const broken = film([music([[0, 20], [24, 58]])]);
    expect(musicSpans(broken)).toEqual([{ start: 0, end: 20 }, { start: 24, end: 58 }]);
    expect(bedBreaks(broken)).toEqual([{ start: 20, end: 24 }, { start: 58, end: 60 }]);
    expect(bedFindings(broken)[0]).toMatchObject({ level: "suggest", title: "背景音乐断开", count: 2 });
    const whole = film([music([[0, 30], [30, 60]])]);
    expect(bedFindings(whole)).toEqual([]);
    expect(bedFindings(whole, 0.04)).toEqual([]);
    expect(bedFindings(whole, 0.15)[0]).toMatchObject({ title: "背景音乐太轻" });
    expect(bedFindings(film([music([[0, 60]], { muted: true })]))[0]).toMatchObject({ title: "没有背景音乐" });
  });

  it("talking-head videos are told apart; sound effects per minute are counted", () => {
    const talk = project([track("video", [clip({ id: "v", start: 0, duration: 60 * S, assetId: "v" })])], [asset("v", { words: [{ start: 0, end: S, text: "大家好" }] })]);
    expect(isTalking(talk)).toBe(true);
    expect(isTalking(film([]))).toBe(false);
    const hits = film([track("sfx", Array.from({ length: 12 }, (_, i) => clip({ id: `s${i}`, start: i * 5 * S, duration: S, assetId: "ding" })))]);
    expect(sfxPerMinute(hits)).toBe(12);
    expect(quietShare([-60, -20, -20, -55])).toBe(0.5);
  });

  it("the kind of film: what the user said, else talking by its footage, else not known", async () => {
    const dirs = { projectDir: (id: string) => join(temp.root, "kinds", id) };
    await mkdir(dirs.projectDir("prj_k"), { recursive: true });
    const p = Project.parse({ ...film([]), id: "prj_k" });
    expect(await filmKind(p, dirs)).toBeNull();
    expect(await declareFilm("prj_k", "explainer", dirs)).toBe(true);
    expect(await filmKind(p, dirs)).toBe("explainer");
    expect(await declareFilm("prj_none", "explainer", dirs)).toBe(false);
  });

  it("measures the mix every 0.1 s: a voice with silences between phrases is often silent", async () => {
    const file = join(temp.root, "voice-gaps.wav");
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "aevalsrc='if(lt(mod(t,2),1.5),0.3*sin(300*2*PI*t),0)':d=6:s=48000", file]);
    const share = quietShare(await mixLevels(file));
    expect(share).toBeGreaterThan(0.2);
    expect(share).toBeLessThan(0.3);
  }, 60_000);
});

describe("停用的片段", () => {
  // 剪映的 V：停用的片段在预览、导出里都不存在，体检也一样（core/playable.ts）
  const fast = (disabled?: boolean) => project([track("caption", [clip({ id: "c", start: 0, duration: 0.8 * S, text: "这一句话有整整十六个字根本读不完呢", ...(disabled ? { disabled } : {}) })])]);
  const check = async (p: ReturnType<typeof project>) => {
    const stop = new AbortController();
    stop.abort();
    const r = await runCheckup(p, { signal: stop.signal });
    return [...r.must, ...r.suggest].map((f) => f.kind);
  };

  it("a switched-off clip's problems are not reported; switched back on, they are", async () => {
    expect(await check(fast())).toContain("reading");
    expect(await check(fast(true))).not.toContain("reading");
    expect(await check(fast(false))).toContain("reading");
  });
});

describe("剪在连读处", () => {
  const RATE = 16_000;
  /** 16-bit mono WAV: quiet noise, with 440 Hz "words" at the given times (ms) */
  const wav = (totalMs: number, words: Array<[number, number]>): Buffer => {
    const frames = Math.round((totalMs / 1000) * RATE);
    const data = Buffer.alloc(frames * 2);
    let seed = 3;
    for (let i = 0; i < frames; i++) {
      const t = (i / RATE) * 1000;
      const loud = words.some(([a, b]) => t >= a && t < b);
      const noise = ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 30;
      data.writeInt16LE(Math.round(noise + (loud ? 3000 * Math.sin((2 * Math.PI * 440 * i) / RATE) : 0)), 2 * i);
    }
    const head = Buffer.alloc(44);
    head.write("RIFF", 0); head.writeUInt32LE(36 + data.length, 4); head.write("WAVE", 8);
    head.write("fmt ", 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
    head.writeUInt32LE(RATE, 24); head.writeUInt32LE(RATE * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
    head.write("data", 36); head.writeUInt32LE(data.length, 40);
    return Buffer.concat([head, data]);
  };
  const media = join(temp.root, "seams");
  const voice = join(media, "voice.wav");
  const voiceTrack = (clips: Clip[]): Track => ({ id: "t_voice", kind: "voice", name: "人声", muted: false, hidden: false, locked: false, clips });
  const spoken = (tracks: Track[], path = voice) => Project.parse({
    id: "prj_seams", name: "p", createdAt: "", updatedAt: "", settings: { width: 1080, height: 1920 },
    assets: [{ id: "a_voice", kind: "audio", name: "voice.wav", path, duration: 2 * S, hasAudio: true, role: "voice" }], tracks,
  });
  /** cut out of the middle of a word into the middle of another: running sound on both sides */
  const throughWords = () => voiceTrack([
    clip({ id: "a", start: 0, duration: 450_000, assetId: "a_voice" }),
    clip({ id: "b", start: 450_000, in: 1_450_000, duration: 400_000, assetId: "a_voice" }),
  ]);
  /** cut in the quiet between words on both sides */
  const inQuiet = () => voiceTrack([
    clip({ id: "a", start: 0, duration: 700_000, assetId: "a_voice" }),
    clip({ id: "b", start: 700_000, in: 1_200_000, duration: 600_000, assetId: "a_voice" }),
  ]);
  const seam = (sec: number, left: "silence" | "valley" | "speech", right: "silence" | "valley" | "speech") => ({ at: sec * S, left, right });

  // words 300–600, 800–1100, 1300–1600 ms; quiet between them
  beforeAll(async () => {
    await mkdir(media, { recursive: true });
    await writeFile(voice, wav(2000, [[300, 600], [800, 1100], [1300, 1600]]));
  });

  it("seams with running speech on a side are one suggestion, each place with which side and its time", () => {
    const f = speechSeamFindings([seam(42, "speech", "silence"), seam(65, "speech", "speech"), seam(70, "valley", "speech"), seam(80, "silence", "valley")]);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: "suggest", kind: "seam", count: 3, times: [42, 65, 70], basis: "observed" });
    expect(f[0]!.title).toBe("剪在连读处，听一下接得顺不顺");
    expect(f[0]!.detail).toBe("0:42 前一段停在说话中间；1:05 两边都在说话中间；1:10 后一段从说话中间开始");
    expect(f[0]!.how).toContain("播放接缝前后两秒听一下");
  });

  it("many places stay one finding that counts them", () => {
    const f = speechSeamFindings(Array.from({ length: 12 }, (_, i) => seam(10 + i * 5, "speech", "speech")));
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ count: 12, times: [10, 15, 20, 25, 30] });
    expect(f[0]!.detail).toMatch(/…共 12 处$/);
  });

  it("seams in silence or in a dip between syllables are clean: nothing to say", () => {
    expect(speechSeamFindings([seam(5, "silence", "valley"), seam(9, "valley", "valley")])).toEqual([]);
  });

  it("measures the timeline as it stands: a cut through running sound, with which sides", async () => {
    const m = await measureSeams(spoken([throughWords()]));
    expect(m).toMatchObject({ measured: 1, unmeasured: 0 });
    expect(m.seams).toEqual([{ at: 450_000, trackId: "t_voice", left: "speech", right: "speech" }]);
  });

  it("a cut in the quiet between words is measured and clean", async () => {
    expect(await measureSeams(spoken([inQuiet()]))).toMatchObject({ measured: 1, unmeasured: 0, seams: [] });
  });

  it("a switched-off clip leaves no seam; a file that cannot be read is counted, not an error", async () => {
    const off = voiceTrack(throughWords().clips.map((c, i) => (i === 1 ? { ...c, disabled: true } : c)));
    expect(await measureSeams(spoken([off]))).toMatchObject({ measured: 0, unmeasured: 0, seams: [] });
    expect(await measureSeams(spoken([throughWords()], join(media, "missing.wav")))).toMatchObject({ measured: 0, unmeasured: 1, seams: [] });
  });

  it("the check lists it, says so when it could not measure, and leaves a clean edit alone", async () => {
    const kinds = async (p: Project) => { const r = await runCheckup(p); return { found: r.suggest.map((f) => f.kind), skipped: r.skipped.map((x) => x.name) }; };
    expect((await kinds(spoken([throughWords()]))).found).toContain("seam");
    expect((await kinds(spoken([inQuiet()]))).found).not.toContain("seam");
    const unread = await kinds(spoken([throughWords()], join(media, "missing.wav")));
    expect(unread.found).not.toContain("seam");
    expect(unread.skipped).toContain("部分接缝");
  }, 60_000);
});

/** For every built-in rule, a project that breaks it: its check must fail (同一种错只犯一次). */
const BREAKS: Record<string, () => Finding[]> = {
  "R-01": () => firstFrameFindings(project([track("video", [clip({ id: "a", start: 0, duration: 5 * S, assetId: "v", fadeIn: S })])]), { luma: 0.02, later: 0.5 }, [sample()]),
  "R-02": () => firstFrameFindings(project([track("video", [clip({ id: "a", start: 0, duration: 5 * S, assetId: "v" })])]), { luma: 0.6, later: 0.6 }, []),
  "R-03": () => nameFindings([{ t: 1, text: "Ai画板" }], [fact({ text: "AI画板" })]),
  "R-04": () => declaredColorFindings([{ t: 1, where: "标题", hex: "#E07A35" }], [FactColor.parse({ id: "m", name: "主色", hex: "#F08A3C", role: "main" })]),
  "R-05": () => syncFindings([{ t: 1, text: "三" }], [{ t: 1.2, what: "叮", kind: "sound" }]),
  "R-06": () => fileFindings({ video: 10, audio: 9 }),
  "R-07": () => fileFindings({ video: 10, audio: 10, peak: 0, peakCount: 10 }),
  "R-08": () => pictureFindings(project([track("video", [clip({ id: "a", start: 0, duration: 2 * S, assetId: "v" }), clip({ id: "b", start: 5 * S, duration: 2 * S, assetId: "v" })])])),
  "R-09": () => layoutFindings([sample({ rect: [200, 900, 1200, 980] })], { width: 1080, height: 1920 }),
  "R-10": () => layoutFindings([sample({ from: "text", key: "t1", rect: [200, 40, 880, 100] })], { width: 1080, height: 1920 }),
  "R-11": () => faceFindings([sample({ t: 26, rect: [300, 300, 800, 420] })], [{ start: 0, end: 60, cover: true, depth: 3, samples: [{ t: 26, boxes: [[400, 200, 700, 600]] }] }]),
  "R-12": () => pictureFindings(project([track("video", [clip({ id: "a", start: 0, duration: 20 * S, assetId: "v" })])], [asset("v", { duration: 10 * S })])),
  "R-13": () => readingFindings(project([track("caption", [clip({ id: "c", start: 0, duration: S, text: "这一句话有整整十六个字根本读不完呢" })])])),
  "R-14": () => readingFindings(project([track("text", [clip({ id: "t", start: 0, duration: S, text: "三步剪完一条口播视频" })])])),
  "R-15": () => idleFindings(project([]), [{ start: 2, end: 7 }], true),
  "R-17": () => speechSeamFindings([{ at: 3 * S, left: "speech", right: "silence" }]),
  "R-16": () => bedFindings(project([track("video", [clip({ id: "g", start: 0, duration: 30 * S, assetId: "v" })])])),
};

describe("错题本", () => {
  it("every built-in rule has a source, a check, and an example that fails it", () => {
    for (const r of BUILT_IN_RULES) {
      expect(r.source.length, r.id).toBeGreaterThan(4);
      expect(r.check.length, r.id).toBeGreaterThan(4);
      const breaks = BREAKS[r.id];
      expect(breaks, `${r.id} 没有会失败的例子`).toBeDefined();
      expect(breaks!().map((f) => f.kind), r.id).toContain(r.kind as FindingKind);
    }
    expect(new Set(BUILT_IN_RULES.map((r) => r.id)).size).toBe(BUILT_IN_RULES.length);
  });

  it("an added rule with words to avoid fails on screen text; one without is a thing to look for", () => {
    const rules = [AddedRule.parse({ id: "L-1", rule: "不说「赋能」", source: "别再写赋能", avoid: ["赋能"], addedAt: "" }), AddedRule.parse({ id: "L-2", rule: "人物不要裁到下巴", source: "用户", addedAt: "" })];
    const f = addedRuleFindings(rules, [{ t: 4, text: "AI 赋能企业" }, { t: 9, text: "没问题" }]);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: "must", kind: "rule", title: "又犯了记过的错：不说「赋能」", times: [4] });
    expect(lookForRules(rules)).toEqual(["人物不要裁到下巴"]);
  });

  it("keeps added rules, for everywhere or one project, merging the same rule", async () => {
    await addRule({ rule: "不说「赋能」", source: "用户原话", avoid: ["赋能"] });
    await addRule({ rule: "不说「赋能」", source: "用户原话", avoid: ["赋能型"] });
    await addRule({ rule: "这个客户不出现竞品名", source: "用户原话", avoid: ["某竞品"], projectId: "prj_a" });
    expect((await addedRules("prj_b")).map((r) => [r.rule, r.avoid])).toEqual([["不说「赋能」", ["赋能", "赋能型"]]]);
    expect(await addedRules("prj_a")).toHaveLength(2);
  });
});
