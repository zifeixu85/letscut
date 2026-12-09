import { describe, expect, it } from "vitest";
import { autoAfterEdit } from "../src/core/canvas/auto-hook.ts";
import { AUTO_DEFAULTS, autoCardId, COL_HEAD, planAuto, type AutoOptions } from "../src/core/canvas/auto.ts";
import { autoView } from "../src/core/canvas/regions.ts";
import { applyCanvasEdit, readCanvas, type CanvasEdit, type CanvasItem } from "../src/core/canvas/model.ts";
import type { Asset, Project } from "../src/core/model.ts";
import { applyOps, type OpInput } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";

/** 项目里做出来的东西自动上画布（canvas.md 第七节）：规矩、区域、连线、撤销钩子 */

const AT = "2026-11-12T00:00:00.000Z";
const US = 1_000_000;
const img = (id: string, name: string, tags: string[] = [], extra: Partial<Asset> = {}): Asset =>
  ({ id, kind: "image", name, path: `/p/${id}.png`, duration: 5 * US, hasAudio: false, role: "image", tags, width: 1920, height: 1080, ...extra }) as Asset;
const vid = (id: string, name: string, tags: string[] = [], extra: Partial<Asset> = {}): Asset =>
  ({ id, kind: "video", name, path: `/p/${id}.mp4`, duration: 6 * US, hasAudio: false, role: "footage", tags, width: 1920, height: 1080, ...extra }) as Asset;
const snd = (id: string, role: Asset["role"]): Asset => ({ id, kind: "audio", name: `${id}.m4a`, path: `/p/${id}.m4a`, duration: 8 * US, hasAudio: true, role, tags: [] }) as Asset;

/**
 * 照一个实际项目的样子：12 镜，每镜一张现在用的示意图；另外 13 张示意图的镜头已经不在分镜里了（重写分镜前那一版）。
 * 再加上：第 1、2 镜做好了动画，第 3 镜换过一次图（旧的还在），三个方向的示意图（选了第 2 个）、换三个以前那一批的一张，
 * 导入的视频和图片、配乐、AI 生成的一张图，以及不该上的：包装、降噪副本、样片、品牌、资产图。
 */
function bigProject(): Project {
  const shots = Array.from({ length: 12 }, (_, k) => ({ id: `s${k + 1}`, frame: { status: "ok", assetId: `f${k + 1}` }, clip: k < 2 ? { status: "ok", assetId: `c${k + 1}` } : { status: "none" } }));
  const assets: Asset[] = [
    ...Array.from({ length: 13 }, (_, k) => img(`old${k + 1}`, `第${k + 1}镜·示意图.png`, ["代码动画", "示意图", `shot:sb_x/gone${k + 1}`])),
    ...Array.from({ length: 12 }, (_, k) => img(`f${k + 1}`, `第${k + 1}镜·示意图.png`, ["代码动画", "示意图", `shot:sb_x/s${k + 1}`])),
    vid("c1", "第1镜.mp4", ["代码动画", "讲解片", "shot:sb_x/s1"]),
    vid("c2", "第2镜.mp4", ["代码动画", "讲解片", "shot:sb_x/s2"]),
    img("f3old", "第3镜·示意图.png", ["代码动画", "示意图", "shot:sb_x/s3"]),
    img("d0", "方向1.png", ["示意图"]), img("d1", "方向2.png", ["示意图"]), img("d2", "方向3.png", ["示意图"]),
    img("e0", "旧方向.png", ["示意图"]),
    vid("talk", "采访.mp4"), img("photo", "飞机.jpg"),
    snd("bgm", "music"), snd("hit", "sfx"),
    img("gen1", "弹孔.png", ["ai-generated"]),
    vid("title", "标题.webm", [], { role: "graphic", altPath: "/p/title.mov" }),
    vid("talk_clean", "采访（降噪）.mp4", ["enhanced"]),
    vid("sample", "样片.mp4", ["样片"]),
    img("logo", "logo.png", ["brand"]),
    img("anchor", "小林.png", ["资产"]),
  ];
  const storyboard = {
    id: "sb_x", shots,
    directions: [{ name: "飞回来的飞机" }, { name: "老歌" }, { name: "连赢七把" }], chosen: 1,
    samples: { 0: { assetId: "d0", seconds: 4 }, 1: { assetId: "d1", seconds: 4 }, 2: { assetId: "d2", seconds: 4 } },
    earlier: [{ at: AT, directions: [], scripts: {}, samples: { 0: { assetId: "e0", seconds: 4 } } }],
  };
  return { ...createProject("幸存者偏差"), assets, storyboard } as Project;
}

const withEdit = (p: Project, edit: CanvasEdit | null): Project => (edit ? { ...p, canvas: applyCanvasEdit(readCanvas(p.canvas), edit) } : p);
const cards = (p: Project) => Object.values(readCanvas(p.canvas).items);
const byAsset = (p: Project) => new Map(cards(p).filter((c) => c.media).map((c) => [c.media!, c]));
const regionOf = (p: Project, region: string) => cards(p).filter((c) => c.auto?.region === region);

describe("哪些上画布、去哪一区", () => {
  const p = withEdit(bigProject(), planAuto(bigProject(), AT));

  it("一个实际项目的样子：12 张现在的示意图进分镜，13 张重写前的进「之前的分镜」，一张不漏", () => {
    const board = regionOf(p, "storyboard").filter((c) => !c.stack && c.kind === "image");
    expect(board.map((c) => c.media)).toEqual(expect.arrayContaining(Array.from({ length: 12 }, (_, k) => `f${k + 1}`)));
    expect(board).toHaveLength(12);
    // left to right in shot order
    const xs = Array.from({ length: 12 }, (_, k) => byAsset(p).get(`f${k + 1}`)!.x);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
    const prev = regionOf(p, "previous").map((c) => c.media);
    expect(prev).toEqual(expect.arrayContaining([...Array.from({ length: 13 }, (_, k) => `old${k + 1}`), "e0"]));
    expect(prev).toHaveLength(14);
  });

  it("一镜一列：动画在示意图下面，连着示意图；第 1 镜连着选中的方向", () => {
    const m = byAsset(p);
    expect(m.get("c1")).toMatchObject({ x: m.get("f1")!.x, from: [autoCardId("f1")], by: "ai" });
    expect(m.get("c1")!.y).toBeGreaterThan(m.get("f1")!.y + m.get("f1")!.h);
    expect(m.get("f1")!.from).toEqual([autoCardId("d1")]);
    expect(m.get("f2")!.from).toEqual([]);
  });

  it("同一镜换掉的旧图收在那一镜下面一叠（旧版）", () => {
    expect(byAsset(p).get("f3old")).toMatchObject({ auto: { region: "storyboard" }, stack: "old:s3", x: byAsset(p).get("f3")!.x });
  });

  it("方向：当前这批三个，选中的写明；换三个以前那批的进「之前的」", () => {
    expect(regionOf(p, "directions").map((c) => [c.media, c.text])).toEqual([["d0", "飞回来的飞机"], ["d1", "老歌（用的是这个）"], ["d2", "连赢七把"]]);
    expect(byAsset(p).get("e0")?.auto?.region).toBe("previous");
  });

  it("素材、生成、声音各归各的；包装、降噪副本、样片、品牌、资产图不上", () => {
    expect(regionOf(p, "material").map((c) => c.media)).toEqual(["talk", "photo"]);
    expect(regionOf(p, "generated").map((c) => c.media)).toEqual(["gen1"]);
    expect(regionOf(p, "sound").map((c) => c.media)).toEqual(["bgm", "hit"]);
    for (const id of ["title", "talk_clean", "sample", "logo", "anchor"]) expect(byAsset(p).has(id)).toBe(false);
  });

  it("区域上下排：方向在分镜左边，之前的在分镜下面，素材一排在最下面；区域之间不重叠（「之前的」展开时）", () => {
    const shown = { ...bigProject(), canvas: { items: {}, groups: {}, regions: { previous: { closed: false } } } } as Project;
    const q = withEdit(shown, planAuto(shown, AT));
    const box = (r: string) => {
      const list = regionOf(q, r);
      return { x1: Math.min(...list.map((c) => c.x)), y1: Math.min(...list.map((c) => c.y)), x2: Math.max(...list.map((c) => c.x + c.w)), y2: Math.max(...list.map((c) => c.y + c.h)) };
    };
    expect(box("directions").x2).toBeLessThan(box("storyboard").x1);
    expect(box("previous").y1).toBeGreaterThan(box("storyboard").y2);
    expect(box("material").y1).toBeGreaterThan(box("previous").y2);
    expect(box("generated").x1).toBeGreaterThan(box("material").x2);
  });

  it("摆过一次再算：没有要改的", () => {
    expect(planAuto(p, AT)).toBeNull();
  });
});

describe("之前的分镜：按分镜的版本记录（storyboard.versions，新的在前）", () => {
  it("一版一行，按镜头顺序、示意图在动画前；记下属于哪一版；认不出版本的旧图排在各版后面", () => {
    const base = bigProject();
    const sb = base.storyboard as Record<string, unknown>;
    const versions = [
      { id: "ver_new", at: AT, why: "大改", shots: [{ id: "x1", frame: { assetId: "old1" }, clip: { assetId: "vclip" } }, { id: "x2", frame: { assetId: "old2" } }] },
      { id: "ver_old", at: AT, why: "换方向", shots: [{ id: "y1", frame: { assetId: "old3" } }] },
    ];
    const p0 = { ...base, assets: [...base.assets, vid("vclip", "旧动画.mp4", ["代码动画"])], storyboard: { ...sb, versions } } as Project;
    const p = withEdit(p0, planAuto(p0, AT));
    const m = byAsset(p);
    expect(["old1", "vclip", "old2"].map((id) => m.get(id)!.auto)).toEqual(["old1", "vclip", "old2"].map((id) => ({ region: "previous", key: `a:${id}`, group: "ver_new" })));
    // the newer version is a row of its own, above the older one; inside it, shot order with the picture before the animation
    expect(m.get("old1")!.y).toBe(m.get("old2")!.y);
    expect(m.get("old1")!.x).toBeLessThan(m.get("vclip")!.x);
    expect(m.get("vclip")!.x).toBeLessThan(m.get("old2")!.x);
    expect(m.get("old3")).toMatchObject({ auto: { group: "ver_old" } });
    expect(m.get("old3")!.y).toBeGreaterThan(m.get("old1")!.y);
    // sketches no version knows about come after the versions
    expect(m.get("old4")!.auto?.group).toBeUndefined();
    expect(m.get("old4")!.y).toBeGreaterThan(m.get("old3")!.y);
  });
});

describe("声音区", () => {
  it("配乐、配音、音效依次排；同一句配音重做的几版收在最新那版下面一叠", () => {
    const voice = (id: string, name: string) => ({ ...snd(id, "voice"), name });
    const base = { ...createProject("声音"), assets: [snd("hit", "sfx"), voice("v1", "配音：第一句.wav"), voice("v2", "配音：第二句.wav"), voice("v1b", "配音：第一句.wav"), snd("bgm", "music")] } as Project;
    const p = withEdit(base, planAuto(base, AT));
    const m = byAsset(p);
    const open = regionOf(p, "sound").filter((c) => !c.stack).sort((a, b) => a.y - b.y || a.x - b.x).map((c) => c.media);
    expect(open).toEqual(["bgm", "v1b", "v2", "hit"]);
    expect(m.get("v1")).toMatchObject({ stack: "same:voice:配音：第一句.wav", x: m.get("v1b")!.x, y: m.get("v1b")!.y });
  });
});

describe("A–E 是参数，改一处就变", () => {
  const run = (o: Partial<AutoOptions>) => withEdit(bigProject(), planAuto(bigProject(), AT, { ...AUTO_DEFAULTS, ...o }));
  it("A：旧版不上 / 全摊开", () => {
    expect(byAsset(run({ oldVersions: "hide" })).has("f3old")).toBe(false);
    const spread = byAsset(run({ oldVersions: "spread" })).get("f3old")!;
    expect(spread.stack).toBeUndefined();
  });
  it("B：之前的不上", () => {
    expect(regionOf(run({ previous: "hide" }), "previous")).toHaveLength(0);
  });
  it("C：包装进素材区", () => {
    expect(byAsset(run({ packaging: "material" })).get("title")?.auto?.region).toBe("material");
  });
  it("E：左右分栏，各区顶对齐", () => {
    const q = run({ layout: "columns" });
    const top = (r: string) => Math.min(...regionOf(q, r).map((c) => c.y));
    // the storyboard's cards sit under a line of column heads (「第 3 镜」): the regions' tops are level
    expect(top("material")).toBe(top("storyboard") - COL_HEAD);
  });
});

describe("用户的卡和用户的改动", () => {
  it("画布上已经有用户自己的卡：整块摆在它们左边；用户自己放过的素材不再另放一张", () => {
    const base = bigProject();
    const own: CanvasItem = { id: "mine", kind: "video", x: 1000, y: 500, w: 240, h: 135, media: "talk", from: [], by: "user", at: AT };
    const p0 = withEdit(base, { put: [own] });
    const p = withEdit(p0, planAuto(p0, AT));
    expect(cards(p).filter((c) => c.media === "talk").map((c) => c.id)).toEqual(["mine"]);
    expect(Math.max(...cards(p).filter((c) => c.auto).map((c) => c.x + c.w))).toBeLessThan(1000);
  });

  it("新加的内容不压到别的东西上：用户自己的卡挡在素材区要去的地方，素材区和它下面的都往下让", () => {
    const p = withEdit(bigProject(), planAuto(bigProject(), AT));
    const talk = byAsset(p).get("talk")!;
    // the user puts a card of their own where the material region sits, then something new arrives
    const own: CanvasItem = { id: "mine", kind: "text", x: talk.x + 20, y: talk.y + 10, w: 240, h: 88, text: "我的笔记", from: [], by: "user", at: AT };
    const p1 = withEdit(p, { put: [own] });
    const next = { ...p1, assets: [...p1.assets, img("photo2", "又一张.jpg")] };
    const p2 = withEdit(next, planAuto(next, AT));
    const overlaps = (a: CanvasItem, b: CanvasItem) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const autos = cards(p2).filter((c) => c.auto && !c.stack);
    expect(autos.filter((c) => overlaps(c, own))).toEqual([]);
    expect(byAsset(p2).get("talk")!.y).toBeGreaterThan(own.y + own.h);
    // and no two automatic cards sit on each other (stacks share a place on purpose)
    for (const a of autos) for (const b of autos) if (a !== b) expect(overlaps(a, b)).toBe(false);
  });

  it("挪过的卡（held）不再摆回去；删掉的自动卡（gone）不再摆回来", () => {
    const p = withEdit(bigProject(), planAuto(bigProject(), AT));
    const f2 = byAsset(p).get("f2")!;
    const moved = withEdit(p, { change: [{ id: f2.id, x: 5000, y: 5000, held: true }] });
    const gone = withEdit(moved, { remove: [byAsset(p).get("photo")!.id], auto: { ...readCanvas(moved.canvas).auto!, gone: ["photo"] } });
    // something new arrives: the plan does not touch the moved one nor bring the deleted one back
    const next = { ...gone, assets: [...gone.assets, img("gen2", "又一张.png", ["ai-generated"])] };
    const plan = planAuto(next, AT)!;
    expect(plan.put?.map((c) => c.media)).toEqual(["gen2"]);
    expect(plan.change?.some((c) => c.id === f2.id && c.x !== undefined)).toBeFalsy();
    expect(plan.put?.some((c) => c.media === "photo")).toBeFalsy();
  });

  it("素材从项目里删了：卡跟着删（挪过的也删）", () => {
    const p = withEdit(bigProject(), planAuto(bigProject(), AT));
    const talk = byAsset(p).get("talk")!;
    const held = withEdit(p, { change: [{ id: talk.id, held: true }] });
    const plan = planAuto({ ...held, assets: held.assets.filter((a) => a.id !== "talk") }, AT)!;
    expect(plan.remove).toEqual([talk.id]);
  });
});

describe("编辑后补几步（钩子）", () => {
  const settled = (): Project => withEdit(bigProject(), planAuto(bigProject(), AT));
  const run = (p: Project, ops: OpInput[]) => {
    const after = applyOps(p, ops);
    const extra = autoAfterEdit(p, after, ops);
    return { extra, final: extra.length ? applyOps(after, extra) : after };
  };

  it("加了素材：同一笔里补上卡", () => {
    const p = settled();
    const { extra, final } = run(p, [{ type: "addAssets", assets: [img("gen9", "新的.png", ["ai-generated"])] }]);
    expect(extra).toHaveLength(1);
    expect(byAsset(final).get("gen9")?.auto?.region).toBe("generated");
  });

  it("用户删了一张自动卡：记进 gone，后面加素材也不回来", () => {
    const p = settled();
    const id = byAsset(p).get("photo")!.id;
    const { final } = run(p, [{ type: "editCanvas", remove: [id] }]);
    expect(readCanvas(final.canvas).auto?.gone).toContain("photo");
    const { final: later } = run(final, [{ type: "addAssets", assets: [img("gen9", "新的.png", ["ai-generated"])] }]);
    expect(byAsset(later).has("photo")).toBe(false);
  });

  it("用户挪了一张自动卡：记 held，后面改分镜也不挪回去", () => {
    const p = settled();
    const f5 = byAsset(p).get("f5")!;
    const { final } = run(p, [{ type: "editCanvas", change: [{ id: f5.id, x: 9000, y: 9000 }] }]);
    expect(byAsset(final).get("f5")).toMatchObject({ held: true, x: 9000 });
    const { final: later } = run(final, [{ type: "setStoryboard", storyboard: { ...(final.storyboard as Record<string, unknown>) } }]);
    expect(byAsset(later).get("f5")).toMatchObject({ x: 9000, y: 9000 });
  });

  it("和画布无关的编辑：不补", () => {
    const p = settled();
    expect(autoAfterEdit(p, applyOps(p, [{ type: "rename", name: "新名字" }]), [{ type: "rename", name: "新名字" }])).toEqual([]);
  });

  it("换了一镜的图：新图在那一列，旧的收进那一镜的旧版", () => {
    const p = settled();
    const sb = p.storyboard as { shots: Array<{ id: string; frame: { status: string; assetId: string } }> };
    const shots = sb.shots.map((s) => (s.id === "s4" ? { ...s, frame: { status: "ok", assetId: "f4new" } } : s));
    const { final } = run(p, [
      { type: "addAssets", assets: [img("f4new", "第4镜·示意图.png", ["示意图", "shot:sb_x/s4"])] },
      { type: "setStoryboard", storyboard: { ...(p.storyboard as Record<string, unknown>), shots } },
    ]);
    const m = byAsset(final);
    expect(m.get("f4new")!.x).toBe(m.get("f4")!.x);
    expect(m.get("f4new")!.stack).toBeUndefined();
    expect(m.get("f4")).toMatchObject({ stack: "old:s4" });
  });
});

describe("动态图形：整屏的当主画面上画布，包装不上（照 prj_yGJD5NNVhJ 的样子）", () => {
  const gfx = (id: string, name: string, extra: Partial<Asset> = {}): Asset =>
    vid(id, name, ["AI 动态图形"], { role: "graphic", altPath: `/p/${id}.mov`, duration: 14 * US, ...extra });
  const project = (): Project => ({
    ...createProject("五步讲解"),
    assets: [
      gfx("g1", "科幻教学 01 · 序章.webm"),
      gfx("g19", "科幻教学 19 · 今天就能做.webm"),
      gfx("g19b", "科幻教学 19 · 实验卡文字清晰修订.webm"),
      gfx("tall", "试验A：立体模块.webm", { width: 1080, height: 1920, duration: 4 * US }),
      gfx("tpl", "大标题.webm", { tags: ["AI 动态图形", "标题卡"], visual: { template: "title", params: {} } }),
      gfx("small", "角标.webm", { width: 400, height: 400 }),
      gfx("blip", "闪一下.webm", { duration: 1 * US }),
      vid("ring", "说话光圈.webm", ["头像光圈"], { altPath: "/p/ring.mov", width: 480, height: 480 }),
    ],
  }) as Project;

  it("整屏的（横的、竖的）进「生成」；模板做的标题、角标、不到 2 秒的、说话光圈都不上；改过的版本收在原来那段下面", () => {
    const p = withEdit(project(), planAuto(project(), AT));
    const at = byAsset(p);
    expect(["g1", "g19", "g19b", "tall"].map((id) => at.get(id)?.auto?.region)).toEqual(["generated", "generated", "generated", "generated"]);
    expect(["tpl", "small", "blip", "ring"].filter((id) => at.has(id))).toEqual([]);
    // the revision is the newer one: it shows, in the original's place; the original is in the stack under it
    expect(at.get("g19")?.stack).toBe("same:graphic:科幻教学 19");
    expect(at.get("g19b")?.stack).toBeUndefined();
    expect([at.get("g19b")?.x, at.get("g19b")?.y]).toEqual([at.get("g19")?.x, at.get("g19")?.y]);
    expect(at.get("g1")?.stack).toBeUndefined();
  });
});

describe("区域：标题、收起、只露一行、整块挪、放回区域、叠（C 步）", () => {
  const settled = (): Project => withEdit(bigProject(), planAuto(bigProject(), AT));
  const edit = (p: Project, e: CanvasEdit): Project => {
    const ops: OpInput[] = [{ type: "editCanvas", ...e }];
    const after = applyOps(p, ops);
    const extra = autoAfterEdit(p, after, ops);
    return extra.length ? applyOps(after, extra) : after;
  };
  const view = (p: Project, open: string[] = []) => autoView(readCanvas(p.canvas), new Set(open));
  const titleOf = (p: Project, r: string) => view(p).regions.find((x) => x.id === r)!;

  it("每一区一行标题，写有几个；「之前的分镜」默认收起、卡都不画；没有框", () => {
    const p = settled();
    const v = view(p);
    expect(v.regions.map((r) => r.title)).toEqual(expect.arrayContaining(["分镜 · 12 镜", "之前的分镜 · 14 张"]));
    const prev = titleOf(p, "previous");
    expect(prev.closed).toBe(true);
    expect(prev.cards.every((id) => v.hidden.has(id))).toBe(true);
    // the title sits just above its first row; in the storyboard a line of column heads 「第 N 镜」 between them
    const sb = titleOf(p, "storyboard");
    const first = Math.min(...regionOf(p, "storyboard").map((c) => c.y));
    expect(sb.y).toBe(first - 40 - COL_HEAD);
    expect(sb.rows.map((r) => r.label).slice(0, 3)).toEqual(["第 1 镜", "第 2 镜", "第 3 镜"]);
    expect(sb.rows[0]!.y).toBe(first - COL_HEAD);
  });

  it("收起一区：下面的区往上挪；再展开回去", () => {
    const p = settled();
    const below = (q: Project) => Math.min(...regionOf(q, "material").map((c) => c.y));
    // 方向 stands beside 分镜 and is as tall: close both, and 素材 moves up
    const closed = edit(p, { regions: { storyboard: { closed: true }, directions: { closed: true } } });
    expect(below(closed)).toBeLessThan(below(p));
    expect(titleOf(closed, "storyboard").closed).toBe(true);
    expect(below(edit(closed, { regions: { storyboard: { closed: false }, directions: { closed: false } } }))).toBe(below(p));
  });

  it("只露一行：多的不画，写还有几个；点「展开」全画", () => {
    const many = (): Project => ({ ...createProject("多"), assets: Array.from({ length: 9 }, (_, k) => img(`g${k}`, `图${k}.png`, ["ai-generated"])) }) as Project;
    const p = withEdit(many(), planAuto(many(), AT));
    const gen = titleOf(p, "generated");
    expect([gen.peek, gen.more]).toEqual([true, 3]);
    expect(gen.cards.filter((id) => view(p).hidden.has(id))).toHaveLength(3);
    const open = edit(p, { regions: { generated: { open: true } } });
    expect(titleOf(open, "generated")).toMatchObject({ peek: false, more: 0 });
    expect(view(open).hidden.size).toBe(0);
  });

  it("拖标题整块挪：这一区的卡跟着到新位置，别的区不压上去", () => {
    const p = settled();
    const mat = titleOf(p, "material");
    const moved = edit(p, { regions: { material: { x: mat.x + 3000, y: mat.y + 500 } } });
    const before = regionOf(p, "material")[0]!;
    const after = byAsset(moved).get(before.media!)!;
    expect([after.x - before.x, after.y - before.y]).toEqual([3000, 500]);
  });

  it("挪出来的卡记 held、不回去；「放回区域」去掉 held，回到原位", () => {
    const p = settled();
    const card = regionOf(p, "material")[0]!;
    const pulled = edit(p, { change: [{ id: card.id, x: card.x + 5000, y: card.y }] });
    expect(byAsset(pulled).get(card.media!)).toMatchObject({ held: true, x: card.x + 5000 });
    const back = edit(pulled, { change: [{ id: card.id, held: null }] });
    expect(byAsset(back).get(card.media!)).toMatchObject({ x: card.x, y: card.y });
    expect(byAsset(back).get(card.media!)?.held).toBeUndefined();
  });

  it("旧版收成一叠只露一张，角上记几张；点开才铺开", () => {
    const p = settled();
    const v = view(p);
    const old = v.stacks.find((s) => s.key === "old:s3")!;
    expect(old.old).toBe(true);
    expect(v.hidden.has(old.face)).toBe(false);
    const open = view(p, ["old:s3"]);
    expect(open.stacks.find((s) => s.key === "old:s3")?.open).toBe(true);
  });
});

describe("联动：换方向、重写分镜、删一镜之后的去向（D 步）", () => {
  const settled = (): Project => withEdit(bigProject(), planAuto(bigProject(), AT));
  const run = (p: Project, ops: OpInput[]): Project => {
    const after = applyOps(p, ops);
    const extra = autoAfterEdit(p, after, ops);
    return extra.length ? applyOps(after, extra) : after;
  };
  type Board = { shots: Array<Record<string, unknown> & { id: string }>; chosen: number; versions?: unknown[] };
  const board = (p: Project) => p.storyboard as unknown as Board;

  it("重写分镜：原来那些镜头的图整列进「之前的分镜」（记着是哪一版），新的按镜头顺序排进分镜", () => {
    const p = settled();
    const old = board(p);
    const fresh = [1, 2, 3].map((k) => ({ id: `n${k}`, frame: { status: "ok", assetId: `nf${k}` }, clip: { status: "none" } }));
    const q = run(p, [
      { type: "addAssets", assets: [1, 2, 3].map((k) => img(`nf${k}`, `新第${k}镜.png`, ["示意图", `shot:sb_x/n${k}`])) },
      { type: "setStoryboard", storyboard: { ...old, shots: fresh, versions: [{ id: "ver1", at: AT, why: "换方向", shots: old.shots }] } },
    ]);
    const m = byAsset(q);
    expect(["f1", "f5", "f12", "c1"].map((id) => [m.get(id)?.auto?.region, m.get(id)?.auto?.group])).toEqual(Array(4).fill(["previous", "ver1"]));
    const sb = regionOf(q, "storyboard").filter((c) => !c.stack).sort((a, b) => a.x - b.x).map((c) => c.media);
    expect(sb).toEqual(["nf1", "nf2", "nf3"]);
  });

  it("删了一镜：那一列进「之前的分镜」，后面的镜头往前补位", () => {
    const p = settled();
    const x3 = byAsset(p).get("f3")!.x;
    const q = run(p, [{ type: "setStoryboard", storyboard: { ...board(p), shots: board(p).shots.filter((s) => s.id !== "s2") } }]);
    const m = byAsset(q);
    expect(m.get("f2")?.auto?.region).toBe("previous");
    expect(m.get("c2")?.auto?.region).toBe("previous");
    // shot 3 is now the second column
    expect(m.get("f3")!.x).toBeLessThan(x3);
  });

  it("换了选中的方向：「用的是这个」跟着换，分镜第 1 镜连到新选的那张", () => {
    const p = settled();
    const q = run(p, [{ type: "setStoryboard", storyboard: { ...board(p), chosen: 2 } }]);
    const m = byAsset(q);
    expect(m.get("d2")?.text).toContain("用的是这个");
    expect(m.get("d1")?.text ?? "").not.toContain("用的是这个");
    expect(m.get("f1")?.from).toEqual([m.get("d2")!.id]);
  });

  it("动画连着同一镜的示意图；换掉示意图后连到新的那张", () => {
    const p = settled();
    const m0 = byAsset(p);
    expect(m0.get("c1")?.from).toEqual([m0.get("f1")!.id]);
    const shots = board(p).shots.map((s) => (s.id === "s1" ? { ...s, frame: { status: "ok", assetId: "f1new" } } : s));
    const q = run(p, [
      { type: "addAssets", assets: [img("f1new", "第1镜·新.png", ["示意图", "shot:sb_x/s1"])] },
      { type: "setStoryboard", storyboard: { ...board(p), shots } },
    ]);
    const m = byAsset(q);
    expect(m.get("c1")?.from).toEqual([m.get("f1new")!.id]);
  });
});

describe("「之前的分镜」一版一行的小标题", () => {
  it("展开时每一版那一行上面写它的说法；收起时不写", () => {
    const p = withEdit(bigProject(), planAuto(bigProject(), AT));
    const old = (p.storyboard as { shots: unknown[] }).shots;
    const ops: OpInput[] = [{ type: "setStoryboard", storyboard: { ...(p.storyboard as Record<string, unknown>), shots: [], versions: [{ id: "ver1", at: AT, why: "换方向", shots: old }] } }];
    const after = applyOps(p, ops);
    const q = applyOps(after, autoAfterEdit(p, after, ops));
    const canvas = readCanvas(q.canvas);
    expect(autoView(canvas).regions.find((r) => r.id === "previous")?.rows).toEqual([]);
    const shown = { ...canvas, regions: { ...(canvas.regions ?? {}), previous: { closed: false } } };
    const rows = autoView(shown, new Set(), AUTO_DEFAULTS, new Map([["ver1", "换方向前 · 11-12 08:00"]])).regions.find((r) => r.id === "previous")!.rows;
    expect(rows.map((r) => r.label)).toEqual(["换方向前 · 11-12 08:00"]);
  });
});
