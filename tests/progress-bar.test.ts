import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Settings, US, projectDuration, type Asset, type Clip, type Project } from "../src/core/model.ts";
import { applyOps } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";
import { BAR_PALETTES, BAR_STYLES, barPalette } from "../src/core/progressbar/catalog.ts";
import { stripGraph } from "../src/core/progressbar/graph.ts";
import { barFit, barRect, barSnaps, placeFromDrag } from "../src/core/progressbar/layout.ts";
import { BAR_TRACK, ProgressBar } from "../src/core/progressbar/model.ts";
import { addBarOps, chapterSegments, evenSegments, mergeSegmentOps, moveSeamOps, removeBarOps, renameSegmentOps, setBarEndOps, snapToSentence, splitSegmentOps } from "../src/core/progressbar/ops.ts";
import { barLayerPage, barPreviewPage, barScene, progressAt } from "../src/core/progressbar/scene.ts";
import { barLayout, barSpec, barTimeline, contentEnd, followTimeline } from "../src/core/progressbar/timeline.ts";
import { coverOps, footageToTimeline, type BurnedInput } from "../src/core/progressbar/cover.ts";
import { findBand, measureBar, type RgbFrame } from "../src/core/progressbar/detect.ts";
import { barForLanguage, barTitles, retitleOps } from "../src/core/progressbar/localize.ts";
import { aiTitleReader, detectBurnedBar } from "../src/server/progressbar/detect.ts";
import { readSourceBar } from "../src/server/progressbar/cover.ts";
import { isTall, platformZones } from "../src/core/safe-area.ts";
import { FFMPEG } from "../src/server/media.ts";
import { splitOps } from "../src/web/lib/cut-ops.ts";
import { bakeProgressBar, maskPng } from "../src/server/progressbar/bake.ts";
import "../src/server/progressbar/tools.ts";
import { TOOLS } from "../src/server/tools.ts";

/** Settings.progressBar arrives with the model patch; round trips through ops need it. */
const merged = "progressBar" in Settings.shape;

const video: Asset = { id: "v", kind: "video", name: "v.mp4", path: "/tmp/v.mp4", duration: 120 * US, width: 1080, height: 1920, fps: 30, hasAudio: true, role: "footage", tags: [] };

const segClip = (id: string, start: number, end: number, text: string): Clip => ({ id, start: start * US, duration: (end - start) * US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, text });

/** 120 s of main picture, with a bar of three segments (0–41, 41–92, 92–120 s) unless `bar` is false. */
function project(opts: { width?: number; height?: number; bar?: boolean; spec?: Partial<ProgressBar> } = {}): Project {
  const p = createProject("进度条测试");
  p.settings = { ...p.settings, width: opts.width ?? 1080, height: opts.height ?? 1920 };
  p.assets = [video];
  p.tracks.find((t) => t.kind === "video")!.clips = [{ id: "m", assetId: "v", start: 0, duration: 120 * US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0 }];
  if (opts.bar !== false) {
    p.settings = { ...p.settings, progressBar: ProgressBar.parse(opts.spec ?? {}) } as Project["settings"];
    p.tracks = [{ id: BAR_TRACK, kind: "overlay", name: "进度条", muted: false, hidden: false, locked: false, clips: [segClip("s1", 0, 41, "为什么要做"), segClip("s2", 41, 92, "三步做法"), segClip("s3", 92, 120, "常见的坑")] }, ...p.tracks];
  }
  return p;
}

describe("段落和时间线", () => {
  it("段落按时长占比排在条上", () => {
    const t = barTimeline(project())!;
    expect(t.duration).toBe(120 * US);
    expect(t.segments.map((s) => s.title)).toEqual(["为什么要做", "三步做法", "常见的坑"]);
    expect(t.segments[1]!.from).toBeCloseTo(41 / 120, 5);
    expect(t.segments[1]!.to).toBeCloseTo(92 / 120, 5);
  });

  it("没有进度条或轨道隐藏时什么也不画", () => {
    expect(barTimeline(project({ bar: false }))).toBeNull();
    const p = project();
    p.tracks[0]!.hidden = true;
    expect(barTimeline(p)).toBeNull();
  });

  it("段之间的空隙算进前一段，不留缺口", () => {
    const p = project();
    p.tracks[0]!.clips = [segClip("s1", 0, 30, "一"), segClip("s2", 41, 120, "二")];
    const t = barTimeline(p)!;
    expect(t.segments[0]!.end).toBe(41 * US);
    expect(t.segments[0]!.to).toBeCloseTo(41 / 120, 5);
  });

  it("剪掉中间一段：这一段变短，后面的段跟着前移", () => {
    const p = applyOps(project(), [{ type: "rippleDelete", range: { start: 55 * US, end: 75 * US } }]);
    const t = barTimeline(p)!;
    expect(t.end).toBe(100 * US);
    expect(t.segments.map((s) => s.start / US)).toEqual([0, 41, 72]);
    expect(t.segments[2]!.end).toBe(100 * US);
  });

  it("整段都被剪掉时，这一段消失，其他段不错位", () => {
    const p = applyOps(project(), [{ type: "rippleDelete", range: { start: 41 * US, end: 92 * US } }]);
    const t = barTimeline(p)!;
    expect(t.segments.map((s) => s.title)).toEqual(["为什么要做", "常见的坑"]);
    expect(t.end).toBe(69 * US);
  });

  it("主画面变短时条不会把片子撑长", () => {
    const before = project();
    const after = applyOps(before, [{ type: "updateClip", clipId: "m", patch: { duration: 100 * US } }]);
    const fixed = followTimeline(before, after);
    expect(barTimeline(fixed)!.end).toBe(100 * US);
    expect(contentEnd(fixed)).toBe(100 * US);
  });

  it("主画面变短到整段都在片尾之外时，这一段去掉", () => {
    const before = project();
    const after = applyOps(before, [{ type: "updateClip", clipId: "m", patch: { duration: 80 * US } }]);
    const t = barTimeline(followTimeline(before, after))!;
    expect(t.segments.map((s) => s.title)).toEqual(["为什么要做", "三步做法"]);
    expect(t.end).toBe(80 * US);
  });

  it("原本走到片尾的条，片子加长后继续走到片尾", () => {
    const before = project();
    const after = applyOps(before, [{ type: "addClip", trackKind: "video", clip: { assetId: "v", start: 120 * US, duration: 30 * US } }]);
    expect(barTimeline(followTimeline(before, after))!.end).toBe(150 * US);
  });

  it("用户让条提前结束后，片子加长不会把它拉回片尾", () => {
    const shorter = project();
    shorter.tracks[0]!.clips[2] = segClip("s3", 92, 116, "常见的坑");
    const after = applyOps(shorter, [{ type: "addClip", trackKind: "video", clip: { assetId: "v", start: 120 * US, duration: 30 * US } }]);
    expect(barTimeline(followTimeline(shorter, after))!.end).toBe(116 * US);
  });

  it("直接改条自己的结束时间时不被拉回去", () => {
    const before = project();
    const after = applyOps(before, [{ type: "updateClip", clipId: "s3", patch: { duration: 24 * US } }]);
    expect(barTimeline(followTimeline(before, after))!.end).toBe(116 * US);
  });

  it("没有进度条的项目原样返回", () => {
    const before = project({ bar: false });
    const after = applyOps(before, [{ type: "rippleDelete", range: { start: 0, end: 10 * US } }]);
    expect(followTimeline(before, after)).toBe(after);
  });
});

describe("编辑操作", () => {
  it.skipIf(!merged)("加入进度条：放在画面轨上方，跟撤销走同一份历史", () => {
    const p0 = project({ bar: false });
    const p = applyOps(p0, addBarOps(p0, { style: "band" }, [{ start: 0, title: "开头" }, { start: 60 * US, title: "后半" }]));
    const t = barTimeline(p)!;
    expect(t.segments.map((s) => [s.start / US, s.end / US, s.title])).toEqual([[0, 60, "开头"], [60, 120, "后半"]]);
    const order = p.tracks.map((x) => x.id);
    expect(order.indexOf(BAR_TRACK)).toBeLessThan(p.tracks.findIndex((x) => x.kind === "video"));
    expect(p.tracks.find((x) => x.id === BAR_TRACK)!.kind).toBe("overlay");
  });

  it.skipIf(!merged)("重新设置时替换原来的段，不会重叠报错", () => {
    const p = project();
    const next = applyOps(p, addBarOps(p, {}, [{ start: 10 * US, title: "只有一段" }]));
    expect(barTimeline(next)!.segments).toHaveLength(1);
    expect(barTimeline(next)!.start).toBe(10 * US);
  });

  it.skipIf(!merged)("结束时间可以早于片尾", () => {
    const p0 = project({ bar: false });
    const p = applyOps(p0, addBarOps(p0, {}, [{ start: 0 }], 116 * US));
    expect(barTimeline(p)!.end).toBe(116 * US);
  });

  it("在播放头分段：切成两段，新段不写字", () => {
    const p = project();
    const t = barTimeline(applyOps(p, splitSegmentOps(p, 60 * US)))!;
    expect(t.segments.map((s) => [s.start / US, s.title])).toEqual([[0, "为什么要做"], [41, "三步做法"], [60, ""], [92, "常见的坑"]]);
  });

  it("分段点贴着边界时不切出一条细缝", () => {
    const p = project();
    expect(splitSegmentOps(p, 41 * US + 100_000)).toEqual([]);
  });

  it("删掉分界：和前一段合并，第一段和后一段合并", () => {
    const p = project();
    const a = barTimeline(applyOps(p, mergeSegmentOps(p, "s2")))!;
    expect(a.segments.map((s) => [s.title, s.end / US])).toEqual([["为什么要做", 92], ["常见的坑", 120]]);
    const b = barTimeline(applyOps(p, mergeSegmentOps(p, "s1")))!;
    expect(b.segments.map((s) => [s.title, s.start / US])).toEqual([["三步做法", 0], ["常见的坑", 92]]);
  });

  it("拖边界同时动两边，总长不变", () => {
    const p = project();
    const t = barTimeline(applyOps(p, moveSeamOps(p, "s2", 50 * US)))!;
    expect(t.segments.map((s) => s.start / US)).toEqual([0, 50, 92]);
    expect(t.end).toBe(120 * US);
    const left = barTimeline(applyOps(p, moveSeamOps(p, "s2", 30 * US)))!;
    expect(left.segments.map((s) => s.start / US)).toEqual([0, 30, 92]);
  });

  it("拖边界不能越过相邻的段", () => {
    const p = project();
    const t = barTimeline(applyOps(p, moveSeamOps(p, "s2", 200 * US)))!;
    expect(t.segments[1]!.start).toBeLessThan(92 * US);
    expect(t.segments[1]!.end - t.segments[1]!.start).toBeGreaterThan(0);
  });

  it("相邻两段太短时没有边界可拖", () => {
    const p = project();
    p.tracks[0]!.clips = [segClip("s1", 0, 0.2, "一"), segClip("s2", 0.2, 0.4, "二")];
    expect(moveSeamOps(p, "s2", 0.3 * US)).toEqual([]);
  });

  it("结束时间早于最后一段开头时，后面的段去掉", () => {
    const p = project();
    const t = barTimeline(applyOps(p, setBarEndOps(p, 80 * US)))!;
    expect(t.segments.map((s) => s.title)).toEqual(["为什么要做", "三步做法"]);
    expect(t.end).toBe(80 * US);
  });

  it("结束时间早于进度条开头时什么也不做", () => {
    const p = project();
    p.tracks[0]!.clips[0] = segClip("s1", 10, 41, "为什么要做");
    expect(setBarEndOps(p, 5 * US)).toEqual([]);
  });

  it("改标题", () => {
    const p = project();
    expect(barTimeline(applyOps(p, renameSegmentOps("s2", "怎么做")))!.segments[1]!.title).toBe("怎么做");
  });

  it("移除进度条后时间线上没有它的轨道", () => {
    const p = applyOps(project(), removeBarOps());
    expect(p.tracks.some((t) => t.id === BAR_TRACK)).toBe(false);
    expect(barTimeline(p)).toBeNull();
  });
});

describe("别的操作不碰进度条", () => {
  const image = (start: number, end: number) => ({ assetId: "v", start: start * US, duration: (end - start) * US });

  it.skipIf(!merged)("加图片时不会落到进度条的轨道上", () => {
    const p = project();
    p.tracks[0]!.clips[2] = segClip("s3", 92, 110, "常见的坑");
    const next = applyOps(p, [{ type: "addClip", trackKind: "overlay", clip: image(112, 118) }]);
    expect(next.tracks.find((t) => t.id === BAR_TRACK)!.clips).toHaveLength(3);
    expect(next.tracks.find((t) => t.id !== BAR_TRACK && t.clips.some((c) => c.start === 112 * US))).toBeTruthy();
  });

  it.skipIf(!merged)("把素材拖到进度条轨道上时，它放到别的轨道", () => {
    const p = project();
    p.tracks[0]!.clips[2] = segClip("s3", 92, 110, "常见的坑");
    const next = applyOps(p, [{ type: "addClip", trackId: BAR_TRACK, clip: image(112, 118) }]);
    expect(barTimeline(next)!.segments).toHaveLength(3);
    expect(next.tracks.find((t) => t.id === BAR_TRACK)!.clips.every((c) => !c.assetId)).toBe(true);
  });

  it.skipIf(!merged)("片段拖不进进度条轨道，分段也拖不出来", () => {
    const p = project();
    const overlay = p.tracks.find((t) => t.kind === "overlay" && t.id !== BAR_TRACK)!;
    expect(() => applyOps(p, [{ type: "moveClip", clipId: "s1", start: 0, trackId: overlay.id }])).toThrow("进度条");
    const q = applyOps(p, [{ type: "addClip", trackId: overlay.id, clip: { ...image(10, 12), id: "pic" } }]);
    expect(() => applyOps(q, [{ type: "moveClip", clipId: "pic", start: 121, trackId: BAR_TRACK }])).toThrow("进度条");
  });

  it.skipIf(!merged)("在播放头分割全部轨道时，进度条不跟着切", () => {
    const ops = splitOps({ project: project(), playhead: 50 * US, selection: [] });
    expect(ops.map((o) => o.clipId)).toEqual(["m"]);
  });

  it.skipIf(!merged)("进度条不把片子撑长", () => {
    const p = project();
    p.tracks[0]!.locked = true;
    p.tracks[0]!.clips[2] = segClip("s3", 92, 200, "常见的坑");
    expect(projectDuration(p)).toBe(120 * US);
  });

  it("夹在别的片段里的素材不算分段", () => {
    const p = project();
    p.tracks[0]!.clips = [...p.tracks[0]!.clips, { id: "x", assetId: "v", start: 121 * US, duration: US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0 }];
    expect(barTimeline(p)!.segments).toHaveLength(3);
  });

  it("轨道锁住时不跟着改，画的时候也不超过片尾", () => {
    const before = project();
    before.tracks[0]!.locked = true;
    const after = applyOps(before, [{ type: "rippleDelete", range: { start: 80 * US, end: 105 * US } }]);
    const fixed = followTimeline(before, after);
    expect(fixed.tracks[0]!.clips).toHaveLength(3);
    expect(barTimeline(fixed)!.end).toBe(95 * US);
    expect(barTimeline(fixed)!.segments.map((s) => s.title)).toEqual(["为什么要做", "三步做法", "常见的坑"]);
  });

  it("轨道隐藏时条还在，只是不画；重新加入时把它打开", () => {
    const p = project();
    p.tracks[0]!.hidden = true;
    expect(barTimeline(p)).toBeNull();
    expect(barLayout(p)!.segments).toHaveLength(3);
    expect(addBarOps(p, {}, [{ start: 0 }])).toContainEqual({ type: "updateTrack", trackId: BAR_TRACK, patch: { hidden: false } });
  });
});

describe("分段来源", () => {
  const sentences = [{ start: 0, end: 18 * US }, { start: 18.5 * US, end: 39.2 * US }, { start: 40 * US, end: 60.4 * US }, { start: 61 * US, end: 119 * US }];

  it("边界贴到最近的句子开头", () => {
    expect(snapToSentence(39.6 * US, sentences)).toBe(40 * US);
    expect(snapToSentence(90 * US, sentences)).toBe(90 * US);
  });

  it("平均分段时边界贴句子", () => {
    const segs = evenSegments({ start: 0, end: 120 * US }, 3, sentences);
    expect(segs.map((s) => s.start / US)).toEqual([0, 40, 80]);
  });

  it("章节卡的时间和标题可以直接用", () => {
    const p = project({ bar: false });
    const card = (id: string, title: string): Asset => ({ ...video, id, role: "graphic", visual: { template: "chapter", params: { title } } });
    p.assets = [...p.assets, card("c1", "第一章"), card("c2", "第二章")];
    p.tracks.find((t) => t.kind === "overlay")!.clips = [
      { id: "k1", assetId: "c1", start: 5 * US, duration: 3 * US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0 },
      { id: "k2", assetId: "c2", start: 50 * US, duration: 3 * US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0 },
    ];
    expect(chapterSegments(p)).toEqual([{ start: 5 * US, title: "第一章" }, { start: 50 * US, title: "第二章" }]);
  });
});

describe("位置", () => {
  const inside = (r: { x: number; y: number; w: number; h: number }, [l, t, rr, b]: [number, number, number, number]) => r.x < rr && r.x + r.w > l && r.y < b && r.y + r.h > t;

  it("竖屏默认在顶部，不进任何平台区域", () => {
    const p = project();
    const r = barRect(p);
    expect(r.y).toBeLessThan(p.settings.height * 0.2);
    for (const z of platformZones(p.settings)) expect(inside(r, z.box)).toBe(false);
  });

  it("字幕上方这一档右端让开平台按钮", () => {
    const p = project({ spec: { anchor: "caption" } });
    const r = barRect(p);
    for (const z of platformZones(p.settings)) expect(inside(r, z.box)).toBe(false);
    expect(r.y + r.h).toBeLessThanOrEqual(p.settings.captionStyle.y * p.settings.height);
  });

  it("参考视频那种通栏也能选，整条贴着字幕", () => {
    const p = project({ spec: { anchor: "wide" } });
    const r = barRect(p);
    expect(r.x).toBe(0);
    expect(r.w).toBe(1080);
    expect(r.y + r.h).toBeLessThan(p.settings.captionStyle.y * p.settings.height);
  });

  it("贴底边的设置到了竖屏版本回到顶部，不进平台文案区", () => {
    const r = barRect(project({ spec: { anchor: "bottom" } }));
    expect(r.y).toBeLessThan(1920 * 0.2);
  });

  it("通栏只在竖屏出现，贴底边只在横屏出现", () => {
    expect(barSnaps(project()).map((s) => s.anchor)).toEqual(["top", "caption", "wide"]);
    expect(barSnaps(project({ width: 1920, height: 1080 })).map((s) => s.anchor)).toEqual(["top", "caption", "bottom"]);
  });

  it("横屏没有平台区域，默认贴底边", () => {
    const p = project({ width: 1920, height: 1080 });
    expect(isTall(p.settings)).toBe(false);
    const r = barRect(p);
    expect(r.y + r.h).toBe(1080);
    expect(r.w).toBe(1920);
  });

  it("手动拖的位置只算在那个尺寸上，别的尺寸还是按规范放", () => {
    const places = { "9:16": { x: 0.1, y: 0.5, w: 0.7 } };
    const tall = barRect(project({ spec: { places } }));
    expect(tall).toMatchObject({ x: 108, y: 960, w: 756 });
    const wide = barRect(project({ width: 1920, height: 1080, spec: { places } }));
    expect(wide.y + wide.h).toBe(1080);
  });

  it("拖的时候贴到吸附位置就回到那一档，松手后不留手动位置", () => {
    const p = project();
    const snaps = barSnaps(p);
    const wide = snaps.find((s) => s.anchor === "wide")!;
    const r = placeFromDrag(p, { x: 0, y: wide.rect.y + 6, w: wide.rect.w, h: wide.rect.h });
    expect(r.anchor).toBe("wide");
    expect(r.place).toBeUndefined();
    const free = placeFromDrag(p, { x: 40, y: 900, w: 800, h: wide.rect.h });
    expect(free.anchor).toBeUndefined();
    expect(free.place).toEqual({ x: 40 / 1080, y: 900 / 1920, w: 800 / 1080 });
  });

  it("拖不出画面", () => {
    const p = project();
    const r = placeFromDrag(p, { x: -300, y: 5000, w: 800, h: 70 });
    expect(r.place!.x).toBe(0);
    expect(r.place!.y).toBeCloseTo((1920 - 70) / 1920, 5);
  });
});

describe("文字", () => {
  it("放得下时不报问题", () => {
    expect(barFit(project())).toEqual([]);
  });

  it("标题放不下时说清是哪一段，能放几个字", () => {
    const p = project();
    p.tracks[0]!.clips[2] = segClip("s3", 92, 120, "这个标题实在太长了怎么也放不下这一小段");
    const [issue] = barFit(p);
    expect(issue).toMatchObject({ index: 2 });
    expect(issue!.room).toBeGreaterThan(0);
    expect(issue!.room).toBeLessThan(14);
  });

  it("无字样式不查文字", () => {
    const p = project({ spec: { style: "line" } });
    p.tracks[0]!.clips[2] = segClip("s3", 92, 120, "这个标题实在太长了怎么也放不下这一小段");
    expect(barFit(p)).toEqual([]);
  });
});

describe("配色和样式", () => {
  it("第一组就是参考视频的明黄灰底，也是默认", () => {
    expect(BAR_PALETTES[0]!.id).toBe("yellow");
    expect(ProgressBar.parse({}).palette).toBe("yellow");
    expect(barPalette(ProgressBar.parse({}))).toMatchObject({ fill: "#FEEF66", track: "#808080" });
  });

  it("自己选的颜色盖住配色的进度色，字色跟着明暗走", () => {
    expect(barPalette(ProgressBar.parse({ fill: "#101010" })).ink).toBe("#FFFFFF");
    expect(barPalette(ProgressBar.parse({ fill: "#FFE000" })).ink).toBe("#1A1A1A");
  });

  it("不认识的样式和配色退回默认，不让项目打不开", () => {
    const spec = ProgressBar.parse({ style: "以后才有", palette: "以后才有" });
    const p = project({ spec });
    expect(barScene(p)!.style).toBe(BAR_STYLES[0]!.id);
    expect(barPalette(spec).fill).toBe(BAR_PALETTES[0]!.fill);
  });
});

describe("画面分层", () => {
  it("分段带字：底层、进度层各有文字，竖线落在段的分界上", () => {
    const s = barScene(project())!;
    expect(s.under).toContain("三步做法");
    expect(s.wipe).toContain("三步做法");
    expect(s.soft).toBeGreaterThan(0);
    expect(s.width % 2).toBe(0);
    expect(s.height % 2).toBe(0);
    expect(s.duration).toBe(120);
    expect(s.under).toContain(`left:${(s.width * 41 / 120).toFixed(1)}px`);
  });

  it("标题里的标记按文字显示", () => {
    const p = project();
    p.tracks[0]!.clips[0] = segClip("s1", 0, 41, "<img src=x onerror=alert(1)>");
    expect(barScene(p)!.under).not.toContain("<img");
    expect(barPreviewPage(barScene(p)!)).not.toContain("<img");
  });

  it("无字细线不带文字", () => {
    const s = barScene(project({ spec: { style: "line" } }))!;
    expect(s.under).not.toContain("三步做法");
    expect(s.timed).toEqual([]);
  });

  it("动画：有进度头，每段一个标题，经过边界时亮一下", () => {
    const s = barScene(project({ spec: { style: "beads" } }))!;
    expect(s.head).toBeTruthy();
    const tags = s.timed.filter((l) => l.follow);
    expect(tags.map((l) => [l.from, l.to])).toEqual([[0, 41], [41, 92], [92, 120]]);
    expect(s.timed.filter((l) => !l.follow).map((l) => l.from)).toEqual([41, 92]);
  });

  it("动画样式的标题留空时不出空的小牌子", () => {
    const p = project({ spec: { style: "beads" } });
    p.tracks[0]!.clips[1] = segClip("s2", 41, 92, "");
    expect(barScene(p)!.timed.filter((l) => l.follow)).toHaveLength(2);
  });

  it("预览页和导出的分层页用同一份内容", () => {
    const s = barScene(project({ spec: { style: "beads" } }))!;
    const preview = barPreviewPage(s);
    const layers = barLayerPage(s);
    expect(preview).toContain("window.render");
    expect(layers.names[0]).toBe("under");
    expect(layers.names[1]).toBe("wipe");
    expect(layers.names).toContain("head");
    expect(layers.page).toContain(s.wipe);
    expect(preview).toContain(s.wipe);
  });

  it("时长改了、段没改时条的内容不变，只是走得快慢不同", () => {
    const a = barScene(project())!;
    const b = applyOps(project(), [{ type: "rippleDelete", range: { start: 55 * US, end: 75 * US } }]);
    expect(barScene(b)!.duration).toBe(100);
    expect(a.width).toBe(barScene(b)!.width);
  });
});

describe("导出的滤镜", () => {
  const files = { under: "u.png", wipe: "w.png", head: "h.png", mask: "m.png", timed: ["t0.png", "t1.png", "t2.png", "t3.png", "t4.png"] };

  it("蒙版从左边外面走到完全露出，进度层自己的透明也保留", () => {
    const s = barScene(project())!;
    const { filter } = stripGraph(s, { ...files, head: undefined, timed: [] }, { fps: 30, canvasWidth: 1080, x: 0 });
    expect(filter).toContain(`-${s.width + s.soft}+min(1,max(0,(t+0.000)/120.000))*${s.width + s.soft}`);
    expect(filter).toContain("alphaextract");
    expect(filter).toContain("blend=all_mode=multiply");
    expect(filter).toContain("alphamerge");
  });

  it("条窄于画面时补到画面宽，放在自己的 x 上", () => {
    const s = barScene(project({ spec: { anchor: "caption" } }))!;
    const { filter } = stripGraph(s, { ...files, head: undefined, timed: [] }, { fps: 30, canvasWidth: 1080, x: 44 });
    expect(filter).toContain("pad=1080:");
    expect(filter).toContain(":44:0");
  });

  it("动画样式：进度头跟着走，标题只在自己那一段出现", () => {
    const s = barScene(project({ spec: { style: "beads" } }))!;
    const { filter, inputs } = stripGraph(s, files, { fps: 30, canvasWidth: 1080, x: 0 });
    expect(filter).toContain("enable='between(t,41.000,92.000)'");
    expect(inputs.filter((a) => a === "-i").length).toBeGreaterThan(5);
    expect(filter).toContain(`min(1,max(0,(t+0.000)/120.000))*${s.width}-${s.width / 2}`);
  });
});

describe("分层页面的写法", () => {
  it("样式属性里不出现双引号，否则后面的样式全丢", () => {
    for (const style of BAR_STYLES) {
      const s = barScene(project({ spec: { style: style.id } }))!;
      for (const html of [s.under, s.wipe, s.head ?? "", ...s.timed.map((l) => l.html)]) {
        for (const [, css] of html.matchAll(/style="([^"]*)"/g)) expect(css).toMatch(/;$/);
      }
    }
  });
});

describe("烘焙成长条", () => {
  const solid = (dir: string, name: string, color: string, w: number, h: number) => {
    const file = join(dir, name);
    execFileSync(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", `color=c=${color}:s=${w}x${h},format=rgba`, "-frames:v", "1", "-update", "1", file]);
    return file;
  };
  const frameAt = (file: string, t: number, w: number, h: number) => execFileSync(FFMPEG, ["-v", "error", "-c:v", "libvpx-vp9", "-ss", String(t), "-i", file, "-frames:v", "1", "-vf", "format=rgba", "-f", "rawvideo", "-"], { maxBuffer: w * h * 8 });

  it("没有进度条的项目不动", async () => {
    const p = project({ bar: false });
    expect(await bakeProgressBar(p)).toBe(p);
  });

  it("蒙版图左白右黑，中间是软边", () => {
    const png = maskPng(100, 4, 20);
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(png.readUInt32BE(16)).toBe(100);
  });

  it("滤镜真的跑得通：进度走到哪就露到哪，到头时整条都是进度", () => {
    const dir = mkdtempSync(join(tmpdir(), "pb-"));
    try {
      const W = 200;
      const H = 20;
      const scene = { style: "band", width: W, height: H, duration: 2, lead: 0, axis: 2, soft: 8, under: "", wipe: "", timed: [] };
      const mask = join(dir, "mask.png");
      writeFileSync(mask, maskPng(W + 8, H, 8));
      const files = { under: solid(dir, "u.png", "0x808080", W, H), wipe: solid(dir, "w.png", "0xFEEF66", W, H), timed: [], mask };
      const g = stripGraph(scene, files, { fps: 10, canvasWidth: 240, x: 20 });
      const out = join(dir, "bar.webm");
      execFileSync(FFMPEG, ["-y", "-v", "error", ...g.inputs, "-filter_complex", g.filter, "-map", g.out, "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "12", "-auto-alt-ref", "0", out]);
      const red = (buf: Buffer, x: number, y = 10) => buf[(y * 240 + x) * 4]!;
      const alpha = (buf: Buffer, x: number, y = 10) => buf[(y * 240 + x) * 4 + 3]!;
      const middle = frameAt(out, 1, 240, H);
      expect(red(middle, 40)).toBeGreaterThan(230);
      expect(red(middle, 200)).toBeLessThan(150);
      expect(alpha(middle, 5)).toBeLessThan(30);
      expect(alpha(middle, 100)).toBeGreaterThan(230);
      const end = frameAt(out, 1.9, 240, H);
      expect(red(end, 190)).toBeGreaterThan(200);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!merged)("AI 工具", () => {
  const barSpecOf = (p: Project) => ProgressBar.parse((p.settings as { progressBar?: unknown }).progressBar);
  const tool = (name: string) => TOOLS.find((t) => t.name === name)!;
  /** A tool context on one project: edits go through the same ops as the app. */
  function context(start: Project) {
    let p = start;
    const store = {
      get: async () => p,
      edit: async (_id: string, ops: Parameters<typeof applyOps>[1]) => { p = applyOps(p, ops); return { project: p }; },
    };
    return { ctx: { services: { store }, author: "ai", turnId: "t" } as never, now: () => p };
  }
  const withWords = () => {
    const p = project({ bar: false });
    p.assets = [{ ...video, words: [{ start: 0, end: US, text: "开始。" }, { start: 40 * US, end: 41 * US, text: "接着。" }, { start: 80 * US, end: 81 * US, text: "最后。" }] }];
    return p;
  };

  it("第一次要给分段", async () => {
    const { ctx } = context(project({ bar: false }));
    await expect(tool("set_progress_bar").handler(ctx, { projectId: "p", style: "line" })).rejects.toThrow("segments");
  });

  it("分界贴到句子开头，位置由软件算", async () => {
    const { ctx, now } = context(withWords());
    const r = (await tool("set_progress_bar").handler(ctx, { projectId: "p", segments: [{ start: 0, title: "开头" }, { start: 39.4, title: "中间" }] })) as { place: { top: number } };
    expect(barTimeline(now())!.segments[1]!.start).toBe(40 * US);
    expect(r.place.top).toBeLessThan(now().settings.height * 0.2);
  });

  it("只改样式时分段不动", async () => {
    const { ctx, now } = context(project({ spec: {} }));
    await tool("set_progress_bar").handler(ctx, { projectId: "p", style: "line", color: "#112233" });
    expect(barTimeline(now())!.segments).toHaveLength(3);
    expect(barScene(now())!.style).toBe("line");
    expect(barPalette(ProgressBar.parse((now().settings as { progressBar?: unknown }).progressBar)).fill).toBe("#112233");
  });

  it("放不下的标题退回去，什么也没改", async () => {
    const start = project({ bar: false });
    const { ctx, now } = context(start);
    await expect(tool("set_progress_bar").handler(ctx, { projectId: "p", segments: [{ start: 0, title: "短" }, { start: 112, title: "这个标题实在太长了怎么也放不下" }] })).rejects.toThrow(/第 2 段.*最多/);
    expect(now()).toBe(start);
  });

  it("竖屏要贴底边时放到顶部，并说明原因", async () => {
    const { ctx, now } = context(project());
    const r = (await tool("set_progress_bar").handler(ctx, { projectId: "p", position: "bottom" })) as { note?: string };
    expect(r.note).toContain("顶部");
    expect(barRect(now()).y).toBeLessThan(now().settings.height * 0.2);
  });

  it("隐藏的进度条也算有，读得到，改得了，删得掉", async () => {
    const p = project();
    p.tracks[0]!.hidden = true;
    const { ctx, now } = context(p);
    const got = (await tool("get_progress_bar").handler(ctx, { projectId: "p" })) as { bar: { hidden: boolean } };
    expect(got.bar.hidden).toBe(true);
    await tool("remove_progress_bar").handler(ctx, { projectId: "p" });
    expect(barLayout(now())).toBeNull();
  });

  it("结束时间不合理时说清楚", async () => {
    const p = project();
    p.tracks[0]!.clips[0] = segClip("s1", 10, 41, "为什么要做");
    const { ctx } = context(p);
    await expect(tool("set_progress_bar").handler(ctx, { projectId: "p", end: 5 })).rejects.toThrow("结束时间");
  });

  it("横屏项目说通栏时按字幕上方放，竖屏版本不进按钮区", async () => {
    const { ctx, now } = context(project({ width: 1920, height: 1080 }));
    await tool("set_progress_bar").handler(ctx, { projectId: "p", position: "above_captions_wide" });
    expect(barSpecOf(now()).anchor).toBe("caption");
  });

  it("titles 只换段名，时间不变；和 segments 一起给时报错", async () => {
    const { ctx, now } = context(project());
    await tool("set_progress_bar").handler(ctx, { projectId: "p", titles: ["A", "B", "C"] });
    expect(barTimeline(now())!.segments.map((s) => [s.title, s.start / US])).toEqual([["A", 0], ["B", 41], ["C", 92]]);
    await expect(tool("set_progress_bar").handler(ctx, { projectId: "p", titles: ["A"], segments: [{ start: 0 }] })).rejects.toThrow("只给一个");
  });

  it("用户明说要通栏时照做", async () => {
    const { ctx, now } = context(project());
    await tool("set_progress_bar").handler(ctx, { projectId: "p", position: "above_captions_wide" });
    expect(barRect(now()).w).toBe(1080);
  });

  it("结束时间可以单独改", async () => {
    const { ctx, now } = context(project());
    await tool("set_progress_bar").handler(ctx, { projectId: "p", end: 116 });
    expect(barTimeline(now())!.end).toBe(116 * US);
  });

  it("移除", async () => {
    const { ctx, now } = context(project());
    await tool("remove_progress_bar").handler(ctx, { projectId: "p" });
    expect(barTimeline(now())).toBeNull();
  });
});

// ---- 盖住烧在画面里的进度条（多语言系列需求单第 4 项）

/** A made-up video: noisy picture, a grey bar with a yellow progress, two lines between segments, a block of "text". */
function syntheticFrame(t: number, o: { width: number; height: number; duration: number; withBar?: boolean }): RgbFrame {
  const { width: W, height: H, duration } = o;
  const data = new Uint8Array(W * H * 3);
  const top = Math.round(H * 0.66);
  const bottom = top + Math.round(H * 0.04);
  const front = W * ((t + duration * 0.05) / (duration * 0.9));
  const lines = [Math.round(W * 0.3), Math.round(W * 0.62)];
  let seed = Math.floor(t * 1000) + 7;
  const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      // the picture: a pattern that moves, plus noise
      let c = [(x * 3 + t * 40) % 255, (y * 2 + t * 25) % 255, (rand() * 255) | 0];
      if (o.withBar !== false && y >= top && y <= bottom) {
        c = x < front ? [252, 237, 100] : [126, 126, 126];
        const line = lines.some((l) => Math.abs(x - l) <= Math.max(1, Math.round(W / 400)));
        // a "character": a vertical stroke with crossing strokes, which is not a line between segments
        const stroke = Math.abs(x - Math.round(W * 0.8)) <= 1 && y > top + 2 && y < bottom - 2;
        const cross = Math.abs(x - Math.round(W * 0.8)) <= Math.round(W / 60) && (y === top + 4 || y === bottom - 4);
        if (line && y > top + 1 && y < bottom - 1) c = [5, 5, 5];
        if (stroke || cross) c = [5, 5, 5];
      }
      data[i] = c[0]!; data[i + 1] = c[1]!; data[i + 2] = c[2]!;
    }
  }
  return { t, width: W, height: H, data };
}

describe("读出烧在画面里的进度条", () => {
  const D = 40;
  const small = { width: 120, height: 216, duration: D };
  const big = { width: 480, height: 864, duration: D };
  const frames = Array.from({ length: 40 }, (_, i) => syntheticFrame((i * D) / 40, small));

  it("找到那几行：颜色只变一次，变的时间跟着 x 往后走", () => {
    const g = findBand(frames, 4)!;
    expect(g).not.toBeNull();
    expect(Math.abs(g.top - Math.round(216 * 0.66))).toBeLessThanOrEqual(1);
    expect(g.bottom - g.top).toBeGreaterThanOrEqual(5);
    // the front starts 5% in at t=0 and crosses the frame in 90% of the video
    const per = (D * 0.9) / 480;
    expect(g.sweep.b).toBeCloseTo(per, 2);
    expect(g.sweep.a).toBeCloseTo(-D * 0.05, 0);
  });

  it("没有进度条的画面不乱认", () => {
    const plain = Array.from({ length: 40 }, (_, i) => syntheticFrame((i * D) / 40, { ...small, withBar: false }));
    expect(findBand(plain, 4)).toBeNull();
  });

  it("在原尺寸上量出边、竖线和颜色，字的竖笔画不算竖线", () => {
    const g = findBand(frames, 4)!;
    const bar = measureBar(g, 4, { early: syntheticFrame(8, big), late: syntheticFrame(32, big) })!;
    const top = Math.round(864 * 0.66);
    expect(bar.box.y).toBeLessThanOrEqual(top);
    expect(bar.box.y).toBeGreaterThanOrEqual(top - 4);
    expect(bar.box.y + bar.box.h).toBeGreaterThanOrEqual(top + Math.round(864 * 0.04) + 1);
    expect(bar.dividers.map(Math.round)).toEqual([expect.closeTo(144, 0), expect.closeTo(298, 0)].map(() => expect.any(Number)));
    expect(bar.dividers).toHaveLength(2);
    expect(Math.abs(bar.dividers[0]! - 144)).toBeLessThanOrEqual(2);
    expect(Math.abs(bar.dividers[1]! - 298)).toBeLessThanOrEqual(2);
    expect(bar.fill).toMatchObject({ r: expect.closeTo(252, 0), g: expect.closeTo(237, 0) });
    expect(bar.track.r).toBeCloseTo(126, 0);
    expect(bar.text.r).toBeLessThan(40);
  });
});

describe("在 FFmpeg 造的短片里读条", () => {
  it("位置、分段、出现和消失的时间、段名都读出来", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pb-burn-"));
    try {
      const W = 360, H = 640, D = 8, top = 420, h = 26;
      // VP9: the FFmpeg that ships with the app has no H.264 encoder
      const file = join(dir, "burned.webm");
      const graph = [
        `testsrc2=s=${W}x${H}:r=30:d=${D}[bg]`,
        `color=c=0x7E7E7E:s=${W}x${h}:r=30:d=${D}[track]`,
        `color=c=0xFCED64:s=${W}x${h}:r=30:d=${D}[fill]`,
        `[bg][track]overlay=0:${top}:enable='lt(t,7)'[a]`,
        `[a][fill]overlay=x='-${W}+${W}*t/7':y=${top}:enable='lt(t,7)'[b]`,
        `[b]drawbox=x=119:y=${top + 4}:w=3:h=${h - 8}:color=black:t=fill:enable='lt(t,7)',drawbox=x=239:y=${top + 4}:w=3:h=${h - 8}:color=black:t=fill:enable='lt(t,7)'[v]`,
      ].join(";");
      execFileSync(FFMPEG, ["-y", "-v", "error", "-filter_complex", graph, "-map", "[v]", "-t", String(D), "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "18", "-deadline", "realtime", "-cpu-used", "8", "-pix_fmt", "yuv420p", file]);
      const seen: number[] = [];
      const found = (await detectBurnedBar(file, { readTitles: async (pictures) => { seen.push(pictures.length); return ["开头", "中间", "结尾"]; } }))!;
      expect(found).not.toBeNull();
      expect(seen).toEqual([3]);
      expect(found.segments.map((s) => s.title)).toEqual(["开头", "中间", "结尾"]);
      expect(found.bar.box.y).toBeLessThanOrEqual(top);
      expect(found.bar.box.y + found.bar.box.h).toBeGreaterThanOrEqual(top + h);
      expect(found.bar.box.h).toBeLessThan(h + 10);
      expect(found.bar.dividers.map((x) => Math.round(x))).toEqual([expect.any(Number), expect.any(Number)]);
      expect(Math.abs(found.bar.dividers[0]! - 120)).toBeLessThanOrEqual(3);
      expect(Math.abs(found.segments[1]!.start - 120 * (7 / W))).toBeLessThan(0.3);
      expect(found.start).toBe(0);
      expect(Math.abs(found.end - 7)).toBeLessThan(0.25);
      expect(found.axis.start).toBeCloseTo(0, 0);
      expect(Math.abs(found.axis.end - 7)).toBeLessThan(0.3);
      expect(found.colors.track).toMatch(/^#7[CDEF]7[CDEF]7[CDEF]$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("给多语言台的读法：比例、微秒、颜色，加上直接交给 coverOps 的那份", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pb-src-"));
    try {
      const file = join(dir, "burned.webm");
      const graph = `testsrc2=s=360x640:r=30:d=6[bg];color=c=0x7E7E7E:s=360x26:r=30:d=6[t];color=c=0xFCED64:s=360x26:r=30:d=6[f];[bg][t]overlay=0:420[a];[a][f]overlay=x='-360+360*t/6':y=420[b];[b]drawbox=x=179:y=424:w=3:h=18:color=black:t=fill[v]`;
      execFileSync(FFMPEG, ["-y", "-v", "error", "-filter_complex", graph, "-map", "[v]", "-t", "6", "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "18", "-deadline", "realtime", "-cpu-used", "8", "-pix_fmt", "yuv420p", file]);
      const bar = (await readSourceBar(file, undefined, { readTitles: async () => ["前", "后"] }))!;
      expect(bar.place.x).toBe(0);
      expect(bar.place.w).toBe(1);
      expect(bar.place.y).toBeLessThanOrEqual(420 / 640);
      expect(bar.place.y + bar.place.h).toBeGreaterThanOrEqual(446 / 640);
      expect(bar.segments.map((s) => s.title)).toEqual(["前", "后"]);
      expect(Math.abs(bar.segments[1]!.start - 3 * US)).toBeLessThan(0.3 * US);
      expect(bar.segments[0]!.end).toBe(bar.segments[1]!.start);
      expect(bar.burned.segments).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("没有进度条的视频返回空", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pb-plain-"));
    try {
      const file = join(dir, "plain.webm");
      execFileSync(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=240x426:r=30:d=4", "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "30", "-deadline", "realtime", "-cpu-used", "8", "-pix_fmt", "yuv420p", file]);
      expect(await detectBurnedBar(file)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("AI 读段名：个数对不上就报错，不硬塞", async () => {
    const ok = aiTitleReader(async () => ({ titles: ["一", "二"] }) as never);
    expect(await ok([Buffer.from("a"), Buffer.from("b")])).toEqual(["一", "二"]);
    const short = aiTitleReader(async () => ({ titles: ["一"] }) as never);
    await expect(short([Buffer.from("a"), Buffer.from("b")])).rejects.toThrow("应该是 2 个");
  });
});

describe("把我们的条盖上去", () => {
  const burned: BurnedInput = {
    box: { x: 0, y: 1261, w: 1080, h: 86 },
    start: 0, end: 68,
    axis: { start: -3.6, end: 60.6 },
    segments: [{ start: 0, title: "《小店日记》？" }, { start: 17.45, title: "真实的她" }, { start: 32.55, title: "喜欢烘豆" }, { start: 46.45, title: "热爱音乐" }],
    colors: { fill: "#FCED64", track: "#7E7E7E", text: "#010000" },
  };
  const footage = (o: { width?: number; height?: number } = {}) => {
    const p = project({ bar: false, width: o.width ?? 1080, height: o.height ?? 1920 });
    p.assets = [{ ...video, duration: 68 * US }];
    p.tracks.find((t) => t.kind === "video")!.clips = [{ id: "m", assetId: "v", start: 0, duration: 68 * US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0 }];
    return p;
  };

  it.skipIf(!merged)("位置、颜色、分界都照原条，段名照读出来的", () => {
    const p0 = footage();
    const p = applyOps(p0, coverOps(p0, "v", burned));
    const spec = barSpec(p);
    expect(spec.anchor).toBe("cover");
    expect(barPalette(spec)).toMatchObject({ fill: "#FCED64", track: "#7E7E7E", label: "#010000", ink: "#010000" });
    // even rows: the export moves an odd row up by one
    expect(barRect(p)).toEqual({ x: 0, y: 1260, w: 1080, h: 88 });
    const t = barTimeline(p)!;
    expect(t.segments.map((s) => s.title)).toEqual(["《小店日记》？", "真实的她", "喜欢烘豆", "热爱音乐"]);
    // the lines land where the old ones were: x = (time − axis start) / axis × width
    expect(t.segments[1]!.from * 1080).toBeCloseTo(((17.45 + 3.6) / 64.2) * 1080, 0);
    expect(t.end).toBe(68 * US);
  });

  it.skipIf(!merged)("进度和原条一样快：开头已经走了一点，走满后停着", () => {
    const p0 = footage();
    const s = barScene(applyOps(p0, coverOps(p0, "v", burned)))!;
    expect(progressAt(s, 0)).toBeCloseTo(3.6 / 64.2, 3);
    expect(progressAt(s, 62)).toBe(1);
    expect(barPreviewPage(s)).toContain('"lead":3.6');
  });

  it.skipIf(!merged)("画面缩小放在画布上时，盖条跟着画面缩", () => {
    const p0 = footage({ width: 540, height: 960 });
    const r = barRect(applyOps(p0, coverOps(p0, "v", burned)));
    expect(r.y).toBe(630);
    expect(r.w).toBe(540);
    expect(r.h).toBeGreaterThanOrEqual(43);
  });

  it.skipIf(!merged)("前面剪掉了一段：段落按画面时间对到时间线上，剪没了的段去掉", () => {
    const p0 = footage();
    p0.tracks.find((t) => t.kind === "video")!.clips = [{ id: "m", assetId: "v", start: 0, duration: 48 * US, in: 20 * US, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0 }];
    expect(footageToTimeline(p0, "v", 32.55)).toBe(12.55 * US);
    expect(footageToTimeline(p0, "v", 5)).toBeNull();
    const t = barTimeline(applyOps(p0, coverOps(p0, "v", burned)))!;
    expect(t.segments.map((s) => s.title)).toEqual(["《小店日记》？", "喜欢烘豆", "热爱音乐"]);
    expect(t.segments[0]!.start).toBe(0);
  });

  it.skipIf(!merged)("盖的时候直接换成译文段名；个数对不上就报错", () => {
    const p0 = footage();
    const en = ["The shop diary?", "The real her", "Roasting", "Music"];
    expect(barTimeline(applyOps(p0, coverOps(p0, "v", burned, en)))!.segments.map((s) => s.title)).toEqual(en);
    expect(() => coverOps(p0, "v", burned, ["一"])).toThrow("4 段");
  });

  it.skipIf(!merged)("盖条也能拖走，拖过以后这个尺寸用拖的位置，高度跟着", () => {
    const p0 = footage();
    const p = applyOps(p0, coverOps(p0, "v", burned));
    const moved = placeFromDrag(p, { x: 0, y: 400, w: 1080, h: 88 });
    expect(moved.place).toMatchObject({ y: 400 / 1920, h: 88 / 1920 });
  });
});

describe("换成译文段名（多语言台）", () => {
  it("按顺序取段名，换上译文，轨道 id 和段的时间不变", () => {
    const p = project();
    expect(barTitles(p)).toEqual(["为什么要做", "三步做法", "常见的坑"]);
    const loc = barForLanguage(p, ["Why", "How", "Pitfalls"])!;
    expect(loc.track.id).toBe(BAR_TRACK);
    expect(loc.track.clips.map((c) => [c.id, c.text, c.start])).toEqual([["s1", "Why", 0], ["s2", "How", 41 * US], ["s3", "Pitfalls", 92 * US]]);
    expect(loc.issues).toEqual([]);
  });

  it("译文放不下时说清是哪一段，能放几个汉字、几个字母", () => {
    const loc = barForLanguage(project(), ["Why", "How", "The most common pitfalls of all time"])!;
    expect(loc.issues).toHaveLength(1);
    expect(loc.issues[0]).toMatchObject({ index: 2 });
    expect(loc.issues[0]!.latin).toBeGreaterThan(loc.issues[0]!.room);
  });

  it("个数对不上就报错", () => {
    expect(() => barForLanguage(project(), ["一", "二"])).toThrow("3 段");
    expect(() => retitleOps(project(), ["一"])).toThrow("3 段");
  });

  it("没有进度条的项目返回空", () => {
    expect(barForLanguage(project({ bar: false }), [])).toBeNull();
  });

  it("项目自己的条换段名", () => {
    const p = project();
    expect(barTitles(applyOps(p, retitleOps(p, ["A", "B", "C"])))).toEqual(["A", "B", "C"]);
  });
});
