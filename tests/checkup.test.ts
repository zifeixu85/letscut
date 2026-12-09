import { describe, expect, it } from "vitest";
import { Project, type Clip, type Track } from "../src/core/model.ts";
import { buildReport, type TextSample } from "../src/core/checkup/model.ts";
import { edgeOf, layoutFindings, platformZones } from "../src/core/checkup/layout.ts";
import { faceFindings, type FaceLayer } from "../src/core/checkup/faces.ts";
import { freezeFindings, pictureFindings, readingFindings } from "../src/core/checkup/timeline.ts";
import { balanceFindings, voiceOverMusic, type Envelope } from "../src/core/checkup/balance.ts";
import { runCheckup } from "../src/server/checkup/index.ts";

const S = 1_000_000;
const clip = (o: Partial<Clip> & { id: string; start: number; duration: number }): Clip => ({ in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, ...o });
const track = (kind: Track["kind"], clips: Clip[], extra: Partial<Track> = {}): Track => ({ id: `t_${kind}`, kind, name: kind, muted: false, hidden: false, locked: false, clips, ...extra });
const asset = (id: string, o: Record<string, unknown> = {}) => ({ id, kind: "video", name: id, path: `/x/${id}.mp4`, duration: 600 * S, width: 1920, height: 1080, hasAudio: true, ...o });
const project = (tracks: Track[], assets: unknown[] = [asset("v")], settings: Record<string, unknown> = {}) => Project.parse({ id: "p", name: "p", createdAt: "", updatedAt: "", settings: { width: 1920, height: 1080, ...settings }, assets, tracks });

const wide = { width: 1920, height: 1080 };
const tall = { width: 1080, height: 1920 };
const text = (o: Partial<TextSample> & { rect: TextSample["rect"] }): TextSample => ({ t: 26, from: "caption", key: "c1", text: "中间会讲到 Prompt", ...o });

describe("文字位置", () => {
  it("text that runs off the frame must be fixed, and says by how much", () => {
    const f = layoutFindings([text({ rect: [200, 900, 1960, 980] })], wide);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: "must", kind: "outside", count: 1, times: [26] });
    expect(f[0]!.detail).toContain("0:26");
    expect(f[0]!.detail).toContain("右边");
  });

  it("text off both sides is more likely a ticker: only a suggestion", () => {
    expect(layoutFindings([text({ rect: [-300, 500, 2900, 560] })], wide)[0]).toMatchObject({ level: "suggest", kind: "wide" });
  });

  it("text parked completely off the frame is not seen, so it is no problem", () => {
    expect(layoutFindings([text({ rect: [2000, 900, 2400, 980] })], wide)).toEqual([]);
  });

  it("text cut off by its own box must be fixed; cut by a parent box only suggested", () => {
    expect(layoutFindings([text({ rect: [200, 500, 900, 580], clipped: true })], wide)[0]).toMatchObject({ level: "must", kind: "clipped" });
    expect(layoutFindings([text({ rect: [200, 500, 900, 580], cut: true })], wide)[0]).toMatchObject({ level: "suggest", kind: "cut" });
  });

  it("text close to the edge is a suggestion", () => {
    const f = layoutFindings([text({ rect: [10, 500, 900, 580] })], wide);
    expect(f[0]).toMatchObject({ level: "suggest", kind: "edge" });
    expect(edgeOf([100, 100, 900, 200], wide, 0.02)).toBeNull();
  });

  describe("graphics", () => {
    const g = (look: number, rect: TextSample["rect"], line = "一行字"): TextSample => text({ t: look / 2, look, from: "graphic", key: "g1:38", text: line, rect });
    const off: TextSample["rect"] = [1800, 900, 2100, 960];
    const fine: TextSample["rect"] = [800, 900, 1100, 960];

    it("text flying in from outside is not a problem: it has to stay on two looks in a row", () => {
      expect(layoutFindings([g(0, off), g(1, fine), g(2, fine)], wide)).toEqual([]);
      expect(layoutFindings([g(0, off), g(1, fine), g(2, off)], wide)).toEqual([]);
    });

    it("a line that scrolls or types itself out stays one place", () => {
      const f = layoutFindings([g(4, off, "间会讲到 Prompt"), g(5, off, "Prompt、Context"), g(6, off, "Context、知识库")], wide);
      expect(f[0]).toMatchObject({ level: "must", kind: "outside", count: 1, times: [2] });
    });

    it("two separate stretches are two places, and text beside the problem is still looked at", () => {
      const f = layoutFindings([g(0, off), g(1, off), g(2, fine), g(5, off), g(6, off), g(7, [10, 900, 300, 960]), g(8, [10, 900, 300, 960])], wide);
      expect(f.find((x) => x.kind === "outside")).toMatchObject({ count: 2 });
      expect(f.find((x) => x.kind === "edge")).toMatchObject({ count: 1 });
    });
  });

  it("many lines with the same problem become one finding with a count", () => {
    const many = Array.from({ length: 6 }, (_, i) => text({ t: i * 3, key: `c${i}`, text: `第 ${i} 句`, rect: [200, 900, 1960, 980] }));
    const f = layoutFindings(many, wide);
    expect(f).toHaveLength(1);
    expect(f[0]!.count).toBe(6);
    expect(f[0]!.times.length).toBeLessThanOrEqual(5);
    expect(f[0]!.detail).toContain("共 6 处");
  });

  it("platform button areas only apply to vertical video", () => {
    expect(platformZones(wide)).toEqual([]);
    const title = (rect: TextSample["rect"]) => text({ from: "text", rect });
    const bottom = layoutFindings([title([150, 1560, 930, 1640])], tall);
    expect(bottom[0]).toMatchObject({ level: "suggest", kind: "platform" });
    expect(bottom[0]!.detail).toContain("底部");
    const right = layoutFindings([title([700, 1000, 1040, 1080])], tall);
    expect(right[0]).toMatchObject({ level: "suggest", kind: "platform" });
    expect(right[0]!.detail).toContain("右侧");
    expect(layoutFindings([title([150, 1300, 900, 1380])], tall)).toEqual([]);
    expect(layoutFindings([title([150, 1560, 930, 1640])], wide)).toEqual([]);
  });

  it("captions low for one reason are one finding with a fix, not one per line", () => {
    const lines = Array.from({ length: 31 }, (_, i) => text({ t: i * 3, key: `c${i}`, text: `第 ${i} 句`, rect: [150, 1500, 930, 1570] }));
    const f = layoutFindings(lines, tall);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: "suggest", kind: "caption-low", title: "字幕整体偏低，可能被平台底部文案挡住", count: 31, fix: "raise-captions" });
    expect(f[0]!.detail).toBe("共 31 句");
  });

  it("one low line among many is that line's own problem", () => {
    const fine = Array.from({ length: 9 }, (_, i) => text({ t: i, key: `c${i}`, rect: [150, 1300, 930, 1380] }));
    const f = layoutFindings([...fine, text({ t: 20, key: "low", rect: [150, 1540, 930, 1620] })], tall);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ kind: "platform", count: 1, times: [20] });
  });
});

describe("文字盖脸", () => {
  const face: [number, number, number, number] = [800, 200, 1100, 600];
  const layer = (o: Partial<FaceLayer> = {}): FaceLayer => ({ start: 0, end: 60, cover: true, depth: 3, samples: [{ t: 26, boxes: [face] }], ...o });

  it("text over a face is a suggestion", () => {
    expect(faceFindings([text({ rect: [700, 300, 1200, 420] })], [layer()])[0]).toMatchObject({ level: "suggest", kind: "face", times: [26] });
  });

  it("text beside the face, or just touching it, is fine", () => {
    expect(faceFindings([text({ rect: [100, 900, 1800, 980] })], [layer()])).toEqual([]);
    expect(faceFindings([text({ rect: [700, 585, 1200, 700] })], [layer()])).toEqual([]);
  });

  it("a face hidden under a full-frame picture does not count", () => {
    const cover = layer({ samples: [], depth: 1 });
    expect(faceFindings([text({ rect: [700, 300, 1200, 420] })], [cover, layer()])).toEqual([]);
    expect(faceFindings([text({ rect: [700, 300, 1200, 420] })], [layer({ samples: [], cover: false, depth: 1 }), layer()])).toHaveLength(1);
  });

  it("a graphic under the person is hidden by them; it does not cover the face", () => {
    const sample = (look: number, depth: number) => text({ t: 26, look, from: "graphic", depth, rect: [700, 300, 1200, 420] });
    const avatar = layer({ depth: 2, cover: false });
    expect(faceFindings([sample(0, 4), sample(1, 4)], [avatar])).toEqual([]);
    expect(faceFindings([sample(0, 1), sample(1, 1)], [avatar])).toHaveLength(1);
  });

  it("a face sampled long before the text says nothing about it", () => {
    expect(faceFindings([text({ t: 40, rect: [700, 300, 1200, 420] })], [layer()])).toEqual([]);
  });
});

describe("字幕停留", () => {
  it("a line shown too briefly to read is a suggestion", () => {
    const p = project([track("caption", [clip({ id: "a", start: 12 * S, duration: 0.8 * S, text: "这一句话有整整十六个字根本读不完呢" })])]);
    const f = readingFindings(p);
    expect(f[0]).toMatchObject({ level: "suggest", kind: "reading", times: [12] });
  });

  it("short pop words and readable lines are left alone, hidden tracks too", () => {
    const fine = project([track("caption", [clip({ id: "a", start: 0, duration: 0.3 * S, text: "对" }), clip({ id: "b", start: S, duration: 2 * S, text: "这一句话的长度刚刚好" })])]);
    expect(readingFindings(fine)).toEqual([]);
    const hidden = project([track("caption", [clip({ id: "a", start: 0, duration: 0.5 * S, text: "这一句话有整整十六个字根本读不完呢" })], { hidden: true })]);
    expect(readingFindings(hidden)).toEqual([]);
  });
});

describe("画面", () => {
  const v = (id: string, start: number, duration: number, o: Partial<Clip> = {}) => clip({ id, start, duration, assetId: "v", ...o });

  it("a stretch with no picture must be fixed", () => {
    const p = project([track("video", [v("a", 0, 5 * S), v("b", 8 * S, 5 * S)])]);
    expect(pictureFindings(p)[0]).toMatchObject({ level: "must", kind: "hole", times: [5] });
  });

  it("a short gap, or a small picture-in-picture, does not change what counts as a hole", () => {
    expect(pictureFindings(project([track("video", [v("a", 0, 5 * S), v("b", 5.4 * S, 5 * S)])]))).toEqual([]);
    const small = project([track("overlay", [v("pip", 5 * S, 3 * S, { transform: { x: 0.3, y: 0.3, scale: 0.3, rotation: 0, opacity: 1 } })]), track("video", [v("a", 0, 5 * S), v("b", 8 * S, 5 * S)])]);
    expect(pictureFindings(small)[0]).toMatchObject({ kind: "hole" });
    const big = project([track("overlay", [v("o", 5 * S, 3 * S, { fit: "cover" })]), track("video", [v("a", 0, 5 * S), v("b", 8 * S, 5 * S)])]);
    expect(pictureFindings(big)).toEqual([]);
  });

  it("a clip longer than its footage must be fixed", () => {
    const p = project([track("video", [v("a", 0, 12 * S)])], [asset("v", { duration: 10 * S })]);
    expect(pictureFindings(p)[0]).toMatchObject({ level: "must", kind: "past-end", times: [10] });
    const fast = project([track("video", [v("a", 0, 6 * S, { speed: 2 })])], [asset("v", { duration: 10 * S })]);
    expect(pictureFindings(fast)[0]).toMatchObject({ kind: "past-end" });
  });

  it("a full-frame graphic fills a gap: films are made of them, with their own background", () => {
    const gfx = asset("gfx", { role: "graphic", path: "/x/g.webm", width: 1920, height: 1080 });
    const p = project([track("overlay", [clip({ id: "g", start: 5 * S, duration: 3 * S, assetId: "gfx" })]), track("video", [v("a", 0, 5 * S), v("b", 8 * S, 5 * S)])], [asset("v"), gfx]);
    expect(pictureFindings(p)).toEqual([]);
  });

  it("a long still image is a suggestion", () => {
    const p = project([track("video", [clip({ id: "i", start: 0, duration: 20 * S, assetId: "img" })])], [asset("img", { kind: "image", role: "image", duration: 0 })]);
    expect(pictureFindings(p)[0]).toMatchObject({ level: "suggest", kind: "still" });
  });

  it("an image with graphics going on over it is not standing still", () => {
    const image = track("video", [clip({ id: "i", start: 0, duration: 40 * S, assetId: "img" })]);
    const assets = [asset("img", { kind: "image", role: "image", duration: 0 }), asset("gfx", { role: "graphic", path: "/x/g.webm" })];
    const busy = Array.from({ length: 4 }, (_, k) => clip({ id: `g${k}`, start: k * 10 * S, duration: 8 * S, assetId: "gfx" }));
    expect(pictureFindings(project([track("overlay", busy), image], assets))).toEqual([]);
    const late = [clip({ id: "g", start: 30 * S, duration: 5 * S, assetId: "gfx" })];
    expect(pictureFindings(project([track("overlay", late), image], assets))[0]).toMatchObject({ kind: "still", times: [0] });
  });

  it("a frozen stretch counts on footage, not on stills or graphics that are meant to stand", () => {
    const p = project([
      track("overlay", [clip({ id: "g", start: 20 * S, duration: 10 * S, assetId: "gfx" })]),
      track("video", [v("a", 0, 15 * S), clip({ id: "i", start: 15 * S, duration: 20 * S, assetId: "img" })]),
    ], [asset("v"), asset("img", { kind: "image", role: "image", duration: 0 }), asset("gfx", { role: "graphic", path: "/x/g.webm" })]);
    expect(freezeFindings([{ start: 3, end: 9 }], p)[0]).toMatchObject({ level: "suggest", kind: "frozen", times: [3] });
    expect(freezeFindings([{ start: 16, end: 19 }], p)).toEqual([]);
    expect(freezeFindings([{ start: 22, end: 28 }], p)).toEqual([]);
  });

  it("footage frozen under a transparent graphic still counts", () => {
    const p = project([track("overlay", [clip({ id: "g", start: 0, duration: 10 * S, assetId: "gfx" })]), track("video", [v("a", 0, 15 * S)])], [asset("v"), asset("gfx", { role: "graphic", path: "/x/g.webm" })]);
    expect(freezeFindings([{ start: 2, end: 8 }], p)[0]).toMatchObject({ kind: "frozen" });
  });
});

describe("配乐和人声", () => {
  const steady = (rms: number, seconds = 60): Envelope => ({ step: 250_000, rms: Array.from({ length: seconds * 4 }, () => rms) });
  const mix = (settings: Record<string, unknown> = {}, music: Partial<Clip> = {}) => project([
    track("video", [clip({ id: "a", start: 0, duration: 30 * S, assetId: "v" })]),
    track("music", [clip({ id: "m", start: 0, duration: 30 * S, assetId: "song", ...music })]),
  ], [asset("v"), asset("song", { kind: "audio", role: "music" })], settings);
  const envs = (voice: number, song: number) => new Map([["v", steady(voice)], ["song", steady(song)]]);

  it("ducked music under a clear voice is fine", () => {
    const r = voiceOverMusic(mix(), envs(0.1, 0.1))!;
    expect(r.medianGap).toBeCloseTo(12, 0);
    expect(balanceFindings(r)).toEqual([]);
  });

  it("music as loud as the voice must be fixed", () => {
    const r = voiceOverMusic(mix({ ducking: false }), envs(0.1, 0.1))!;
    expect(r.medianGap).toBeCloseTo(0, 0);
    expect(balanceFindings(r)[0]).toMatchObject({ level: "must", kind: "balance" });
  });

  it("music a bit too close to the voice is a suggestion", () => {
    const r = voiceOverMusic(mix({ ducking: false }), envs(0.1, 0.05))!;
    expect(r.medianGap).toBeCloseTo(6, 0);
    expect(balanceFindings(r)[0]).toMatchObject({ level: "suggest", kind: "balance" });
  });

  it("the clip's own volume counts", () => {
    const r = voiceOverMusic(mix({ ducking: false }, { volume: 0.1 }), envs(0.1, 0.1))!;
    expect(r.medianGap).toBeCloseTo(20, 0);
  });

  it("no music or no speech: nothing to compare", () => {
    const none = project([track("video", [clip({ id: "a", start: 0, duration: 30 * S, assetId: "v" })])]);
    expect(voiceOverMusic(none, new Map([["v", steady(0.1)]]))).toBeNull();
    expect(voiceOverMusic(mix(), envs(0, 0.1))).toBeNull();
  });
});

describe("不用管", () => {
  it("a suggestion the user set aside for this project is not raised again; a must always is", async () => {
    const p = project([track("caption", [clip({ id: "a", start: 12 * S, duration: 0.8 * S, text: "这一句话有整整十六个字根本读不完呢" })]), track("video", [clip({ id: "b", start: 3 * S, duration: 20 * S, assetId: "v" })])], [asset("v")], { checkupIgnored: ["reading", "hole"] });
    const stop = new AbortController();
    stop.abort();
    const r = await runCheckup(p, { signal: stop.signal });
    expect(r.suggest.map((f) => f.kind)).not.toContain("reading");
    expect(r.must.map((f) => f.kind)).toContain("hole");
  });
});

describe("时间到了", () => {
  it("keeps what it found and says the rest was not looked at", async () => {
    const stop = new AbortController();
    stop.abort();
    const p = project([track("video", [clip({ id: "a", start: 0, duration: 5 * S, assetId: "v" }), clip({ id: "b", start: 8 * S, duration: 5 * S, assetId: "v" })])]);
    const r = await runCheckup(p, { signal: stop.signal });
    expect(r.must[0]).toMatchObject({ kind: "hole" });
    expect(r.ok).toBe(false);
    expect(r.skipped).toContainEqual({ name: "文字位置", why: "时间到了，没查完", failed: true });
  });
});

describe("报告", () => {
  const suggest = { level: "suggest" as const, kind: "edge" as const, title: "文字贴边", detail: "", count: 1, times: [1] };
  const must = { ...suggest, level: "must" as const, kind: "outside" as const };

  it("ok means nothing must be fixed; suggestions do not fail it", () => {
    expect(buildReport([suggest], ["位置"], [])).toMatchObject({ ok: true, must: [], suggest: [suggest] });
    expect(buildReport([suggest, must], [], [{ name: "人脸", why: "这台电脑不支持" }])).toMatchObject({ ok: false, must: [must], suggest: [suggest], skipped: [{ name: "人脸" }] });
  });

  it("a part that does not apply is no problem, a part that broke is not a pass", () => {
    expect(buildReport([], ["位置"], [{ name: "配乐和人声", why: "没有配乐" }]).ok).toBe(true);
    expect(buildReport([], ["位置"], [{ name: "文字位置", why: "时间到了", failed: true }]).ok).toBe(false);
  });
});
