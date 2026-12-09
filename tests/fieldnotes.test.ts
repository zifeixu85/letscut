import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { US, clipEnd, type Asset, type Project } from "../src/core/model.ts";
import { applyOps, type OpInput } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";
import { DARK_SWITCH, LEVEL_HISTORY } from "../src/core/fieldnotes/layers.ts";
import { mergeStyles, minifyCss, stageFit } from "../src/core/fieldnotes/page.ts";
import { SCENES } from "../src/core/fieldnotes/scenes.ts";
import { ENGINE_FIXED, beatParams, planStoryboard, type EngineBeat } from "../src/core/fieldnotes/storyboard.ts";
import { MAX_GRAPHIC_SECONDS, TRACKS, chaptersOf, fieldnotesTrackOps, parseChapterText, scenesOf, syncOps, unusedGenerated, type GraphicSpec, type SyncContext } from "../src/core/fieldnotes/sync.ts";
import { FIELDNOTES_TEMPLATES, buildFieldnotesHtml, isDarkScene, parseFieldnotesParams } from "../src/core/fieldnotes/templates.ts";
import { registerFieldnotesTemplates } from "../src/core/fieldnotes/registry.ts";
import { concatList } from "../src/server/fieldnotes/flatten.ts";
import { buildVisualHtml, templateInfo } from "../src/core/visuals/templates.ts";
import { projectForFormat } from "../src/core/visuals/formats.ts";

/** One sample shot per layout, in the storyboard's own format. */
const SAMPLES: Record<string, EngineBeat["v"]> = {
  opener: { type: "opener" },
  toc: { type: "toc", focus: [0, 1] },
  chapter: { type: "chapter", no: "01", title: "开店第一年", sub: "先把账算清楚" },
  statement: { type: "statement", lines: ["生意不好", "[[不是因为咖啡]]"], big: true },
  quote: { type: "quote", text: "一杯咖啡是入口，[[不是生意的全部]]。", by: "林夏" },
  bullets: { type: "bullets", title: "每天在店里的人", items: ["店长", "咖啡师", "兼职：周末帮忙"] },
  flow: { type: "flow", title: "从一杯到一家店", steps: ["熟客的固定口味", "反复点的组合", "做成店里的招牌"] },
  compare: { type: "compare", title: "变了什么", left: { name: "开业前", items: ["只想着装修"] }, right: { name: "开业后", items: ["天天看客流"] } },
  layers: { type: "layers", title: "成本的三层", items: ["房租：最容易被看见", "人工", "损耗"], hi: 2 },
  chat: { type: "chat", msgs: [{ who: "房东", text: "下个月房租涨两成。" }, { who: "我", text: "我先把这三个月的账拿给你看。" }] },
  term: { type: "term", tag: "名词", en: "COGS", zh: "Cost of Goods Sold", def: "销售成本", eg: "一杯拿铁的豆子、奶和杯子" },
  number: { type: "number", tag: "第一个月", value: "1,280", unit: "杯", label: "卖出的咖啡", sub: "30 天" },
  bars: { type: "bars", title: "客人为什么回来？", note: "可多选", items: [["离家近", 111], ["咖啡好喝", 91]], hi: 1 },
  hub: { type: "hub", center: "一本账", nodes: ["收银机", "外卖平台", "进货单"], title: "每天对一次账" },
  casefile: { type: "casefile", tag: "CASE · 社区咖啡馆", rows: [["起家", "两张桌子"], ["店主诉求", "撑过第一年"]], stamp: "待验证" },
  loop: { type: "loop", nodes: ["进货", "出杯", "收钱", "对账"], center: "一周一轮" },
  stamp: { type: "stamp", text: "入口可以低", sub: "但[[责任不能含糊]]", color: "sig" },
  timeline: { type: "timeline", items: [{ y: "2024", t: "辞职开店" }, { y: "2025", t: "开第二家" }] },
  checklist: { type: "checklist", title: "三个问题", items: ["客流够不够？", "复购高不高？", "现金流撑几个月？"], from: 1, focus: 2 },
  end: { type: "end", sub: "评论区告诉我你卡在哪一步", next: "下一条" },
};

const SIZE = { width: 1920, height: 1080 };

/** Server-free asset maker for tests: same shape as server/fieldnotes/graphics.ts, id from the spec. */
const fakeAssetFor = (spec: GraphicSpec): Asset => {
  const key = createHash("sha1").update(JSON.stringify([spec.template, spec.params, spec.seconds, spec.fps])).digest("hex").slice(0, 16);
  return {
    id: `ast_fn_${key}`, kind: "video", name: `${spec.label}.webm`, path: `/tmp/fn/${key}.webm`, html: buildFieldnotesHtml(spec.template, spec.params, SIZE, spec.seconds),
    visual: { template: spec.template, params: spec.params, style: "fieldnotes" }, duration: Math.round(spec.seconds * US), width: 1920, height: 1080, fps: spec.fps, hasAudio: false, role: "graphic", tags: ["现场手记"],
  };
};
const ctx = (level: SyncContext["level"] = (_f, n) => Array.from({ length: n }, () => 0)): SyncContext => ({ assetFor: fakeAssetFor, level, defaults: { brand: "林夏 · 小店手记", orb: ENGINE_FIXED.orb } });

const sync = (p: Project, c = ctx()): Project => applyOps(p, syncOps(p, c));

/** A small 「现场手记」 project: shots of the given layouts (seconds each), chapters at shots, one voice clip per shot. */
function project(shots: Array<{ type: string; seconds: number; hold?: boolean; v?: Partial<EngineBeat["v"]> }>, chapters: Array<{ at: number; text: string }> = []): Project {
  const p0 = createProject("t", { width: 1920, height: 1080 });
  const voice: Asset = { id: "voice", kind: "audio", name: "v.wav", path: "/tmp/v.wav", duration: 600 * US, hasAudio: true, role: "voice", tags: [] };
  const ops: OpInput[] = [
    { type: "addTrack", kind: "text", id: TRACKS.chapters, index: 2 },
    { type: "updateTrack", trackId: TRACKS.chapters, patch: { hidden: true } },
    { type: "addTrack", kind: "overlay", id: TRACKS.hud, index: 3 },
    { type: "addTrack", kind: "overlay", id: TRACKS.scenes, index: 4 },
    { type: "addTrack", kind: "video", id: TRACKS.bg, index: 5 },
    { type: "addAssets", assets: [voice] },
  ];
  let at = 0;
  shots.forEach((s, i) => {
    const { template, params } = beatParams({ ...SAMPLES[s.type]!, ...s.v } as EngineBeat["v"], i, Boolean(s.hold));
    const a = fakeAssetFor({ template, params, seconds: s.seconds, fps: 30, label: s.type });
    const start = Math.round(at * US);
    ops.push({ type: "addAssets", assets: [a] }, { type: "addClip", trackId: TRACKS.scenes, clip: { id: `s${i}`, assetId: a.id, start, duration: Math.round(s.seconds * US) } });
    ops.push({ type: "addClip", trackKind: "voice", clip: { id: `v${i}`, assetId: "voice", start: start + 250_000, duration: Math.round((s.seconds - 0.5) * US), in: start } });
    at += s.seconds;
  });
  chapters.forEach((c, i) => ops.push({ type: "addClip", trackId: TRACKS.chapters, clip: { id: `c${i}`, start: Math.round(c.at * US), duration: US, text: c.text } }));
  return applyOps(p0, ops);
}

const clipsOf = (p: Project, id: string) => p.tracks.find((t) => t.id === id)!.clips;
const paramsOf = (p: Project, clipId: string) => {
  const c = p.tracks.flatMap((t) => t.clips).find((x) => x.id === clipId)!;
  return p.assets.find((a) => a.id === c.assetId)!.visual!.params as Record<string, unknown>;
};

describe("现场手记 templates", () => {
  it("has every layout of the 16:9 engine plus the two generated layers", () => {
    const ids = FIELDNOTES_TEMPLATES.map((t) => t.id);
    for (const type of ["statement", "quote", "bullets", "flow", "compare", "layers", "chat", "term", "number", "bars", "hub", "casefile", "loop", "stamp", "timeline", "checklist", "chapter", "end", "opener", "toc"]) expect(ids).toContain(`fn-${type}`);
    expect(ids).toEqual(expect.arrayContaining(["fn-bg", "fn-hud"]));
    expect(Object.keys(SCENES)).toHaveLength(20);
  });

  it("builds a self-contained page for every sample, with the text in it and duplicate style attributes merged", () => {
    for (const [type, v] of Object.entries(SAMPLES)) {
      const { template, params } = beatParams(v, 0, false);
      const html = buildFieldnotesHtml(template, params, SIZE, 6);
      expect(html, type).toContain("window.render=");
      expect(html, type).not.toMatch(/style="[^"]*"\s+style="/);
      expect(html, type).not.toMatch(/https?:\/\//);
    }
    expect(buildFieldnotesHtml("fn-statement", beatParams(SAMPLES.statement!, 0, false).params, SIZE, 5)).toContain('<mark style="--md:');
  });

  it("keeps the engine's fixed texts and alternates statement layouts by shot position", () => {
    expect(beatParams(SAMPLES.opener!, 0, false).params).toMatchObject({ cta: ENGINE_FIXED.opener.cta, title: ENGINE_FIXED.opener.title });
    expect(beatParams(SAMPLES.end!, 0, false).params).toMatchObject({ title: ENGINE_FIXED.end.title, keys: ENGINE_FIXED.end.keys });
    expect(beatParams(SAMPLES.end!, 0, false).params).not.toHaveProperty("next");
    expect(beatParams(SAMPLES.statement!, 0, false).params.layout).toBe("side");
    expect(beatParams(SAMPLES.statement!, 1, false).params.layout).toBe("center");
    expect(beatParams(SAMPLES.bars!, 0, false).params.items).toEqual([{ label: "离家近", value: 111 }, { label: "咖啡好喝", value: 91 }]);
    expect(beatParams(SAMPLES.casefile!, 0, false).params.rows).toEqual([{ k: "起家", v: "两张桌子" }, { k: "店主诉求", v: "撑过第一年" }]);
  });

  it("rejects bad params with a readable message", () => {
    expect(() => parseFieldnotesParams("fn-loop", { center: "x", nodes: ["a"] })).toThrow(/现场手记·循环/);
    expect(() => parseFieldnotesParams("fn-nope", {})).toThrow(/没有这个现场手记模板/);
  });

  it("joins the shared registries: rebuilt like any graphic, and charts can take the 现场手记 look", () => {
    registerFieldnotesTemplates();
    registerFieldnotesTemplates();
    expect(templateInfo("fn-quote")?.name).toBe("现场手记·引用".replace("引用", "金句"));
    const params = beatParams(SAMPLES.quote!, 0, false).params;
    expect(buildVisualHtml({ template: "fn-quote", params }, SIZE, 5)).toBe(buildFieldnotesHtml("fn-quote", params, SIZE, 5));
    expect(buildVisualHtml({ template: "bar", params: { title: "回头客", items: [{ label: "离家近", value: 111 }] }, style: "fieldnotes" }, SIZE, 5)).toContain("#FF5A1F");
    // a 9:16 version rebuilds the scenes for the tall canvas (stage letterboxed)
    const p = sync(project([{ type: "quote", seconds: 4 }]));
    const tall = projectForFormat({ ...p, settings: { ...p.settings, formats: [{ id: "9:16" }] } }, "9:16");
    const scene = tall.assets.find((a) => a.id === clipsOf(tall, TRACKS.scenes)[0]!.assetId)!;
    expect(scene.html).toContain("transform: scale(0.56250)");
    expect(minifyCss(".a { b: 1px 2px; c: d }\n.e{}")).toBe(".a{b: 1px 2px;c: d}.e{}");
  });

  it("marks the night layouts and fits the 1920×1080 stage into other sizes", () => {
    expect(isDarkScene("fn-quote")).toBe(true);
    expect(isDarkScene("fn-statement")).toBe(false);
    expect(stageFit({ width: 1080, height: 1920 })).toMatchObject({ k: 0.5625, x: 0 });
    expect(mergeStyles('<i style="a:1" style="b:2">')).toBe('<i style="a:1;b:2">');
  });
});

describe("现场手记 storyboard", () => {
  it("times shots like build-data.mjs: from the sentence start minus the lead to the next shot", () => {
    const beats: EngineBeat[] = [
      { id: "a", text: "一", v: SAMPLES.opener! },
      { id: "b", text: "二", v: SAMPLES.toc! },
      { id: "c", text: "三", v: SAMPLES.toc!, hold: false },
      { id: "x", text: "没有旁白", v: SAMPLES.quote! },
    ];
    const plan = planStoryboard({
      name: "t", header: "林夏 · 小店手记", beats, chapters: [{ no: "01", title: "开始", sub: "副", from: "b" }], total: 20,
      captions: [{ start: 2.5, end: 2.6, text: "两句" }, { start: 1, end: 2, text: "一句" }, { start: 2.6, end: 3, text: "三句" }],
      segments: [{ id: "a", file: "/a.wav", start: 0.5, duration: 4 }, { id: "b", file: "/b.wav", start: 5, duration: 3 }, { id: "c", file: "/c.wav", start: 9, duration: 5 }],
    });
    expect(plan.scenes.map((s) => [s.start, s.duration])).toEqual([[0, 4.75 * US], [4.75 * US, 4 * US], [8.75 * US, 11.25 * US]]);
    // a table of contents that follows another one continues it
    expect(plan.scenes.map((s) => s.params.hold)).toEqual([false, false, true]);
    expect(plan.chapters).toEqual([{ start: 4.75 * US, duration: 3 * US, text: "01｜开始｜副" }]);
    expect(plan.voice.map((v) => v.start)).toEqual([0.5 * US, 5 * US, 9 * US]);
    expect(plan.skipped).toHaveLength(1);
    // captions as engine.js showed them: 0.05 s early, 0.3 s past their end unless the next line comes first
    expect(plan.captions.map((c) => [c.text, c.start, c.start + c.duration])).toEqual([["一句", 950_000, 2_300_000], ["两句", 2_450_000, 2_550_000], ["三句", 2_550_000, 3_300_000]]);
  });

  it("parses chapter text in both forms", () => {
    expect(parseChapterText("04｜定价五步｜成本 · 毛利", 0)).toEqual({ no: "04", title: "定价五步", sub: "成本 · 毛利" });
    expect(parseChapterText("7 想开店的人 / 从哪里开始", 0)).toEqual({ no: "07", title: "想开店的人", sub: "从哪里开始" });
    expect(parseChapterText("最后", 7)).toEqual({ no: "08", title: "最后", sub: "" });
  });
});

describe("现场手记 sync", () => {
  const base = () => project(
    [{ type: "opener", seconds: 6 }, { type: "toc", seconds: 4 }, { type: "toc", seconds: 5, hold: true }, { type: "chapter", seconds: 3 }, { type: "statement", seconds: 5 }, { type: "bullets", seconds: 7 }, { type: "quote", seconds: 4 }],
    [{ at: 15, text: "01｜开店第一年｜和想的有什么不一样" }],
  );

  it("generates the background and progress bar covering the whole timeline, and is idempotent", () => {
    const p = sync(base());
    const bg = clipsOf(p, TRACKS.bg);
    const hud = clipsOf(p, TRACKS.hud);
    const end = clipEnd(clipsOf(p, TRACKS.scenes).at(-1)!);
    for (const track of [bg, hud]) {
      expect(track[0]!.start).toBe(0);
      expect(clipEnd(track.at(-1)!)).toBe(end);
      track.forEach((c, i) => i && expect(c.start).toBe(clipEnd(track[i - 1]!)));
    }
    expect(bg.every((c) => c.duration <= MAX_GRAPHIC_SECONDS * US)).toBe(true);
    expect(syncOps(p, ctx())).toEqual([]);
  });

  it("starts background pieces where paper and night change, easing from the previous darkness", () => {
    const p = sync(base());
    const flips = [18 * US, 30 * US]; // statement (paper) after the chapter card, quote (night) after the bullets
    for (const at of flips) expect(clipsOf(p, TRACKS.bg).some((c) => c.start === at)).toBe(true);
    const atStatement = clipsOf(p, TRACKS.bg).find((c) => c.start === 18 * US)!;
    expect(p.assets.find((a) => a.id === atStatement.assetId)!.visual!.params).toMatchObject({ from: 1, to: 0 });
    // the progress bar switches colour a moment later, when the background is half way
    expect(clipsOf(p, TRACKS.hud).some((c) => c.start === 18 * US + Math.round(DARK_SWITCH * US))).toBe(true);
  });

  it("fills in chapters, length and camera sequences from the timeline", () => {
    const p = sync(base());
    expect(chaptersOf(p)).toEqual([{ no: "01", title: "开店第一年", sub: "和想的有什么不一样", start: 15, end: 34 }]);
    expect(paramsOf(p, "s1")).toMatchObject({ chapters: [{ no: "01", start: 15 }], total: 34, cam: { at: 0, of: 9 } });
    expect(paramsOf(p, "s2")).toMatchObject({ hold: true, cam: { at: 4, of: 9 } });
    expect(paramsOf(p, "s3")).toMatchObject({ parts: ["01"] });
    const hud = p.assets.find((a) => a.id === clipsOf(p, TRACKS.hud).at(-1)!.assetId)!.visual!.params;
    expect(hud).toMatchObject({ label: "01 · 开店第一年", segs: [{ no: "00", start: 0, end: 15 }, { no: "01", start: 15, end: 34 }], brand: "林夏 · 小店手记" });
  });

  it("renaming or moving a chapter updates the table of contents and the progress bar", () => {
    const p = sync(base());
    const moved = applyOps(p, [{ type: "updateClip", clipId: "c0", patch: { text: "01｜新的名字", start: 20 * US } }]);
    const q = sync(moved);
    expect(paramsOf(q, "s1").chapters).toEqual([{ no: "01", title: "新的名字", sub: "", start: 20 }]);
    const labels = clipsOf(q, TRACKS.hud).map((c) => q.assets.find((a) => a.id === c.assetId)!.visual!.params.label);
    expect(labels).toContain("01 · 新的名字");
  });

  it("cutting a sentence only re-renders the background piece at the cut; the others move with the content", () => {
    const p = sync(base());
    const before = new Map(clipsOf(p, TRACKS.bg).map((c) => [c.assetId, c]));
    // cut 1 s out of the bullets (paper run 18–30 s): later pieces shift left, unchanged
    const cut = applyOps(p, [{ type: "rippleDelete", range: { start: 26 * US, end: 27 * US } }]);
    const q = sync(cut);
    const after = clipsOf(q, TRACKS.bg);
    const kept = after.filter((c) => before.has(c.assetId!));
    // one piece per shot: only the bullets' piece is new
    expect(after.length - kept.length).toBe(1);
    // the quote's piece moved with the content (same asset, 1 s earlier)
    const quote = after.find((c) => c.start === 29 * US)!;
    expect(before.get(quote.assetId!)!.start).toBe(30 * US);
    // inside a paper / night run the clock stays continuous like the engine's global clock; the piece after the
    // cut keeps its own clock, so a jump can only happen where paper and night switch
    const clockAt = (proj: Project, us: number) => {
      const c = clipsOf(proj, TRACKS.bg).find((x) => us >= x.start && us < clipEnd(x))!;
      return Number(proj.assets.find((a) => a.id === c.assetId)!.visual!.params.clock) + (c.in + us - c.start) / US;
    };
    expect(clockAt(q, 28 * US)).toBeCloseTo(clockAt(q, 18 * US) + 10, 3);
    expect(clockAt(q, 25 * US)).toBeCloseTo(clockAt(p, 25 * US), 3);
    expect(clockAt(q, 29 * US)).toBeCloseTo(clockAt(p, 30 * US), 3);
    expect(syncOps(q, ctx())).toEqual([]);
  });

  it("a cut that is not a whole number of frames still touches only the piece at the cut", () => {
    // the voice level follows the content: read through the voice clips (each shot has its own stretch of voice)
    const voiceLevel = (proj: Project): SyncContext["level"] => (from, n) => Array.from({ length: n }, (_, k) => {
      const t = (from + k / 30) * US;
      const c = proj.tracks.find((x) => x.kind === "voice")!.clips.find((v) => t >= v.start && t < clipEnd(v));
      return c ? Math.round(((c.in + t - c.start) / US) * 30 + 1e-6) % 100 : 0;
    });
    const p = sync(base(), ctx(voiceLevel(base())));
    const before = new Set(clipsOf(p, TRACKS.bg).map((c) => c.assetId));
    const cut = applyOps(p, [{ type: "rippleDelete", range: { start: 24_000_000, end: 25_234_000 } }]);
    const q = sync(cut, ctx(voiceLevel(cut)));
    expect(clipsOf(q, TRACKS.bg).filter((c) => !before.has(c.assetId)).map((c) => c.start)).toEqual([23 * US]);
  });

  it("a trimmed shot is rebuilt to fit its clip and enters again", () => {
    const p = sync(base());
    const trimmed = applyOps(p, [{ type: "trimClip", clipId: "s5", side: "start", to: 25 * US }]);
    const q = sync(trimmed);
    const c = clipsOf(q, TRACKS.scenes).find((x) => x.id === "s5")!;
    expect(c.in).toBe(0);
    expect(q.assets.find((a) => a.id === c.assetId)!.duration).toBe(c.duration);
  });

  it("splits shots longer than the graphic limit into continuing pieces", () => {
    const p = sync(project([{ type: "loop", seconds: 32 }, { type: "quote", seconds: 4 }]));
    const pieces = clipsOf(p, TRACKS.scenes).filter((c) => c.start < 32 * US);
    expect(pieces).toHaveLength(3);
    expect(pieces.every((c) => c.duration <= MAX_GRAPHIC_SECONDS * US)).toBe(true);
    const params = pieces.map((c) => p.assets.find((a) => a.id === c.assetId)!.visual!.params as { hold: boolean; phase: number; cam: { at: number; of: number } });
    expect(params.map((x) => x.hold)).toEqual([false, true, true]);
    expect(params[1]!.phase).toBeCloseTo(32 / 3, 2);
    expect(params.map((x) => x.cam.of)).toEqual([32, 32, 32]);
    expect(params[2]!.cam.at).toBeCloseTo((32 * 2) / 3, 2);
    expect(syncOps(p, ctx())).toEqual([]);
  });

  it("feeds the voice level around each background piece to its voiceprint", () => {
    // a level that tells which moment it was read at (frame number mod 100)
    const level: SyncContext["level"] = (from, n) => Array.from({ length: n }, (_, k) => ((Math.round((from + k / 30) * 30) % 100) + 100) % 100);
    const p = sync(base(), ctx(level));
    const first = clipsOf(p, TRACKS.bg)[1]!;
    const lv = p.assets.find((a) => a.id === first.assetId)!.visual!.params.level as number[];
    expect(lv[LEVEL_HISTORY]).toBe(Math.round((first.start / US) * 30) % 100);
    expect(lv.length).toBe(LEVEL_HISTORY + Math.ceil((first.duration / US) * 30) + 3);
  });

  it("turns an ordinary project into a 现场手记 one: tracks in stacking order, then layers from its first shot", () => {
    const p0 = createProject("plain", { width: 1920, height: 1080 });
    const p = applyOps(p0, fieldnotesTrackOps(p0));
    const order = p.tracks.map((t) => t.id);
    expect(order.indexOf(TRACKS.hud)).toBeLessThan(order.indexOf(TRACKS.scenes));
    expect(order.indexOf(TRACKS.scenes)).toBeLessThan(order.indexOf(TRACKS.grain));
    expect(order.indexOf(TRACKS.grain)).toBeLessThan(order.indexOf(TRACKS.bg));
    expect(order.indexOf(TRACKS.bg)).toBeGreaterThan(order.findIndex((t) => p.tracks.find((x) => x.id === t)!.kind === "video" && t !== TRACKS.bg));
    expect(p.tracks.find((t) => t.id === TRACKS.chapters)!.hidden).toBe(true);
    expect(fieldnotesTrackOps(p)).toEqual([]);
    const { template, params } = beatParams(SAMPLES.stamp!, 0, false);
    const a = fakeAssetFor({ template, params, seconds: 4, fps: 30, label: "stamp" });
    const q = sync(applyOps(p, [{ type: "addAssets", assets: [a] }, { type: "addClip", trackId: TRACKS.scenes, clip: { id: "n1", assetId: a.id, start: 2 * US, duration: 4 * US } }]));
    expect(clipsOf(q, TRACKS.bg).map((c) => [c.start, clipEnd(c)])).toEqual([[0, 2 * US], [2 * US, 6 * US]]);
    expect(clipsOf(q, TRACKS.hud)).toHaveLength(1);
  });

  it("keeps one still grain image over the whole video, between the background and the scenes", () => {
    const grain: Asset = { id: "ast_fn_grain_t", kind: "image", name: "颗粒（自动）.png", path: "/tmp/grain.png", duration: US, width: 1920, height: 1080, hasAudio: false, role: "image", tags: ["现场手记"] };
    const withGrain = (p0: Project) => applyOps(p0, [{ type: "addTrack", kind: "overlay", id: TRACKS.grain, index: p0.tracks.findIndex((t) => t.id === TRACKS.bg) }]);
    const c = { ...ctx(), grain: () => grain };
    const p = sync(withGrain(base()), c);
    expect(clipsOf(p, TRACKS.grain).map((x) => [x.assetId, x.start, x.duration])).toEqual([["ast_fn_grain_t", 0, 34 * US]]);
    expect(syncOps(p, c)).toEqual([]);
    const shorter = sync(applyOps(p, [{ type: "rippleDelete", range: { start: 26 * US, end: 27 * US } }]), c);
    expect(clipsOf(shorter, TRACKS.grain).map((x) => [x.start, x.duration])).toEqual([[0, 33 * US]]);
    expect(syncOps(shorter, c)).toEqual([]);
  });

  it("drops generated assets nothing uses after an edit", () => {
    const p = sync(base());
    const cut = sync(applyOps(p, [{ type: "rippleDelete", range: { start: 26 * US, end: 27 * US } }]));
    expect(unusedGenerated(cut).length).toBeGreaterThan(0);
    expect(scenesOf(cut)).toHaveLength(7);
  });
});

describe("现场手记 export merge", () => {
  it("lists clips back to back with exact cut points, filling gaps with blank seconds", () => {
    const { list, end } = concatList([
      { start: 0, duration: 1_500_000, path: "/g/a.webm" },
      { start: 3_700_000, duration: 2_000_000, path: "/g/it's.webm" },
    ], "/g/blank.webm");
    expect(end).toBe(5_700_000);
    expect(list.split("\n").filter((l) => l.startsWith("file"))).toEqual(["file '/g/a.webm'", "file '/g/blank.webm'", "file '/g/blank.webm'", "file '/g/blank.webm'", "file '/g/it'\\''s.webm'"]);
    // durations add up to the timeline: 1.5 + (1 + 1 + 0.2) + 2
    const sum = list.split("\n").filter((l) => l.startsWith("duration")).reduce((n, l) => n + Number(l.split(" ")[1]), 0);
    expect(sum).toBeCloseTo(5.7, 6);
    expect(list).toContain("duration 0.200000\noutpoint 0.200000");
  });
});

describe("parity: captions against the script", () => {
  it("ignores punctuation, spaces and width, and lists real differences with context", async () => {
    const { diffText, normalizeText } = await import("../src/core/parity/text.ts");
    expect(normalizeText("Ｃ O G S，就是 [[成本]]！")).toBe("cogs就是成本");
    const same = diffText("很多人说，COGS 就是进货的钱。", "很多人说COGS就是进货 的钱");
    expect(same.equal).toBe(true);
    const d = diffText("那菜单上写得再好听，本质也还是一杯更贵的拿铁。我以前也这么想过。", "那菜单上写的再好听本质也还是一杯拿铁。我以前也这么想过");
    expect(d.edits.map((e) => [e.expected, e.got])).toEqual([["得", "的"], ["更贵的", ""]]);
    expect(d.distance).toBe(4);
    expect(diffText("一二三四五六七八九十", "一二三四五六七八九十甲乙").edits.map((e) => [e.expected, e.got])).toEqual([["", "甲乙"]]);
  });

  it("finds the script in recognised background sound, not unrelated words", async () => {
    const { scriptRunsIn } = await import("../src/server/parity/leak.ts");
    const script = "我判断一家店能不能开下去，会先问三个问题。";
    expect(scriptRunsIn("字幕由社区提供谢谢观看", script)).toEqual([]);
    expect(scriptRunsIn("嗯我判断一家店能不能开啊", script)).toEqual(["我判断一家店能不能开"]);
  });
});

describe("code composition", () => {
  it("bundles code and data into one page that keeps the editor's time contract", async () => {
    const { bundleComposition, CompositionSource } = await import("../src/core/composition/bundle.ts");
    const src = CompositionSource.parse({ design: { width: 1920, height: 1080 }, css: "#x{color:red}", body: '<div id="x"></div>', scripts: [{ name: "main.js", code: "window.render = (t) => { document.getElementById('x').textContent = String(t) } // </script> stays inside" }], data: { a: "</script><b>" }, dataGlobal: "DATA" });
    const html = bundleComposition(src, { width: 1920, height: 1080 }, 30, { offset: 12 });
    expect(html.match(/<\/script>/g)).toHaveLength(3);
    expect(html).toContain('"offset":12');
    expect(html).toContain("window.render=function(t){A.now=t;return inner(t+A.offset);}");
    expect(html).toContain('window["DATA"]=A.data');
    expect(html).toContain("body{position:relative}");
    expect(html).not.toContain("transform:translate");
    // a tall canvas gets the 16:9 page scaled to its width
    expect(bundleComposition(src, { width: 1080, height: 1920 }, 30)).toContain("scale(0.562500)");
  });

  it("adapts the 16:9 engine to the time contract and refuses an engine it does not recognise", async () => {
    const { adaptEngine, playerBody } = await import("../src/server/composition/engine16x9.ts");
    const engine = [
      "function mount(i) {",
      "    const anims = el.getAnimations({ subtree: true })",
      "    anims.forEach((a) => a.pause())",
      "}",
      "window.seek = (t) => {",
      "    for (const a of cur.anims) a.currentTime = cur.hold && !LIVE.has(a.animationName) ? 1e7 : Math.max(0, local * 1000)",
      "}",
      "window.ready = document.fonts.ready.then(() => { window.seek(0); return true })",
    ].join("\n");
    const out = adaptEngine(engine);
    expect(out).toContain("window.AICUT.place(anims, b.start, (a) => cont[i] && !LIVE.has(a.animationName))");
    expect(out).not.toContain("a.currentTime =");
    expect(out).toContain("window.render(window.AICUT.now)");
    expect(out.trim().endsWith("window.render = (t) => { window.seek(t) }")).toBe(true);
    expect(() => adaptEngine("window.seek = () => {}")).toThrow(/横版引擎/);
    expect(playerBody('<html><body><div id="stage"></div><script src="x.js"></script></body></html>')).toBe('<div id="stage"></div>');
  });
});
