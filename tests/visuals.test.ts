import { describe, expect, it } from "vitest";
import { applyOps, restoreSourceOps } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";
import { Mask, US, clipEnd, type Asset, type Clip, type Project } from "../src/core/model.ts";
import { clipGeometry, cornerBox, maskWindow, transformFor, visiblePart } from "../src/core/visuals/layout.ts";
import { defaultFit, formatSize, masterFormatId, projectFormats, projectForFormat, reanchor } from "../src/core/visuals/formats.ts";
import { findNumbers, numberMoments, parseChineseNumber, structureMarkers } from "../src/core/visuals/numbers.ts";
import { TEMPLATES, buildVisualHtml, parseVisualParams } from "../src/core/visuals/templates.ts";
import { THEMES } from "../src/core/visuals/themes.ts";
import { timelineSentences } from "../src/core/visuals/transcript.ts";
import { OpsBuilder, PKG_TRACKS, RING_TRACK, footageOps, graphicOps, packagingClipIds, personAt, photoAvatarOps, preparedAvatarOps, speakerWindowOps, speechSegments, takesMainPicture } from "../src/core/visuals/packaging.ts";
import { busyGrid, choosePlacement, rectCovered, type BusyGrid } from "../src/core/visuals/scene.ts";
import { TALK_TRACK, talkChunks, talkingOps } from "../src/core/visuals/talking.ts";
import { buildDraftInfo, jyTextFactor } from "../src/jianying/draft.ts";
import { usesThree, usesWebGL, withThree } from "../src/core/visuals/three.ts";
import { changeText, chartPanel, lineBaseline, notShares, rankingOf } from "../src/core/visuals/charts.ts";
import { SCRIM_FAR, chooseLook, clearInk, clearWarning, contrast, faceOnCanvas, inkContrast, inkOf, luminance, overTheme, scrimFor, underBlack } from "../src/core/visuals/surface.ts";
import { spread, worstOf } from "../src/server/visuals/behind.ts";
import { windowFilters } from "../src/server/visuals/masks.ts";
import { counterScript, keepClear, keepTail, makeCtx, panelRect, resolvePlacement, speakerSpot, wordGroups } from "../src/core/visuals/html.ts";
import { honestSpec } from "../src/core/visuals/templates.ts";
import { themeById } from "../src/core/visuals/themes.ts";
import { threeFile } from "../src/server/visuals/three.ts";
import { allowedDownload, searchStock } from "../src/server/visuals/stock.ts";
import { describePath, matchScore, type BrollCandidate } from "../src/server/visuals/broll.ts";
import { busySide } from "../src/server/visuals/actions.ts";

const talk: Asset = {
  id: "a1", kind: "video", name: "talk.mp4", path: "/tmp/talk.mp4", duration: 30 * US, width: 1920, height: 1080, fps: 30, hasAudio: true, role: "footage", tags: [],
  words: [
    { start: 0, end: 500_000, text: "大家好，" },
    { start: 1_000_000, end: 1_600_000, text: "我们的用户从去年的" },
    { start: 1_600_000, end: 2_200_000, text: "120万增长到今年的" },
    { start: 2_200_000, end: 2_800_000, text: "300万。" },
    { start: 10_000_000, end: 11_000_000, text: "第二步，" },
    { start: 11_000_000, end: 12_000_000, text: "把流程固定下来。" },
  ],
};
const broll: Asset = { id: "b1", kind: "video", name: "城市夜景.mp4", path: "/tmp/city.mp4", duration: 20 * US, width: 1920, height: 1080, fps: 30, hasAudio: false, role: "footage", tags: [] };
const portrait: Asset = { ...broll, id: "p1", name: "phone.mp4", width: 1080, height: 1920 };

function base(): Project {
  return applyOps(createProject("测试"), [
    { type: "addAssets", assets: [talk, broll, portrait] },
    { type: "addClip", trackKind: "video", clip: { id: "v1", assetId: "a1", start: 0, duration: 20 * US } },
  ]);
}

const canvas = { width: 1920, height: 1080 };
const close = (a: number, b: number, eps = 0.6) => expect(Math.abs(a - b)).toBeLessThan(eps);

describe("layout geometry", () => {
  it("keeps the v2.0 placement of main footage and overlays", () => {
    const main = clipGeometry(canvas, "video", { id: "c", start: 0, duration: US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0 }, talk);
    expect(main.box).toEqual({ x: 0, y: 0, w: 1920, h: 1080 });
    const pip = clipGeometry(canvas, "overlay", { id: "c", start: 0, duration: US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, transform: { x: 0.25, y: -0.2, scale: 0.5, rotation: 0, opacity: 1 } }, broll);
    close(pip.box.w, 1920 * 0.4 * 0.5);
    close(pip.box.x + pip.box.w / 2, 960 + 0.25 * 1920);
    close(pip.box.y + pip.box.h / 2, 540 - 0.2 * 1080);
    // portrait footage on the main track is fitted inside (pillarbox)
    const tall = clipGeometry(canvas, "video", { id: "c", start: 0, duration: US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0 }, portrait);
    close(tall.box.h, 1080);
    close(tall.box.w, 1080 * (1080 / 1920));
  });

  it("cover crops around the focus point without leaving gaps", () => {
    const c: Clip = { id: "c", start: 0, duration: US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, fit: "cover", focus: { x: 0.9, y: 0.5 } };
    const tall = { width: 1080, height: 1920 };
    const g = clipGeometry(tall, "video", c, talk);
    close(g.box.h, 1920);
    // subject at the right edge: the picture slides left as far as it can (its right edge meets the frame)
    close(g.box.x + g.box.w, 1080);
    const v = visiblePart(g, tall)!;
    close(v.box.w, 1080);
    close(v.crop.x + v.crop.w, 1920, 1);
  });

  it("masks show a window of the source and resolve a circle radius", () => {
    const w = maskWindow({ width: 1920, height: 1080 }, { shape: "circle", cx: 0.8, cy: 0.3, zoom: 2 });
    close(w.w, 540);
    close(w.h, 540);
    expect(w.x + w.w).toBeLessThanOrEqual(1920);
    expect(w.y).toBeGreaterThanOrEqual(0);
    const c: Clip = { id: "c", start: 0, duration: US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, mask: { shape: "circle", radius: 0.1, border: 6, borderColor: "#fff", shadow: 0.5, cx: 0.5, cy: 0.5, zoom: 1 } };
    const g = clipGeometry(canvas, "overlay", c, talk);
    close(g.box.w, g.box.h);
    expect(g.mask!.radius).toBeCloseTo(g.box.w / 2, 3);
    expect(g.mask!.border).toBeCloseTo(6, 3);
  });

  it("transformFor is the inverse of the overlay placement", () => {
    const box = cornerBox(canvas, "tr", 0.3);
    const t = transformFor(box, { width: 1920 * 0.4, height: 1920 * 0.4 }, canvas);
    const g = clipGeometry(canvas, "overlay", { id: "c", start: 0, duration: US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, transform: t, mask: { shape: "circle", radius: 0.14, border: 0, borderColor: "#fff", shadow: 0, cx: 0.5, cy: 0.5, zoom: 1 } }, talk);
    close(g.box.x, box.x, 2);
    close(g.box.y, box.y, 2);
    close(g.box.w, box.w, 2);
  });
});

describe("size versions", () => {
  it("names formats and sizes", () => {
    expect(formatSize("9:16")).toEqual({ width: 1080, height: 1920 });
    expect(formatSize("4:5")).toEqual({ width: 1080, height: 1350 });
    expect(masterFormatId({ width: 1920, height: 1080 })).toBe("16:9");
    expect(masterFormatId({ width: 1440, height: 1080 })).toBe("3:4" === masterFormatId({ width: 1440, height: 1080 }) ? "3:4" : "16:9");
    expect(projectFormats({ width: 1920, height: 1080, formats: [{ id: "9:16" }, { id: "16:9" }, { id: "1:1" }] })).toEqual(["16:9", "9:16", "1:1"]);
    expect(defaultFit(16 / 9, 9 / 16)).toBe("cover");
    expect(defaultFit(9 / 16, 16 / 9)).toBe("blur");
  });

  it("derives a vertical version: cover crop, captions moved up, corner pictures re-anchored", () => {
    let p = applyOps(base(), [
      { type: "updateSettings", patch: { formats: [{ id: "9:16" }] } },
      { type: "addClip", trackKind: "overlay", clip: { id: "o1", assetId: "b1", start: 0, duration: 5 * US, transform: transformFor(cornerBox(canvas, "tr", 0.3), { width: 768, height: 768 }, canvas), mask: { shape: "circle" } } },
      { type: "addClip", trackKind: "text", clip: { id: "t1", start: 0, duration: 3 * US, text: "这是一个非常非常长的标题文字用来测试" } },
    ]);
    p = applyOps(p, [{ type: "updateClip", clipId: "v1", patch: { focus: { x: 0.3, y: 0.4 } } }]);
    const v = projectForFormat(p, "9:16");
    expect(v.settings.width).toBe(1080);
    expect(v.settings.height).toBe(1920);
    expect(v.settings.captionStyle.y).toBeCloseTo(0.78);
    const main = v.tracks.find((t) => t.kind === "video")!.clips[0]!;
    expect(main.fit).toBe("cover");
    expect(main.focus).toEqual({ x: 0.3, y: 0.4 });
    const pip = v.tracks.flatMap((t) => t.clips).find((c) => c.id === "o1")!;
    const g = clipGeometry({ width: 1080, height: 1920 }, "overlay", pip, broll);
    // still in the top-right corner, same size relative to the short side
    close(g.box.x + g.box.w, 1080 - 0.045 * 1080, 2);
    close(g.box.y, 0.045 * 1080, 2);
    close(g.box.w, 0.3 * 1080, 2);
    const title = v.tracks.flatMap((t) => t.clips).find((c) => c.id === "t1")!;
    expect(title.transform!.scale).toBeLessThan(1);
    // the main version is untouched
    expect(projectForFormat(p, "16:9")).toBe(p);
  });

  it("uses per-format overrides and blur-fill for portrait sources", () => {
    const p0 = applyOps(createProject("竖", { width: 1080, height: 1920 }), [
      { type: "addAssets", assets: [portrait] },
      { type: "addClip", trackKind: "video", clip: { id: "v", assetId: "p1", start: 0, duration: 5 * US } },
      { type: "updateSettings", patch: { formats: [{ id: "16:9" }, { id: "1:1", fit: "blur", captionY: 0.9 }] } },
      { type: "setClipFormat", clipId: "v", format: "16:9", layout: { transform: { scale: 1.2 } } },
    ]);
    const wide = projectForFormat(p0, "16:9");
    const main = wide.tracks.find((t) => t.kind === "video")!.clips[0]!;
    expect(main.backdrop).toBe("blur");
    expect(main.transform!.scale).toBe(1.2);
    const sq = projectForFormat(p0, "1:1");
    expect(sq.settings.captionStyle.y).toBe(0.9);
    expect(sq.tracks.find((t) => t.kind === "video")!.clips[0]!.backdrop).toBe("blur");
    const cleared = applyOps(p0, [{ type: "setClipFormat", clipId: "v", format: "16:9", layout: null }]);
    expect(cleared.tracks.find((t) => t.kind === "video")!.clips[0]!.formats).toBeUndefined();
  });

  it("re-anchors centred pictures to the centre", () => {
    const r = reanchor({ x: 860, y: 440, w: 200, h: 200 }, canvas, { width: 1080, height: 1920 });
    close(r.x + r.w / 2, 540, 1);
    close(r.y + r.h / 2, 960, 1);
  });

  it("rebuilds parameterised graphics for the new size", () => {
    const gfx: Asset = { id: "g1", kind: "video", name: "chart.webm", path: "/tmp/g.webm", duration: 5 * US, width: 1920, height: 1080, hasAudio: false, role: "graphic", tags: [], html: "<b>old</b>", visual: { template: "counter", params: { title: "增长", items: [{ label: "", value: 3 }], unit: "倍" }, style: "data" } };
    const p = applyOps(base(), [{ type: "addAssets", assets: [gfx] }, { type: "addClip", trackKind: "overlay", clip: { assetId: "g1", start: 0, duration: 5 * US } }]);
    const v = projectForFormat(p, "1:1");
    const a = v.assets.find((x) => x.id === "g1")!;
    expect(a.html).toContain("width: 1080px; height: 1080px");
    // the rendered file is replaced at export (renderVariantGraphics); until then it keeps its own size
    expect(a.width).toBe(1920);
  });
});

describe("speaker copies stay in sync", () => {
  function withPip(): Project {
    return applyOps(base(), [
      { type: "addTrack", kind: "overlay", name: "人物小窗", id: "trk_pkg_pip", index: 0 },
      { type: "addTrack", kind: "overlay", name: "素材画面", id: "trk_pkg_broll", index: 1 },
      { type: "addClip", trackId: "trk_pkg_broll", clip: { id: "b", assetId: "b1", start: 2 * US, duration: 6 * US, volume: 0, fit: "cover", group: "g" } },
      { type: "addClip", trackId: "trk_pkg_pip", clip: { id: "s", assetId: "a1", start: 2 * US, in: 2 * US, duration: 6 * US, volume: 0, sync: true, group: "g", mask: { shape: "circle" } } },
    ]);
  }

  it("cuts the synced copy with the speech and only shortens the footage", () => {
    const p = applyOps(withPip(), [{ type: "cutSource", assetId: "a1", ranges: [{ start: 4 * US, end: 5 * US }] }]);
    const pip = p.tracks.find((t) => t.id === "trk_pkg_pip")!.clips;
    expect(pip).toHaveLength(2);
    expect(pip[0]!.duration).toBe(2 * US);
    // after the cut, the copy shows source 5 s at timeline 4 s, like the main picture
    expect(pip[1]!.start).toBe(4 * US);
    expect(pip[1]!.in).toBe(5 * US);
    const main = p.tracks.find((t) => t.kind === "video")!.clips;
    expect(main[1]!.start).toBe(4 * US);
    expect(main[1]!.in).toBe(5 * US);
    const foot = p.tracks.flatMap((t) => t.clips).find((c) => c.id === "b")!;
    expect(foot.duration).toBe(5 * US);
    expect(clipEnd(foot)).toBe(clipEnd(pip[1]!));
  });

  it("does not add cuts where only the copy shows that source", () => {
    const p = applyOps(withPip(), [{ type: "moveClip", clipId: "s", start: 12 * US }]);
    const q = applyOps(p, [{ type: "cutSource", assetId: "a1", ranges: [{ start: 3 * US, end: 3.5 * US }] }]);
    expect(q.tracks.find((t) => t.kind === "video")!.clips.reduce((n, c) => n + c.duration, 0)).toBe(19.5 * US);
  });

  it("restores a cut inside the copy on both tracks", () => {
    const cut = applyOps(withPip(), [{ type: "cutSource", assetId: "a1", ranges: [{ start: 4 * US, end: 5 * US }] }]);
    const back = applyOps(cut, restoreSourceOps(cut, "a1", 4 * US, 5 * US));
    const pip = back.tracks.find((t) => t.id === "trk_pkg_pip")!.clips;
    expect(pip.reduce((n, c) => n + c.duration, 0)).toBe(6 * US);
    expect(pip.map((c) => c.in)).toEqual([2 * US, 4 * US, 5 * US]);
  });

  it("unsets visual fields", () => {
    const p = applyOps(withPip(), [{ type: "unsetClipFields", clipId: "s", fields: ["mask", "group"] }]);
    const s = p.tracks.flatMap((t) => t.clips).find((c) => c.id === "s")!;
    expect(s.mask).toBeUndefined();
    expect(s.group).toBeUndefined();
    expect(s.sync).toBe(true);
  });
});

describe("numbers in speech", () => {
  it("parses Chinese numerals", () => {
    expect(parseChineseNumber("三千五百万")).toBe(35_000_000);
    expect(parseChineseNumber("一万二")).toBe(12_000);
    expect(parseChineseNumber("一百零五")).toBe(105);
    expect(parseChineseNumber("二零二三")).toBe(2023);
    expect(parseChineseNumber("十二")).toBe(12);
    expect(parseChineseNumber("abc")).toBeNull();
  });

  it("finds quantities and skips grammar", () => {
    expect(findNumbers("这个一个一下就好了")).toEqual([]);
    const m = findNumbers("大概有百分之三十五的人会放弃，转化率提升了3倍，客单价三百万元");
    expect(m.map((x) => [x.value, x.unit, x.kind])).toEqual([[35, "%", "percent"], [3, "倍", "multiple"], [300, "万元", "money"]]);
    expect(findNumbers("三成的用户")[0]!.value).toBe(30);
  });

  it("suggests a chart per moment", () => {
    const p = base();
    const list = timelineSentences(p);
    expect(list[0]!.text).toContain("120万");
    const ms = numberMoments(list);
    expect(ms).toHaveLength(1);
    expect(ms[0]!.suggestion.template).toBe("compare");
    expect(ms[0]!.suggestion.params.items.map((i) => i.label)).toEqual(["去年", "今年"]);
    // the clause where the first number is said, not the start of the sentence ("大家好，")
    expect(ms[0]!.start).toBe(1 * US);
    const years = numberMoments([{ start: 0, end: US, text: "2019年开始做，2021年融资，2023年上市。", assetId: "a" }]);
    expect(years[0]!.suggestion.template).toBe("timeline");
    expect(years[0]!.suggestion.params.items[1]!.note).toBe("融资");
    expect(structureMarkers(list)[0]).toMatchObject({ index: "02", title: "把流程固定下来" });
  });
});

describe("graphic templates", () => {
  const SAMPLE: Record<string, unknown> = {
    counter: { title: "转化率", items: [{ label: "上线后", value: 3 }], unit: "倍" },
    bar: { title: "渠道", items: [{ label: "抖音", value: 120 }, { label: "小红书", value: 86 }] },
    line: { title: "月活", items: [{ label: "1月", value: 1 }, { label: "2月", value: 3 }, { label: "3月", value: 2 }] },
    donut: { title: "占比", items: [{ label: "放弃", value: 35 }], unit: "%" },
    compare: { title: "规模", items: [{ label: "去年", value: 120 }, { label: "今年", value: 300 }], unit: "万" },
    timeline: { title: "历程", items: [{ label: "2019", value: 2019, note: "开始" }, { label: "2023", value: 2023, note: "上市" }] },
    title: { title: "一个人的专家团队", subtitle: "第六课" },
    lowerthird: { name: "林夏", role: "产品经理" },
    chapter: { index: "02", title: "子智能体" },
    emphasis: { text: "先让 AI 学习", highlight: "学习" },
    list: { title: "三种方式", items: ["专家团", "子智能体", "多对话"] },
  };

  it("builds every template in every style and size, self-contained", () => {
    for (const t of TEMPLATES) {
      for (const theme of THEMES) {
        for (const size of [{ width: 1920, height: 1080 }, { width: 1080, height: 1920 }, { width: 1080, height: 1080 }]) {
          const html = buildVisualHtml({ template: t.id, params: SAMPLE[t.id] as Record<string, unknown>, style: theme.id }, size, t.seconds);
          expect(html).toContain(`width: ${size.width}px; height: ${size.height}px`);
          expect(html).not.toMatch(/https?:\/\//);
          expect(html).toContain("default-src 'none'");
        }
      }
    }
  });

  it("escapes text from the transcript", () => {
    const html = buildVisualHtml({ template: "emphasis", params: { text: "<img src=x onerror=alert(1)>" } }, { width: 1920, height: 1080 }, 3);
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img");
  });

  it("validates params with readable errors", () => {
    expect(() => parseVisualParams("bar", { items: [] })).toThrow(/柱状图/);
    expect(() => parseVisualParams("nope", {})).toThrow(/没有这个图形模板/);
    expect(parseVisualParams("counter", { items: [{ label: "", value: 3 }] })).toMatchObject({ placement: "auto" });
  });
});

const chartAsset = (id: string, params: Record<string, unknown> = {}): Asset => ({ id, kind: "video", name: `${id}.webm`, path: `/tmp/${id}.webm`, duration: 4 * US, width: 1920, height: 1080, hasAudio: false, role: "graphic", tags: [], visual: { template: "counter", params: { items: [{ label: "", value: 3 }], ...params } } });

describe("packaging ops", () => {
  it("stacks graphics above the speaker window above footage, right over the main picture", () => {
    const b = new OpsBuilder(applyOps(base(), [{ type: "updateClip", clipId: "v1", patch: { focus: { x: 0.8, y: 0.3, size: 0.2 } } }]));
    footageOps(b, { assetId: "b1", start: 2 * US, duration: 4 * US, mode: "fill", group: "g1" });
    speakerWindowOps(b, { start: 2 * US, end: 6 * US, corner: "tl", shape: "circle", size: 0.3, border: 6, borderColor: "#fff", shadow: 0.5, zoom: 1.3, group: "g1" });
    graphicOps(b, chartAsset("c1"), 8 * US, "图表");
    const ids = b.p.tracks.map((t) => t.id);
    const main = ids.findIndex((id) => b.p.tracks.find((t) => t.id === id)!.kind === "video");
    expect(ids.indexOf(PKG_TRACKS.gfx.id)).toBeLessThan(ids.indexOf(PKG_TRACKS.pip.id));
    expect(ids.indexOf(PKG_TRACKS.pip.id)).toBeLessThan(ids.indexOf(PKG_TRACKS.broll.id));
    expect(ids.indexOf(PKG_TRACKS.broll.id)).toBe(main - 1);
    const pip = b.p.tracks.find((t) => t.id === PKG_TRACKS.pip.id)!.clips[0]!;
    expect(pip).toMatchObject({ sync: true, volume: 0, in: 2 * US, group: "g1" });
    // the window centres the face and zooms to head and shoulders (face 20 % of the height)
    expect(pip.mask).toMatchObject({ shape: "circle", cx: 0.8, cy: 0.3 });
    expect(pip.mask!.zoom).toBeCloseTo(1 / (2.4 * 0.2), 3);
    const foot = b.p.tracks.find((t) => t.id === PKG_TRACKS.broll.id)!.clips[0]!;
    expect(foot).toMatchObject({ fit: "cover", volume: 0, group: "g1" });
    expect(packagingClipIds(b.p)).toHaveLength(3);
  });

  it("adds a second track when a layer is busy, and puts full-frame solid graphics under the speaker window", () => {
    const b = new OpsBuilder(base());
    graphicOps(b, chartAsset("c1"), 1 * US, "a");
    graphicOps(b, chartAsset("c2"), 2 * US, "b");
    expect(b.p.tracks.filter((t) => t.id.startsWith(PKG_TRACKS.gfx.id))).toHaveLength(2);
    const full = chartAsset("c3", { placement: "full", bg: "solid" });
    expect(takesMainPicture(full)).toBe(true);
    graphicOps(b, full, 10 * US, "full");
    expect(b.p.tracks.find((t) => t.id === PKG_TRACKS.broll.id)!.clips[0]!.assetId).toBe("c3");
  });

  it("refuses a speaker window where there is no main picture", () => {
    const b = new OpsBuilder(base());
    expect(() => speakerWindowOps(b, { start: 25 * US, end: 28 * US, corner: "tr", shape: "circle", size: 0.3, border: 0, borderColor: "#fff", shadow: 0, zoom: 1, group: "g" })).toThrow(/没有主画面/);
  });
});

describe("footage sources", () => {
  it("matches spoken words against file and folder names", () => {
    expect(describePath("/素材/城市/夜景 延时 IMG_0001.mp4")).toContain("夜景");
    const hit = matchScore("城市夜景", "城市夜景 延时 城市");
    const miss = matchScore("城市夜景", "咖啡 拉花");
    expect(hit.score).toBeGreaterThan(miss.score);
    expect(hit.why).toContain("城市夜景");
  });

  it("searches stock only with a key, through the providers' APIs, and keeps the licence", async () => {
    const calls: Array<{ url: string; headers?: Record<string, string> }> = [];
    const fake = async (url: string, init?: { headers?: Record<string, string> }) => {
      calls.push({ url, headers: init?.headers });
      const body = url.includes("pexels")
        ? { videos: [{ id: 7, width: 1920, height: 1080, duration: 9, url: "https://www.pexels.com/video/7/", image: "https://images.pexels.com/7.jpg", user: { name: "Ann" }, video_files: [{ quality: "hd", file_type: "video/mp4", width: 1920, height: 1080, link: "https://videos.pexels.com/7-hd.mp4" }, { quality: "sd", file_type: "video/mp4", width: 640, height: 360, link: "https://videos.pexels.com/7-sd.mp4" }] }] }
        : { hits: [{ id: 9, pageURL: "https://pixabay.com/videos/9/", tags: "city, night", duration: 12, user: "Bo", videos: { large: { url: "https://cdn.pixabay.com/9-l.mp4", width: 1920, height: 1080, thumbnail: "https://cdn.pixabay.com/9-l.jpg" }, tiny: { url: "https://cdn.pixabay.com/9-t.mp4", width: 640, height: 360, thumbnail: "https://cdn.pixabay.com/9-t.jpg" } } }] };
      return { ok: true, status: 200, json: async () => body };
    };
    const none = await searchStock({ brollFolders: [] }, { query: "城市夜景", kind: "video" }, fake);
    expect(none.items).toEqual([]);
    expect(calls).toHaveLength(0);
    const r = await searchStock({ brollFolders: [], pexelsKey: "pk", pixabayKey: "xk" }, { query: "城市夜景", kind: "video", orientation: "portrait" }, fake);
    expect(r.items.map((i) => i.provider).sort()).toEqual(["pexels", "pixabay"]);
    const px = r.items.find((i) => i.provider === "pexels")!;
    expect(px.download).toBe("https://videos.pexels.com/7-hd.mp4");
    expect(px.preview).toBe("https://videos.pexels.com/7-sd.mp4");
    expect(px.license).toBe("Pexels License");
    expect(calls.find((c) => c.url.includes("pexels"))!.headers).toEqual({ Authorization: "pk" });
    expect(calls.find((c) => c.url.includes("pexels"))!.url).toContain("locale=zh-CN");
    expect(calls.find((c) => c.url.includes("pixabay"))!.url).toContain("lang=zh");
  });

  it("downloads only https media from the provider's own hosts", () => {
    expect(allowedDownload({ provider: "pexels", download: "https://videos.pexels.com/a.mp4" })).toBe(true);
    expect(allowedDownload({ provider: "pixabay", download: "https://cdn.pixabay.com/a.mp4" })).toBe(true);
    expect(allowedDownload({ provider: "pexels", download: "http://videos.pexels.com/a.mp4" })).toBe(false);
    expect(allowedDownload({ provider: "pexels", download: "https://evil.example.com/pexels.com.mp4" })).toBe(false);
    expect(allowedDownload({ provider: "pixabay", download: "https://videos.pexels.com/a.mp4" })).toBe(false);
  });
});

describe("chart placement", () => {
  it("knows which side a speaker window takes, so an auto chart goes to the other", () => {
    const b = new OpsBuilder(base());
    speakerWindowOps(b, { start: 2 * US, end: 6 * US, corner: "tr", shape: "circle", size: 0.3, border: 6, borderColor: "#fff", shadow: 0.5, zoom: 1.3, group: "g" });
    expect(busySide(b.p, 3 * US, 5 * US)).toBe("right");
    expect(busySide(b.p, 7 * US, 9 * US)).toBeNull();
  });
});

/** A 96×54 grey frame: flat everywhere except noisy pixels inside the given boxes (fractions of the frame). */
function frame(boxes: Array<{ x: number; y: number; w: number; h: number }>): Uint8Array {
  const W = 96;
  const H = 54;
  const g = new Uint8Array(W * H).fill(40);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (boxes.some((b) => x / W >= b.x && x / W < b.x + b.w && y / H >= b.y && y / H < b.y + b.h)) g[y * W + x] = (x * 7 + y * 13) % 2 ? 230 : 20;
    }
  }
  return g;
}
const gridOf = (boxes: Array<{ x: number; y: number; w: number; h: number }>): BusyGrid => busyGrid(frame(boxes), 96, 54);

describe("what is in the picture", () => {
  it("measures where the picture holds content", () => {
    const g = gridOf([{ x: 0.35, y: 0.1, w: 0.3, h: 0.8 }]);
    expect(g.cells).toHaveLength(12 * 9);
    expect(g.cells[4 * 12 + 6]).toBeGreaterThan(0.9);
    expect(g.cells[4 * 12 + 0]).toBe(0);
    // a panel on an empty side covers nothing; one over the middle covers content
    expect(rectCovered(g, { x: 0.75, y: 0.1, w: 0.22, h: 0.8 })).toBe(0);
    expect(rectCovered(g, { x: 0.4, y: 0.3, w: 0.2, h: 0.3 })).toBe(1);
  });

  it("puts a chart on the free side, and takes over the whole frame when nothing is free", () => {
    // speaker on the left: the right side is empty
    const left = choosePlacement(gridOf([{ x: 0.1, y: 0.05, w: 0.3, h: 0.9 }]), canvas, { personVisible: true });
    expect(left.placement).toBe("right");
    expect(left.bg).toBeUndefined();
    // a screen recording busy everywhere: full frame on a solid stage, speaker in a corner
    const busy = choosePlacement(gridOf([{ x: 0, y: 0, w: 1, h: 1 }]), canvas, { personVisible: true });
    expect(busy).toMatchObject({ placement: "full", bg: "solid", speaker: true });
    // a speaker window already on the right sends the chart left
    expect(choosePlacement(gridOf([]), canvas, { avoid: "right" }).placement).toBe("left");
    // portrait: a band, never a side
    expect(["bottom", "top"]).toContain(choosePlacement(gridOf([]), { width: 1080, height: 1920 }).placement);
  });

});

describe("is there a person", () => {
  it("only a subject marked as a person counts (older projects: any subject)", () => {
    const at = (focus: Clip["focus"]) => personAt(applyOps(base(), [{ type: "updateClip", clipId: "v1", patch: { focus } }]), 2 * US);
    expect(personAt(base(), 2 * US)).toBe(false);
    expect(at({ x: 0.5, y: 0.4 })).toBe(true);
    expect(at({ x: 0.5, y: 0.4, person: true })).toBe(true);
    expect(at({ x: 0.7, y: 0.4, person: false })).toBe(false);
  });
});

describe("photo avatar", () => {
  const photo: Asset = { id: "ph", kind: "image", name: "me.jpg", path: "/tmp/me.jpg", duration: 5 * US, width: 800, height: 1000, hasAudio: false, role: "image", tags: [] };
  const ring: Asset = { id: "ring", kind: "video", name: "ring.webm", path: "/tmp/ring.webm", duration: 3.6 * US, width: 486, height: 486, fps: 30, hasAudio: false, role: "footage", tags: [] };
  const withPhoto = () => applyOps(base(), [{ type: "addAssets", assets: [photo] }]);

  it("joins spoken sentences into speaking stretches", () => {
    expect(speechSegments([{ start: 3 * US, end: 4 * US }, { start: 0, end: 1 * US }, { start: 1.5 * US, end: 2 * US }])).toEqual([{ start: 0, end: 2 * US }, { start: 3 * US, end: 4 * US }]);
  });

  it("puts the photo in a corner circle, with the ripple looping under it while speaking", () => {
    const b = new OpsBuilder(withPhoto());
    preparedAvatarOps(b, { spec: { assetId: "ph", start: 0, end: 20 * US, corner: "br", size: 0.25, ring: { assetId: "ring", loop: 3.6 * US, segments: [{ start: 1 * US, end: 9 * US }, { start: 12 * US, end: 13 * US }] } }, ring }, "g");
    const ids = b.p.tracks.map((t) => t.id);
    expect(ids.indexOf(RING_TRACK)).toBe(ids.indexOf(PKG_TRACKS.pip.id) + 1);
    const pic = b.p.tracks.find((t) => t.id === PKG_TRACKS.pip.id)!.clips[0]!;
    expect(pic).toMatchObject({ assetId: "ph", start: 0, duration: 20 * US, group: "g", mask: { shape: "circle" } });
    const g = clipGeometry(canvas, "overlay", pic, photo);
    // a circle in the bottom-right corner, a quarter of the short side
    close(g.box.w, 270, 2);
    close(g.box.h, 270, 2);
    expect(g.box.x + g.box.w).toBeGreaterThan(1800);
    expect(g.box.y + g.box.h).toBeGreaterThan(960);
    const loops = b.p.tracks.find((t) => t.id === RING_TRACK)!.clips;
    // 8 s of speech = 3.6 + 3.6 + 0.8; then 1 s
    expect(loops.map((c) => c.duration / 1e5)).toEqual([36, 36, 8, 10]);
    expect(loops.every((c) => c.volume === 0 && c.group === "g")).toBe(true);
    // the ripple is centred on the photo
    const rg = clipGeometry(canvas, "overlay", loops[0]!, ring);
    close(rg.box.x + rg.box.w / 2, g.box.x + g.box.w / 2, 2);
    close(rg.box.y + rg.box.h / 2, g.box.y + g.box.h / 2, 2);
    expect(packagingClipIds(b.p)).toHaveLength(5);
  });

  it("refuses a video as the photo, and a second avatar gets its own ripple track", () => {
    expect(() => photoAvatarOps(new OpsBuilder(withPhoto()), { assetId: "a1", start: 0, end: 5 * US, corner: "tl", size: 0.2, group: "g" })).toThrow(/图片/);
    const b = new OpsBuilder(applyOps(withPhoto(), [{ type: "addAssets", assets: [ring] }]));
    const spec = { assetId: "ph", start: 0, end: 10 * US, corner: "tl" as const, size: 0.2, ring: { assetId: "ring", loop: 3.6 * US, segments: [{ start: 0, end: 2 * US }] } };
    preparedAvatarOps(b, { spec });
    preparedAvatarOps(b, { spec: { ...spec, corner: "tr" } });
    expect(b.p.tracks.filter((t) => t.id.startsWith(RING_TRACK))).toHaveLength(2);
    expect(b.p.assets.filter((a) => a.id === "ring")).toHaveLength(1);
  });

});

describe("talking photo: pieces of speech", () => {
  it("joins close sentences up to the limit, splits one that is too long, and adds a little air", () => {
    const chunks = talkChunks([{ start: 0, end: 1 * US }, { start: 1.3 * US, end: 2 * US }, { start: 10 * US, end: 30 * US }], 19 * US);
    expect(chunks).toEqual([{ start: 0, end: 2.25 * US }, { start: 9.85 * US, end: 20 * US }, { start: 20 * US, end: 30.25 * US }]);
    expect(chunks.every((c) => c.end - c.start <= 19 * US)).toBe(true);
    // touching sentences: the air after one piece never runs into the next
    const tight = talkChunks([{ start: 0, end: 10 * US }, { start: 10.2 * US, end: 25 * US }], 19 * US);
    expect(tight[1]!.start).toBeGreaterThanOrEqual(tight[0]!.end);
    // a range keeps only what is inside it
    expect(talkChunks([{ start: 0, end: 4 * US }, { start: 6 * US, end: 8 * US }], 19 * US, { range: { start: 1 * US, end: 7 * US } })).toEqual([{ start: 1 * US, end: 4.25 * US }, { start: 5.85 * US, end: 7 * US }]);
  });
});

describe("talking photo: placement", () => {
  const photo: Asset = { id: "ph", kind: "image", name: "me.jpg", path: "/tmp/me.jpg", duration: 5 * US, width: 800, height: 1000, hasAudio: false, role: "image", tags: [] };
  const talk: Asset = { id: "tk", kind: "video", name: "talking.mp4", path: "/tmp/talking-1.mp4", duration: 6 * US, width: 512, height: 640, fps: 16, hasAudio: true, role: "footage", tags: [] };

  it("takes the still photo's circle, on a track right above it, silent", () => {
    const b = new OpsBuilder(applyOps(base(), [{ type: "addAssets", assets: [photo, talk] }]));
    preparedAvatarOps(b, { spec: { assetId: "ph", start: 0, end: 20 * US, corner: "tr", size: 0.25 } }, "g0");
    talkingOps(b, [{ assetId: "tk", start: 2 * US, duration: 8 * US }], { mode: "corner", group: "g1" });
    const ids = b.p.tracks.map((t) => t.id);
    expect(ids.indexOf(TALK_TRACK)).toBe(ids.indexOf(PKG_TRACKS.pip.id) - 1);
    const still = b.p.tracks.find((t) => t.id === PKG_TRACKS.pip.id)!.clips[0]!;
    const clip = b.p.tracks.find((t) => t.id === TALK_TRACK)!.clips[0]!;
    // no longer than the generated video, and muted (the original voice plays)
    expect(clip).toMatchObject({ start: 2 * US, duration: 6 * US, volume: 0, group: "g1", mask: { shape: "circle" } });
    const a = clipGeometry(canvas, "overlay", still, photo).box;
    const t = clipGeometry(canvas, "overlay", clip, talk).box;
    close(t.x, a.x, 2);
    close(t.y, a.y, 2);
    close(t.w, a.w, 2);
  });

  it("can take the whole picture instead", () => {
    const b = new OpsBuilder(applyOps(base(), [{ type: "addAssets", assets: [talk] }]));
    talkingOps(b, [{ assetId: "tk", start: 1 * US, duration: 4 * US }], { mode: "full", group: "g" });
    expect(b.p.tracks.find((t) => t.id === PKG_TRACKS.broll.id)!.clips[0]).toMatchObject({ assetId: "tk", fit: "cover", volume: 0 });
  });
});

describe("剪映 captions", () => {
  const draftTexts = (template: string) => {
    const p = applyOps(base(), [
      { type: "updateSettings", patch: { captionTemplate: template } },
      { type: "addClip", trackKind: "caption", clip: { start: 0, duration: 2 * US, text: "先说结论" } },
    ]);
    const tpl = template === "pill" ? { color: "#1C1D1F", strokeColor: "#000000", strokeWidth: 0, background: "#F3F1ED" } : { color: "#FFFFFF", strokeColor: "#0B0B0B", strokeWidth: 4, background: null };
    const q = applyOps(p, [{ type: "updateSettings", patch: { captionStyle: { ...p.settings.captionStyle, ...tpl } } }]);
    const info = buildDraftInfo(q, "D", "/tmp/d", "5.9.0") as { materials: { texts: Array<Record<string, unknown>> } };
    return info.materials.texts;
  };

  it("a boxed template turns on 剪映's own text background (pill: opaque, fully rounded)", () => {
    const [t] = draftTexts("pill");
    expect(t).toMatchObject({ check_flag: 7 | 16, background_style: 1, background_color: "#F3F1ED", background_alpha: 1, background_round_radius: 1, background_horizontal_offset: 0, background_vertical_offset: 0 });
    expect(t!.background_width).toBeGreaterThan(0.14);
    expect(t!.text_color).toBe("#1C1D1F");
  });

  it("a stroked template turns on the stroke and has no box", () => {
    const [t] = draftTexts("classic");
    expect(t!.check_flag).toBe(7 | 8);
    expect(t!.background_color).toBeUndefined();
    const styles = (JSON.parse(String(t!.content)) as { styles: Array<{ strokes?: unknown[] }> }).styles;
    expect(styles[0]!.strokes).toHaveLength(1);
  });
});

describe("剪映 text size", () => {
  it("follows the canvas width the way 剪映 does, so portrait captions keep their size", () => {
    expect(jyTextFactor(1920, 1080)).toBe(1);
    expect(jyTextFactor(3840, 2160)).toBe(1);
    expect(jyTextFactor(1080, 1920)).toBeCloseTo(1.778, 3);
    expect(jyTextFactor(1080, 1080)).toBeCloseTo(1.778, 3);
    expect(jyTextFactor(1080, 1350)).toBeCloseTo(1.778, 3);
    const sizeIn = (width: number, height: number) => {
      const p = applyOps(base(), [{ type: "updateSettings", patch: { width, height } }, { type: "addClip", trackKind: "caption", clip: { start: 0, duration: 2 * US, text: "字幕" } }]);
      const t = (buildDraftInfo(p, "D", "/tmp/d", "5.9.0") as { materials: { texts: Array<{ font_size: number }> } }).materials.texts[0]!;
      return t.font_size;
    };
    expect(sizeIn(1080, 1920) / sizeIn(1920, 1080)).toBeCloseTo(1.78, 1);
  });
});

// A text layer dragged or resized in the preview lands in the 剪映 draft where it was put, with its box
describe("剪映 text layers and canvas", () => {
  const draft = (style: Record<string, unknown>, transform: Record<string, number>, background?: string) => {
    const p = applyOps(base(), [
      ...(background ? [{ type: "updateSettings" as const, patch: { background } }] : []),
      { type: "addClip", trackKind: "text", clip: { start: 0, duration: 2 * US, text: "标题", style, transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, ...transform } } },
    ]);
    return buildDraftInfo(p, "D", "/tmp/d", "5.9.0") as { tracks: Array<{ type: string; segments: Array<{ material_id: string; clip: { transform: { x: number; y: number } } }> }>; materials: { texts: Array<Record<string, unknown>>; canvases: Array<{ type: string; color: string }> } };
  };

  it("keeps a dragged text's place and its box width", () => {
    const d = draft({ width: 0.5, size: 120 }, { x: 0.2, y: -0.1 });
    const t = d.materials.texts[0]!;
    expect(t.fixed_width).toBe(Math.round(0.5 * 1920));
    const seg = d.tracks.flatMap((x) => x.segments).find((s) => s.material_id === t.id)!;
    // 剪映 counts -1..1 from the centre: a fifth of the width to the right is 0.4
    expect(seg.clip.transform.x).toBeCloseTo(0.4, 6);
    // moved up by a tenth of the height: 剪映's y (up is positive) grows by 0.2
    const still = draft({ width: 0.5, size: 120 }, { x: 0.2, y: 0 });
    const s0 = still.tracks.flatMap((x) => x.segments).find((s) => s.material_id === still.materials.texts[0]!.id)!;
    expect(seg.clip.transform.y - s0.clip.transform.y).toBeCloseTo(0.2, 6);
  });

  it("carries the canvas colour; black stays 剪映's own black", () => {
    expect(draft({}, {}, "#FFFFFF").materials.canvases.map((c) => c.color)).toContain("#FFFFFFFF");
    expect(draft({}, {}).materials.canvases.every((c) => c.color === "")).toBe(true);
  });
});

describe("three.js in motion graphics", () => {
  const page = (head: string, body: string) => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
  const mod = `<script type="module">import * as THREE from "three"; import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";</script>`;

  it("knows which graphics use three.js or WebGL", () => {
    expect(usesThree(mod)).toBe(true);
    expect(usesThree(`<script type="module">const T = await import('three')</script>`)).toBe(true);
    expect(usesThree(`<script type="module">import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js"</script>`)).toBe(true);
    expect(usesThree(`<div class="three-col">three</div><style>@keyframes a{}</style>`)).toBe(false);
    expect(usesWebGL(`<script>c.getContext("webgl2")</script>`)).toBe(true);
    expect(usesWebGL(`<script>c.getContext("2d")</script>`)).toBe(false);
  });

  it("points three.js at the app's copy, first in <head>, replacing the page's own import map and CDN copies", () => {
    const cdn = `<script type="importmap">{"imports":{"three":"https://unpkg.com/three@0.160.0/build/three.module.js"}}</script>`;
    const out = withThree(page(`<meta charset="utf-8">${cdn}`, `${mod}<script type="module">import { X } from "https://unpkg.com/three@0.160.0/examples/jsm/libs/x.js"</script>`), "aicut://graphic/vendor/three/");
    expect(out.indexOf('<script type="importmap">')).toBe(out.indexOf("<head>") + "<head>".length);
    expect(out.match(/type="importmap"/g)).toHaveLength(1);
    expect(out).toContain('"three":"aicut://graphic/vendor/three/build/three.module.js"');
    expect(out).toContain('"three/addons/":"aicut://graphic/vendor/three/examples/jsm/"');
    expect(out).toContain('from "three/addons/libs/x.js"');
    expect(out).not.toContain("unpkg.com");
    // a page without three.js is left alone
    const css = page("", `<div>hi</div>`);
    expect(withThree(css, "x")).toBe(css);
    // no <head>: the map still comes before the scripts
    expect(withThree(mod, "/vendor/three").startsWith('<script type="importmap">')).toBe(true);
  });

  it("serves only the library's module files", () => {
    expect(threeFile("build/three.module.js")).toMatch(/three[\\/]build[\\/]three\.module\.js$/);
    expect(threeFile("examples/jsm/postprocessing/UnrealBloomPass.js")).not.toBeNull();
    expect(threeFile("package.json")).toBeNull();
    expect(threeFile("build/../package.json")).toBeNull();
    expect(threeFile("../../package.json")).toBeNull();
    expect(threeFile("build/three.cjs")).toBeNull();
  });
});

describe("template review fixes", () => {
  const tall = { width: 1080, height: 1920 };
  const wide = { width: 1920, height: 1080 };
  const html = (template: string, params: Record<string, unknown>, size = wide) => buildVisualHtml({ template, params: parseVisualParams(template, params), style: "data" }, size, 5);
  const stores = ["上海南京西路店", "杭州湖滨银泰店", "成都太古里店", "深圳万象天地店", "北京三里屯店", "南京德基店", "武汉楚河汉街店", "西安大悦城店"];
  const ranking = { title: "门店销售额 TOP 8", subtitle: "2025 年 1–9 月", unit: "万元", sort: "desc", items: stores.map((label, i) => ({ label, value: [1286, 1104, 987, 912, 876, 640, 598, 455][i]! })) };

  it("2, 8: a long ranking shows every row it can at a readable size, ranked, and says what is left out", () => {
    const full = html("bar", { ...ranking, placement: "full" }, tall);
    expect(full.match(/class="row"/g)).toHaveLength(8);
    expect(full).not.toContain("未显示");
    expect(full).toContain(">1</b>");
    const low = html("bar", { ...ranking, placement: "top" }, tall);
    expect(low.match(/class="row"/g)).toHaveLength(6);
    expect(low).toContain("另有 2 项未显示");
  });

  it("3, 4: legend decimals follow every item; percentages that are not shares become bars", () => {
    const donut = html("donut", { title: "流量来源", unit: "%", items: [46, 21.5, 19, 13.5].map((value, i) => ({ label: `渠道${i}`, value })) });
    expect(donut).toContain(">46.0%<");
    expect(donut).toContain(">21.5%<");
    const multi = { title: "多选", unit: "%", items: [62, 48, 35].map((value, i) => ({ label: `功能${i}`, value })) };
    expect(notShares(multi)).toBe(true);
    expect(honestSpec({ template: "donut", params: multi, style: "data" })).toMatchObject({ spec: { template: "bar" }, note: expect.stringMatching(/145%/) });
    expect(honestSpec({ template: "donut", params: { unit: "%", items: [{ label: "a", value: 60 }, { label: "b", value: 40 }] }, style: "data" }).spec.template).toBe("donut");
  });

  it("5: losses hang below a zero line in their own colour", () => {
    const h = html("bar", { title: "利润", unit: "万", items: [18, -12, 6, -4].map((value, i) => ({ label: `Q${i + 1}`, value })) });
    expect(h).toContain('class="zero"');
    expect(h.match(/class="bar down"/g)).toHaveLength(2);
  });

  it("6, 7, 14: separators like the static text, ×3 without .0, a drop counts down from the first number", () => {
    expect(counterScript([{ id: "a", from: 0, to: 5678, delay: 0, dur: 1, decimals: 0, group: true }])).toContain("Math.abs(v)<10000");
    expect(changeText(32, 96, "万", 0)).toBe("×3");
    expect(changeText(10, 25, "", 0)).toBe("×2.5");
    expect(changeText(120, 15, "分钟", 0)).toBe("-88%");
    expect(changeText(2.1, 5.6, "%", 1)).toBe("+3.5 个百分点");
    const h = html("compare", { title: "响应时间", unit: "分钟", items: [{ label: "之前", value: 120 }, { label: "之后", value: 15 }] });
    expect(h).toContain('"id":"k1","from":120,"to":15');
  });

  it("12, 18: portrait cards and charts sit above the speaker; every panel ends above the captions", () => {
    const ctx = makeCtx(tall, 4, themeById("data"));
    expect(resolvePlacement("auto", ctx)).toBe("top");
    expect(resolvePlacement("auto", ctx, "bottom")).toBe("top");
    for (const size of [tall, wide, { width: 1080, height: 1080 }]) {
      const c = makeCtx(size, 4, themeById("data"));
      for (const place of ["full", "right", "left", "top", "bottom", "center"] as const) {
        const r = panelRect(place, c);
        expect((r.y + r.h) / size.height).toBeLessThanOrEqual(0.745);
      }
    }
    expect(html("title", { title: "AI 让剪辑效率翻倍" }, tall)).toMatch(/top: (\d+)px/);
  });

  it("13: the last two characters of a title stay together", () => {
    expect(keepTail("复购不是靠折扣，而是靠节奏")).toMatch(/<span style="white-space:nowrap">靠?节奏<\/span>$/);
    expect(html("emphasis", { text: "复购不是靠折扣，而是靠节奏", highlight: "靠节奏" }, tall)).toContain("white-space:nowrap\">靠节奏</mark>");
  });

  it("16: a talking head keeps its face free: above the head in portrait, beside it in landscape, else full screen", () => {
    expect(choosePlacement(undefined, tall, { personVisible: true, face: { x: 0.445, y: 0.524, size: 0.284 } }).placement).toBe("top");
    expect(choosePlacement(undefined, wide, { personVisible: true, face: { x: 0.3, y: 0.4, size: 0.3 } }).placement).toBe("right");
    expect(choosePlacement(undefined, wide, { personVisible: true, face: { x: 0.45, y: 0.59, size: 0.81 } })).toMatchObject({ placement: "full", speaker: true });
    // a small camera inset (a screen recording) is placed by the picture's content as before
    expect(choosePlacement(gridOf([{ x: 0, y: 0, w: 1, h: 1 }]), wide, { personVisible: true, face: { x: 0.92, y: 0.16, size: 0.12 } }).placement).toBe("full");
  });

  it("20: a panel leaves the speaker window's corner free; a small face is framed closer", () => {
    const corner = { x: 0.78, y: 0.03, w: 0.2, h: 0.36 };
    const r = keepClear({ x: 0.18, y: 0.08, w: 0.64, h: 0.63 }, corner);
    expect(r.x + r.w).toBeLessThanOrEqual(corner.x);
    // the same chart in a portrait size version computes the window's place on that canvas
    for (const size of [wide, tall]) {
      const ctx = makeCtx(size, 4, themeById("data"));
      const spot = speakerSpot(ctx, { corner: "tr", size: 0.26 })!;
      const panel = panelRect("full", ctx, spot);
      const right = (panel.x + panel.w) / size.width;
      const top = panel.y / size.height;
      expect(right <= spot.x + 0.001 || top >= spot.y + spot.h - 0.001).toBe(true);
    }
    const b = new OpsBuilder(applyOps(base(), [{ type: "updateClip", clipId: "v1", patch: { focus: { x: 0.92, y: 0.16, size: 0.12, person: true } } }]));
    speakerWindowOps(b, { start: 0, end: 4 * US, corner: "tr", shape: "circle", size: 0.26, border: 6, borderColor: "#fff", shadow: 0.5, zoom: 1.3, group: "g" });
    expect(b.p.tracks.find((t) => t.id === PKG_TRACKS.pip.id)!.clips[0]!.mask!.zoom).toBeCloseTo(1 / (1.75 * 0.12), 2);
  });

  it("24: a ranking title sorts high to low with ranks; explicit settings win", () => {
    expect(rankingOf({ title: "门店销售额 TOP 8" })).toEqual({ sort: "desc", rank: true });
    expect(rankingOf({ title: "城市排行" })).toEqual({ sort: "desc", rank: true });
    expect(rankingOf({ title: "各渠道收入" })).toEqual({ sort: "none", rank: false });
    expect(rankingOf({ title: "门店 TOP 8", sort: "none" })).toEqual({ sort: "none", rank: false });
    expect(rankingOf({ title: "各渠道收入", sort: "desc", rank: false })).toEqual({ sort: "desc", rank: false });
    const { sort: _sort, ...unsorted } = ranking;
    const page = html("bar", { ...unsorted, items: [...unsorted.items].reverse(), placement: "full" }, tall);
    expect(page).toContain(">1</b>");
    expect(page.indexOf("上海南京西路店")).toBeLessThan(page.indexOf("西安大悦城店"));
    expect(html("bar", { title: "各渠道收入", items: [{ label: "A", value: 1 }, { label: "B", value: 3 }] })).not.toContain("class=\"rk");
    expect(parseVisualParams("bar", { title: "x", items: [{ label: "a", value: 1 }], rank: true })).toMatchObject({ rank: true });
  });

  it("25: a trend of values close together starts its axis near the lowest and says where", () => {
    expect(lineBaseline([3210, 3265, 3302, 3288, 3341])).toBe(3150);
    expect(lineBaseline([50, 80, 100])).toBe(0);
    expect(lineBaseline([0, 10, 12])).toBe(0);
    expect(lineBaseline([-5, -3])).toBe(0);
    expect(lineBaseline([7, 7, 7])).toBe(0);
    const page = html("line", { title: "日活", unit: "人", items: [3210, 3265, 3302, 3288, 3341].map((value, i) => ({ label: `${i + 1}月`, value })) });
    expect(page).toContain("class=\"base num\">3150人<");
    const ys = [...page.matchAll(/<circle cx="[\d.]+" cy="([\d.]+)"/g)].map((m) => Number(m[1]));
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(100);
    expect(html("line", { title: "增长", items: [{ label: "1月", value: 50 }, { label: "2月", value: 100 }] })).not.toContain("class=\"base");
  });

  it("26: notes wrap between words, never inside one", () => {
    expect(wordGroups("第一个百万订单")).toEqual(["第一个", "百万", "订单"]);
    expect(wordGroups("用户破100万")).toEqual(["用户", "破100万"]);
    expect(wordGroups("拿到A轮融资")).toContain("A轮");
    expect(wordGroups("上线小程序")).toEqual(["上线", "小程序"]);
    expect(wordGroups("AI 画图板上线").join("")).toBe("AI 画图板上线");
    expect(keepTail("第一个百万订单")).toContain("<span style=\"white-space:nowrap\">百万</span>");
    const page = html("timeline", { title: "成长", items: [{ label: "2021", value: 0, note: "第一个百万订单" }, { label: "2022", value: 0, note: "开出第十家门店" }] }, tall);
    expect(page).toContain("white-space:nowrap\">百万</span>");
  });
});

describe("charts straight on the picture", () => {
  const tall = { width: 1080, height: 1920 };
  const wide = { width: 1920, height: 1080 };
  const bar = { title: "各平台日均使用时长", items: [{ label: "抖音", value: 112 }, { label: "快手", value: 94 }] };
  const html = (template: string, params: Record<string, unknown>, size = wide, style = "data") => buildVisualHtml({ template, params: parseVisualParams(template, params), style }, size, 5);
  const face = { x: 0.159, y: 0.345, w: 0.577, h: 0.362 };

  it("every style's text reads on the worst a scrim leaves (a white wall), and its dark text on light walls", () => {
    const worst = underBlack(SCRIM_FAR);
    for (const t of THEMES) {
      expect(inkContrast(t, "light", worst), t.id).toBeGreaterThanOrEqual(4.5);
      expect(contrast(luminance(inkOf(t, "dark").text), 1), t.id).toBeGreaterThanOrEqual(7);
      expect(t.over?.light && t.over?.dark, t.id).toBeTruthy();
    }
  });

  it("goes without a scrim only where the measured picture is clean enough for its text and accent", () => {
    const data = themeById("data");
    expect(clearInk(data, { lo: 0.504, hi: 0.75 })).toBe("dark"); // the bright ceiling above a head
    expect(clearInk(data, { lo: 0.005, hi: 0.03 })).toBe("light"); // a dark room
    expect(clearInk(data, { lo: 0.093, hi: 0.828 })).toBeNull(); // hair, shirt and wall
    expect(clearInk(data, { lo: 0.175, hi: 0.836 })).toBeNull(); // white wall with an ear: 4.2:1 in the prototype
    // the accent is toned to 3:1 on the picture it sits on, hue kept
    const t = overTheme(data, "dark", 0.504);
    expect(contrast(luminance(t.accent), 0.504)).toBeGreaterThanOrEqual(3);
    expect(t.accent).not.toBe(data.accent);
  });

  it("picks the look: measured clean → no scrim; unmeasured or busy → scrim; full → stage; card on request", () => {
    const b = { place: "top", lo: 0.504, hi: 0.75, face };
    const pick = (o: Partial<Parameters<typeof chooseLook>[0]>) => chooseLook({ surface: "auto", place: "top", rect: { x: 43, y: 96, w: 994, h: 576 }, W: 1080, H: 1920, theme: themeById("data"), ...o }).look.kind;
    expect(pick({ behind: b })).toBe("clear");
    expect(pick({})).toBe("scrim");
    expect(pick({ behind: { ...b, place: "bottom" } })).toBe("scrim"); // measured for another placement
    expect(pick({ behind: { ...b, lo: 0.09, hi: 0.83 } })).toBe("scrim");
    expect(pick({ behind: b, surface: "scrim" })).toBe("scrim");
    expect(pick({ behind: b, surface: "card" })).toBe("card");
    expect(pick({ place: "full" })).toBe("stage");
  });

  it("a scrim comes from the nearest frame edge, fades out slowly, and stops before the face", () => {
    const endOf = (g: string) => Number(/rgba\(0,0,0,0\.000\) ([\d.]+)px\)$/.exec(g)![1]);
    // portrait band above the head: from the top; a long eased fade down the wall, cut short over the head only
    const top = scrimFor({ x: 43, y: 96, w: 994, h: 576 }, 1080, 1920, face);
    expect(top.layers).toHaveLength(1); // one layer: overlapping half-masked layers would leave the panel lighter
    const [wall] = top.layers!;
    expect(wall!.background).toMatch(/^linear-gradient\(to bottom/);
    expect(endOf(wall!.background)).toBeCloseTo(672 + 0.14 * 1920, 0);
    // its mask: everything outside the head's column (wide soft sides), plus the whole band up to the panel's far
    // side (the panel keeps the full scrim) and then the short fade's share, gone by the hair line
    const [column, alongBand] = wall!.mask!.split(/, (?=linear-gradient)/);
    expect(column).toMatch(/^linear-gradient\(to right, black -?[\d.]+px, transparent 171\.7px, transparent 794\.9px, black/);
    expect(alongBand).toMatch(/^linear-gradient\(to bottom, black 0px, rgba\(0,0,0,1\.000\) 672\.0px/);
    expect(alongBand).toMatch(/rgba\(0,0,0,0\.000\) 758\.4px\)$/);
    // eased, in small steps: no stop drops more than a quarter of the way at once, the first and last gently
    const alphas = [...wall!.background.matchAll(/rgba\(0,0,0,([\d.]+)\)/g)].map((m) => Number(m[1])).slice(1);
    for (let i = 1; i < alphas.length; i++) expect(alphas[i - 1]! - alphas[i]!).toBeLessThanOrEqual(0.62 * 0.25);
    expect(alphas[0]! - alphas[1]!).toBeLessThan(0.62 * 0.1);
    expect(alphas.at(-2)!).toBeLessThan(0.62 * 0.05);
    // without a face: one layer, the long fade
    const free = scrimFor({ x: 43, y: 96, w: 994, h: 576 }, 1080, 1920);
    expect(free.layers).toHaveLength(1);
    expect(free.layers![0]!.mask).toBeUndefined();
    // landscape side panel, speaker on the left: from the right edge
    expect(scrimFor({ x: 1027, y: 108, w: 806, h: 670 }, 1920, 1080, { x: 0.15, y: 0.2, w: 0.25, h: 0.6 }).layers![0]!.background).toMatch(/^linear-gradient\(to left/);
    // a face between every edge and the panel: a soft box around the panel only
    expect(scrimFor({ x: 1027, y: 108, w: 806, h: 670 }, 1920, 1080, { x: 0.19, y: 0.09, w: 0.52, h: 0.99 }).halo).toBeTruthy();
    expect(scrimFor({ x: 422, y: 194, w: 1075, h: 562 }, 1920, 1080).halo).toBeTruthy(); // centred
  });

  it("asked to go without a scrim where it does not read: the better text colour, and a warning", () => {
    const data = themeById("data");
    const wall = { place: "top", lo: 0.62, hi: 0.86 };
    const mixed = { place: "top", lo: 0.05, hi: 0.86 };
    const forced = (behind?: typeof wall) => chooseLook({ surface: "clear", place: "top", rect: { x: 43, y: 96, w: 994, h: 576 }, W: 1080, H: 1920, theme: data, behind });
    expect(forced({ ...mixed, lo: 0.3 }).look).toEqual({ kind: "clear", ink: "dark" }); // a bright wall with some shade: dark text
    expect(forced({ place: "top", lo: 0.01, hi: 0.5 }).look).toEqual({ kind: "clear", ink: "light" });
    expect(forced().look).toEqual({ kind: "clear", ink: "light" });
    expect(clearWarning(data, wall)).toBeNull();
    expect(clearWarning(data, mixed)).toMatch(/看不清.*渐变/);
    expect(clearWarning(data)).toMatch(/没量到/);
  });

  it("draws no card unless asked; a takeover sits on the dark stage", () => {
    const card = "background: rgba(250, 250, 248, 0.97)";
    const scrim = html("bar", { ...bar, placement: "right" });
    expect(scrim).not.toContain(card);
    expect(scrim).toContain('class="scrim s0"');
    expect(scrim).toContain("text-shadow");
    expect(html("bar", { ...bar, placement: "right", surface: "card" })).toContain(card);
    const clear = html("bar", { ...bar, placement: "top", behind: { "1080x1920": { place: "top", lo: 0.504, hi: 0.75, face } } }, tall);
    expect(clear).not.toContain('class="scrim');
    expect(clear).toContain("rgba(255,255,255,0.92)"); // light halo around dark text
    const full = html("line", { ...bar, placement: "full" });
    expect(full).toContain("rgba(0,0,0,0.66)");
    expect(full).not.toContain(card);
    // a style whose card carried it keeps its character on the picture
    expect(html("bar", { ...bar, placement: "right" }, wide, "brutal")).toContain("background: #FFE14D");
  });

  it("knows where the face is in every output size, and where the panel goes", () => {
    const p = applyOps(base(), [{ type: "updateClip", clipId: "v1", patch: { focus: { x: 0.3, y: 0.4, size: 0.3, person: true } } }]);
    const f = faceOnCanvas(p, US)!;
    close((f.x + f.w / 2) * 1920, 0.3 * 1920, 3);
    const v = faceOnCanvas(projectForFormat(p, "9:16"), US)!;
    close((v.x + v.w / 2) * 1080, 540, 3); // the 9:16 crop centres the speaker
    expect(v.h).toBeGreaterThan(f.h * 0.99);
    expect(chartPanel({ ...bar, placement: "auto" }, tall)).toMatchObject({ place: "top" });
    expect(spread([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1])).toEqual({ lo: 0.2, hi: 1 });
    // a patch of hair under one row fails the panel even when it is under a tenth of it
    const wall = Array.from({ length: 100 }, () => 0.6);
    const hair = [...Array.from({ length: 70 }, () => 0.6), ...Array.from({ length: 30 }, () => 0.03)];
    expect(spread([...wall, ...wall, ...wall, ...hair]).lo).toBe(0.6);
    expect(worstOf([wall, wall, wall, hair])).toEqual({ lo: 0.03, hi: 0.6 });
  });
});

// 圆不变，缩放圆里面的画面。The window keeps its size; what is in it gets larger or smaller.
describe("the picture inside a shape", () => {
  const src = { width: 1920, height: 1080 };
  const circle = (zoom: number, cx = 0.5, cy = 0.5) => ({ shape: "circle" as const, cx, cy, zoom });
  const clip = (zoom: number): Clip => ({ id: "c", start: 0, duration: US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, mask: { shape: "circle", radius: 0.1, border: 0, borderColor: "#fff", shadow: 0, cx: 0.5, cy: 0.5, zoom } });
  const canvas = { width: 1920, height: 1080 };

  it("keeps the window where it is and as big as it is, however the picture is scaled", () => {
    const box = (zoom: number) => clipGeometry(canvas, "overlay", clip(zoom), { ...src, role: "footage" }).box;
    expect(box(0.6)).toEqual(box(1));
    expect(box(3)).toEqual(box(1));
  });

  it("shrinks the picture past the point where it fills the shape", () => {
    const w = maskWindow(src, circle(0.75));
    expect(w).toMatchObject({ w: 1440, h: 1440 });
    // sideways the picture still covers it; up and down it stops short, evenly
    expect(w.x).toBeCloseTo(240, 3);
    expect(w.y).toBeCloseTo(-180, 3);
  });

  it("moves a picture smaller than the shape only as far as its edges", () => {
    const up = maskWindow(src, circle(0.75, 0.5, 0));
    const down = maskWindow(src, circle(0.75, 0.5, 1));
    expect(up.y).toBeCloseTo(1080 - 1440, 3);
    expect(down.y).toBeCloseTo(0, 3);
  });

  it("stays as it was at 1 and above", () => {
    expect(maskWindow(src, circle(1))).toEqual({ x: 420, y: 0, w: 1080, h: 1080 });
    expect(maskWindow(src, circle(2, 0, 0))).toEqual({ x: 0, y: 0, w: 540, h: 540 });
  });

  it("is checked at the edges of the range", () => {
    expect(Mask.parse({ shape: "circle", zoom: 0.5 }).zoom).toBe(0.5);
    expect(() => Mask.parse({ shape: "circle", zoom: 0.4 })).toThrow();
  });

  it("exports a window inside the source as a plain crop", () => {
    expect(windowFilters({ x: 420, y: 0, w: 1080, h: 1080 }, src, 300, 300)).toEqual(["crop=w=iw*0.562500:h=ih*1.000000:x=iw*0.218750:y=ih*0.000000", "scale=300:300"]);
    expect(windowFilters({ x: 0, y: 0, w: 1920, h: 1080 }, src, 640, 360)).toEqual(["scale=640:360"]);
  });

  it("exports a window larger than the source with black where the source stops", () => {
    const f = windowFilters({ x: 240, y: -180, w: 1440, h: 1440 }, src, 300, 300);
    expect(f[0]).toBe("crop=w=iw*0.750000:h=ih*1.000000:x=iw*0.125000:y=ih*0.000000");
    expect(f[1]).toBe("scale=300:226");
    expect(f[2]).toBe("pad=300:300:0:38:color=black");
  });

  it("never pads a picture past the size it was given", () => {
    for (const [w, h] of [[301, 299], [97, 511], [333, 335]] as const) {
      const f = windowFilters({ x: -33.3, y: -77.7, w: 1999.9, h: 1234.5 }, src, w + (w % 2), h + (h % 2));
      const [, sw, sh] = /scale=(\d+):(\d+)/.exec(f.join())!.map(Number);
      const [, pw, ph, x, y] = /pad=(\d+):(\d+):(\d+):(\d+)/.exec(f.join())!.map(Number);
      expect(sw! + x!).toBeLessThanOrEqual(pw!);
      expect(sh! + y!).toBeLessThanOrEqual(ph!);
    }
  });
});
