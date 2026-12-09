import { vi } from "vitest";
// app data in a temp dir (set before any module reads it)
const temp = vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-brand-test-${process.pid}`;
  process.env.AICUT_HOME = `${root}/data`;
  return { root };
});
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { deltaE, hexDelta, hexToRgb, nearestSwatch, normalizeHex, paletteOf, rgbToHex, rgbToLab } from "../src/core/brand/color.ts";
import { anchorsFromFacts, brandAnchorId, factIdOf } from "../src/core/brand/anchors.ts";
import { BrandFacts, factsText, factsWords, mergeFacts, missingFacts, misspellings, ProjectFacts, type FactName } from "../src/core/brand/facts.ts";
import { effectiveFacts, isFactFile, keepFactFile, factFilesDir, readGlobalFacts, readProjectFacts, writeGlobalFacts, writeProjectFacts } from "../src/server/brand/store.ts";

afterAll(async () => rm(temp.root, { recursive: true, force: true }));

describe("颜色计算", () => {
  it("CIEDE2000 matches the published test pairs (Sharma, Wu, Dalal 2005)", () => {
    expect(deltaE([50, 2.6772, -79.7751], [50, 0, -82.7485])).toBeCloseTo(2.0425, 3);
    expect(deltaE([50, 2.5, 0], [56, -27, -3])).toBeCloseTo(31.903, 2);
    expect(deltaE([60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387])).toBeCloseTo(1.2644, 3);
  });

  it("reads and writes hex the same way", () => {
    expect(normalizeHex("f08a3c")).toBe("#F08A3C");
    expect(normalizeHex("#12345")).toBeNull();
    expect(rgbToHex(hexToRgb("#F08A3C"))).toBe("#F08A3C");
    expect(hexDelta("#FFFFFF", "#FFFFFF")).toBe(0);
    expect(rgbToLab([255, 255, 255])[0]).toBeCloseTo(100, 1);
  });

  it("finds the main colours with their share, the same every time", () => {
    const px = new Uint8Array(100 * 3);
    for (let i = 0; i < 100; i++) px.set(i < 70 ? [240, 138, 60] : [20, 20, 20], i * 3);
    const a = paletteOf(px);
    expect(a).toEqual(paletteOf(px));
    expect(a[0]).toMatchObject({ share: 0.7 });
    expect(hexDelta(a[0]!.hex, "#F08A3C")).toBeLessThan(1);
    expect(nearestSwatch("#141414", a)?.swatch.share).toBe(0.3);
  });
});

const name = (o: Partial<FactName> & { text: string }): FactName => ({ id: o.text, kind: "product", wrong: [], ...o });

describe("品牌事实", () => {
  const global = BrandFacts.parse({
    brand: "示例品牌",
    colors: [{ id: "c1", name: "主色", hex: "#f08a3c", role: "main" }, { id: "c2", name: "底色", hex: "#1C1A17", role: "background" }],
    names: [name({ text: "AI画板", wrong: ["AI 画板"] })],
  });

  it("a project replaces items by id, hides some, adds its own, and says where each comes from", () => {
    const own = ProjectFacts.parse({ colors: [{ id: "c1", name: "主色", hex: "#2F6BFF", role: "main" }], off: ["c2"], names: [name({ id: "n2", text: "张一鸣", kind: "person", title: "产品负责人" })] });
    const f = mergeFacts(global, own);
    expect(f.colors).toEqual([expect.objectContaining({ id: "c1", hex: "#2F6BFF", from: "project" })]);
    expect(f.names.map((n) => [n.text, n.from])).toEqual([["AI画板", "global"], ["张一鸣", "project"]]);
    expect(mergeFacts(global).colors[0]).toMatchObject({ hex: "#F08A3C", from: "global" });
  });

  it("colours must be colour values", () => {
    expect(() => BrandFacts.parse({ colors: [{ id: "x", name: "主色", hex: "橙色" }] })).toThrow();
  });

  it("lists what the video needs and is not there, without guessing", () => {
    const f = mergeFacts(global, ProjectFacts.parse({ names: [name({ id: "p", text: "张一鸣", kind: "person", title: "产品负责人" })] }));
    expect(missingFacts(f).map((m) => m.kind)).toEqual(["logo", "font"]);
    const m = missingFacts(f, { logo: "light", people: ["产品负责人", "嘉宾李老师"], products: ["AI画板", "剪映"], screenshots: ["剪辑台主界面"] });
    expect(m.map((x) => x.what)).toEqual(["浅色底用的 logo", "「嘉宾李老师」的名字和职位怎么写", "「剪映」的准确写法", "「剪辑台主界面」的截图"]);
  });

  it("a logo made for any background fits a light one", () => {
    const f = mergeFacts(BrandFacts.parse({ logos: [{ id: "l", file: "/x/logo.svg", on: "any" }] }));
    expect(missingFacts(f, { logo: "light" })).toEqual([]);
  });

  it("gives storyboard shots the colours (main first) and exact words", () => {
    const f = mergeFacts(global, ProjectFacts.parse({ names: [name({ id: "p", text: "张一鸣", kind: "person", title: "产品负责人" })] }));
    expect(factsWords(f)).toEqual({ colors: ["#F08A3C", "#1C1A17"], words: ["示例品牌", "AI画板", "张一鸣（产品负责人）"] });
    expect(factsText(f)).toContain("不能写成 AI 画板");
    expect(factsText(mergeFacts(BrandFacts.parse({})))).toContain("logo：未提供");
  });
});

describe("品牌事实当锚点", () => {
  const f = mergeFacts(BrandFacts.parse({
    brand: "示例品牌",
    logos: [{ id: "l1", file: "/x/logo.svg", on: "dark" }],
    screenshots: [{ id: "s1", file: "/x/home.png", what: "剪辑台主界面" }, { id: "s2", file: "/x/export.png", what: "导出窗口" }],
    colors: [{ id: "c1", name: "主色", hex: "#F08A3C", role: "main", use: "标题" }],
    fonts: [{ id: "f1", role: "title", family: "思源黑体", weight: 900 }],
  }));

  it("logos and screens carry their real picture and say they are used as they are; colours and fonts are one anchor each", () => {
    const a = anchorsFromFacts(f, new Map([["l1", "ast_logo"], ["s1", "ast_home"]]));
    expect(a.map((x) => [x.id, x.kind, x.name, x.refAssetIds])).toEqual([
      ["brand:l1", "logo", "示例品牌 logo（深色底）", ["ast_logo"]],
      ["brand:s1", "产品界面", "剪辑台主界面", ["ast_home"]],
      ["brand:colors", "配色", "示例品牌 品牌色", []],
      ["brand:fonts", "字体", "示例品牌 品牌字体", []],
    ]);
    expect(a[0]!.look).toContain("不重画、不改色");
    expect(a[2]!.look).toBe("主色 #F08A3C（标题）");
    expect(a[3]!.look).toBe("标题 思源黑体 900");
  });

  it("a screen not in the project yet gets no anchor (no stand-in); only the asked ones are made", () => {
    expect(anchorsFromFacts(f, new Map([["s1", "ast_home"]]), ["s1", "s2", "colors"]).map((x) => x.id)).toEqual(["brand:s1", "brand:colors"]);
    expect(factIdOf(brandAnchorId("s2"))).toBe("s2");
    expect(factIdOf("cast-1")).toBeNull();
  });
});

describe("名字写错", () => {
  const names = [name({ text: "AI画板", wrong: ["Ai画板"] }), name({ text: "iPhone" }), name({ text: "张一鸣", kind: "person", wrong: ["张一明"] }), name({ text: "AI" })];

  it("finds listed wrong spellings and the right name with other spacing or letter case", () => {
    expect(misspellings("用 Ai画板 和 AI 画板剪 IPHONE 视频，张一明说", names).map((m) => [m.found, m.right])).toEqual([
      ["Ai画板", "AI画板"], ["AI 画板", "AI画板"], ["IPHONE", "iPhone"], ["张一明", "张一鸣"],
    ]);
  });

  it("leaves the right spelling, and short names that would match inside other words, alone", () => {
    expect(misspellings("AI画板和 iPhone，张一鸣；ai 很强", names)).toEqual([]);
  });
});

describe("品牌事实的存放", () => {
  const store = { projectDir: (id: string) => join(temp.root, "projects", id) };

  it("keeps the global facts and a project's own, and merges them", async () => {
    await mkdir(store.projectDir("prj_a"), { recursive: true });
    expect(await readGlobalFacts()).toMatchObject({ colors: [], names: [] });
    await writeGlobalFacts({ colors: [{ id: "c1", name: "主色", hex: "#F08A3C", role: "main" }] });
    await writeProjectFacts(store, "prj_a", { off: ["c1"], colors: [{ id: "c9", name: "客户蓝", hex: "#2F6BFF", role: "main" }] });
    expect((await readProjectFacts(store, "prj_a")).off).toEqual(["c1"]);
    expect((await effectiveFacts(store, "prj_a")).colors.map((c) => c.hex)).toEqual(["#2F6BFF"]);
    expect((await effectiveFacts(store)).colors.map((c) => c.hex)).toEqual(["#F08A3C"]);
    await expect(writeProjectFacts(store, "prj_none", {})).rejects.toThrow("项目不存在");
  });

  it("keeps a copy of a logo once, refuses other files, and serves only its own copies", async () => {
    const src = join(temp.root, "logo.png");
    await writeFile(src, "png");
    const into = factFilesDir(store);
    const a = await keepFactFile(src, into, "image");
    expect(await keepFactFile(src, into, "image")).toBe(a);
    expect(isFactFile(a, store)).toBe(true);
    expect(isFactFile(src, store)).toBe(false);
    await expect(keepFactFile(join(temp.root, "x.exe"), into, "image")).rejects.toThrow("图片只收");
  });
});
