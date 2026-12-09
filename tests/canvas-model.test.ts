import { describe, expect, it } from "vitest";
import { anchorUses, changedSince, folderOf, readAnchors, updateAnchor, type ProjectAnchor } from "../src/core/canvas/anchors.ts";
import {
  applyCanvasEdit,
  canvasChange,
  refProblem,
  isMoveOnly,
  emptyCanvas,
  groupTitle,
  linksOf,
  nextGroupNumber,
  placeGroup,
  readCanvas,
  type CanvasGroup,
  type CanvasItem,
  type ProjectCanvas,
} from "../src/core/canvas/model.ts";

/** 画布的数据：纯函数，不改传进来的东西 */

const AT = "2026-11-11T10:00:00.000Z";
const item = (id: string, over: Partial<CanvasItem> = {}): CanvasItem => ({ id, kind: "image", x: 0, y: 0, w: 240, h: 135, from: [], by: "user", at: AT, ...over });
const group = (id: string, over: Partial<CanvasGroup> = {}): CanvasGroup => ({ id, kind: "video", n: 1, prompt: "", count: 1, from: [], anchors: [], at: AT, ...over });

function board(): ProjectCanvas {
  return applyCanvasEdit(emptyCanvas(), {
    put: [
      item("ice", { text: "冰块特写" }),
      item("cup", { x: 0, y: 200, text: "一杯水" }),
      item("v1", { kind: "video", x: 304, y: 0, group: "g1", from: ["ice"], by: "ai" }),
      item("v2", { kind: "video", x: 304, y: 175, group: "g1", from: ["ice"], by: "ai" }),
    ],
    groups: [group("g1", { count: 2, from: ["ice"] })],
  });
}

describe("readCanvas", () => {
  it("没有画布就是空画布", () => {
    expect(readCanvas(undefined)).toEqual(emptyCanvas());
    expect(readCanvas("坏的")).toEqual(emptyCanvas());
  });

  it("一张坏卡只丢它自己，id 和键对不上的也丢", () => {
    const raw = { items: { ice: item("ice"), bad: { id: "bad", kind: "图片" }, other: item("x") }, groups: { g1: group("g1") } };
    const c = readCanvas(JSON.parse(JSON.stringify(raw)));
    expect(Object.keys(c.items)).toEqual(["ice"]);
    expect(Object.keys(c.groups)).toEqual(["g1"]);
  });

  it("存进去再读出来不变", () => {
    const c = board();
    expect(readCanvas(JSON.parse(JSON.stringify(c)))).toEqual(c);
  });
});

describe("applyCanvasEdit", () => {
  it("不改原来的画布", () => {
    const c = board();
    const before = JSON.stringify(c);
    applyCanvasEdit(c, { put: [item("ice", { x: 50 })], remove: ["cup"] });
    expect(JSON.stringify(c)).toBe(before);
  });

  it("put 加卡、按 id 整张换掉；remove 删卡", () => {
    const c = applyCanvasEdit(board(), { put: [item("ice", { x: 50 }), item("new")], remove: ["cup"] });
    expect(c.items.ice?.x).toBe(50);
    expect(c.items.new).toBeDefined();
    expect(c.items.cup).toBeUndefined();
  });

  it("一组的卡全删了，组也去掉；来源删了，结果的 from 还留着", () => {
    const one = applyCanvasEdit(board(), { remove: ["v1"] });
    expect(one.groups.g1).toBeDefined();
    const both = applyCanvasEdit(one, { remove: ["v2"] });
    expect(both.groups.g1).toBeUndefined();
    const noSource = applyCanvasEdit(board(), { remove: ["ice"] });
    expect(noSource.items.v1?.from).toEqual(["ice"]);
  });

  it("没有卡挂着的组不留下", () => {
    const c = applyCanvasEdit(emptyCanvas(), { groups: [group("lonely")] });
    expect(c.groups).toEqual({});
  });
});

describe("连线、组号、标题", () => {
  it("悬停时的线：往左是来源（还在的），往右是用它生成的", () => {
    const c = board();
    expect(linksOf(c, "ice")).toEqual({ from: [], to: ["v1", "v2"] });
    expect(linksOf(c, "v1")).toEqual({ from: ["ice"], to: [] });
    expect(linksOf(applyCanvasEdit(c, { remove: ["ice"] }), "v1")).toEqual({ from: [], to: [] });
    expect(linksOf(c, "没有")).toEqual({ from: [], to: [] });
  });

  it("同样的种类、同样的来源才接着数", () => {
    const c = board();
    expect(nextGroupNumber(c, "video", ["ice"])).toBe(2);
    expect(nextGroupNumber(c, "image", ["ice"])).toBe(1);
    expect(nextGroupNumber(c, "video", ["ice", "cup"])).toBe(1);
  });

  it("标题写种类、第几组、出几个、来自谁；来源删了写已删除", () => {
    const name = (i: CanvasItem): string => i.text ?? i.id;
    const c = board();
    expect(groupTitle(c, c.groups.g1!, name)).toBe("视频 · 第 1 组 · 出 2 个 · 来自 冰块特写");
    const gone = applyCanvasEdit(c, { remove: ["ice"] });
    expect(groupTitle(gone, gone.groups.g1!, name)).toBe("视频 · 第 1 组 · 出 2 个 · 来自 （已删除）");
  });
});

describe("placeGroup：新的一组放哪", () => {
  it("放在来源右边、顶对齐，组里上下排", () => {
    const c = applyCanvasEdit(emptyCanvas(), { put: [item("ice")] });
    const rects = placeGroup(c, ["ice"], [{ w: 200, h: 113 }, { w: 200, h: 113 }]);
    expect(rects).toEqual([
      { x: 304, y: 0, w: 200, h: 113 },
      { x: 304, y: 153, w: 200, h: 113 },
    ]);
  });

  it("碰到旧的就往下挪，不覆盖", () => {
    const c = board();
    const r = placeGroup(c, ["ice"], [{ w: 240, h: 135 }])[0]!;
    const overlap = Object.values(c.items).some((i) => r.x < i.x + i.w && i.x < r.x + r.w && r.y < i.y + i.h && i.y < r.y + r.h);
    expect(overlap).toBe(false);
    expect(r.x).toBe(304);
    expect(r.y).toBeGreaterThan(175);
  });

  it("没有来源就放在所有卡下面；空画布放在原点", () => {
    expect(placeGroup(emptyCanvas(), [], [{ w: 10, h: 10 }])[0]).toEqual({ x: 0, y: 0, w: 10, h: 10 });
    const r = placeGroup(board(), [], [{ w: 10, h: 10 }])[0]!;
    expect(r.y).toBeGreaterThanOrEqual(335);
  });

  it("没有来源、给了点（空白处双击、右键新建）：从那个点开始；那里有卡就往下让", () => {
    expect(placeGroup(emptyCanvas(), [], [{ w: 10, h: 10 }], { x: 500.4, y: -80 })[0]).toEqual({ x: 500, y: -80, w: 10, h: 10 });
    const c = board();
    const ice = c.items.ice!;
    const r = placeGroup(c, [], [{ w: 10, h: 10 }], { x: ice.x + 5, y: ice.y + 5 })[0]!;
    expect(r.x).toBe(ice.x + 5);
    expect(r.y).toBeGreaterThan(ice.y + ice.h);
    // with a source the point is not used
    expect(placeGroup(c, ["ice"], [{ w: 10, h: 10 }], { x: -999, y: -999 })[0]!.x).toBe(ice.x + ice.w + 64);
  });
});

describe("资产", () => {
  const xiaolin = { id: "a1", kind: "人物", name: "小林老师", look: "短发、白衬衫", refAssetIds: ["m1"], photos: ["m1"] };

  it("老项目从分镜的锚点搬过来，rev 是 1；有 project.anchors 就用它", () => {
    expect(readAnchors({ storyboard: { anchors: [xiaolin] } })).toEqual([{ ...xiaolin, rev: 1 }]);
    expect(readAnchors({ anchors: [{ ...xiaolin, rev: 3, pinned: true }], storyboard: { anchors: [] } })[0]).toMatchObject({ rev: 3, pinned: true });
    expect(readAnchors({})).toEqual([]);
  });

  it("坏的、重复 id 的丢掉", () => {
    expect(readAnchors({ anchors: [xiaolin, { id: "bad" }, { ...xiaolin, name: "重复" }] }).map((a) => a.name)).toEqual(["小林老师"]);
  });

  it("文件夹按种类归：人物、场景、风格、品牌，认不出的进物品", () => {
    expect(folderOf({ id: "a", kind: "人物" })).toBe("人物");
    expect(folderOf({ id: "a", kind: "地点" })).toBe("场景");
    expect(folderOf({ id: "a", kind: "配色" })).toBe("风格");
    expect(folderOf({ id: "a", kind: "画风" })).toBe("风格");
    expect(folderOf({ id: "brand:logo", kind: "logo" })).toBe("品牌");
    expect(folderOf({ id: "a", kind: "产品" })).toBe("物品");
    expect(folderOf({ id: "a", kind: "吉祥物" })).toBe("物品");
  });

  it("外观改了 rev 加 1，改名、钉住不加；不改原列表", () => {
    const list: ProjectAnchor[] = readAnchors({ anchors: [xiaolin] });
    const renamed = updateAnchor(list, "a1", { name: "林老师", pinned: true });
    expect(renamed[0]?.rev).toBe(1);
    const newPhoto = updateAnchor(list, "a1", { refAssetIds: ["m2"], photos: ["m2"] });
    expect(newPhoto[0]?.rev).toBe(2);
    expect(list[0]?.refAssetIds).toEqual(["m1"]);
  });

  it("记下当时用的版本；后来改了或删了就算「资产改过」", () => {
    const list = updateAnchor(readAnchors({ anchors: [xiaolin, { ...xiaolin, id: "a2", name: "深夜冷光", kind: "风格" }] }), "a2", { pinned: true });
    const used = anchorUses(list, ["a1"]);
    expect(used).toEqual([{ id: "a1", rev: 1 }, { id: "a2", rev: 1 }]);
    expect(changedSince(list, used)).toEqual([]);
    const changed = updateAnchor(list, "a1", { look: "换了新照片" });
    expect(changedSince(changed, used)).toEqual(["a1"]);
    expect(changedSince(changed.filter((a) => a.id !== "a2"), used)).toEqual(["a1", "a2"]);
  });
});

describe("change：按 id 只改几样", () => {
  it("只改写了的字段，null 是去掉；卡已经删了就不管", () => {
    const c = applyCanvasEdit(board(), { change: [{ id: "v1", media: "m9", pending: null }, { id: "没有", x: 5 }] });
    expect(c.items.v1).toMatchObject({ media: "m9", x: 304, y: 0, from: ["ice"], group: "g1" });
    expect(c.items.v1 && "pending" in c.items.v1).toBe(false);
    expect(c.items["没有"]).toBeUndefined();
  });

  it("生成中拖了卡，做完回填不把位置盖回去", () => {
    const start = applyCanvasEdit(board(), { change: [{ id: "v1", pending: "card-1" }] });
    const dragged = applyCanvasEdit(start, { change: [{ id: "v1", x: 900, y: 600 }] });
    const filled = applyCanvasEdit(dragged, { change: [{ id: "v1", media: "m9", pending: null }] });
    expect(filled.items.v1).toMatchObject({ x: 900, y: 600, media: "m9" });
  });

  it("只挪位置、改大小的一步才算 move", () => {
    expect(isMoveOnly({ change: [{ id: "a", x: 1, y: 2 }, { id: "b", w: 3 }] })).toBe(true);
    expect(isMoveOnly({ change: [{ id: "a", x: 1, media: "m" }] })).toBe(false);
    expect(isMoveOnly({ change: [{ id: "a", x: 1 }], remove: ["b"] })).toBe(false);
    expect(isMoveOnly({})).toBe(false);
  });
});

describe("canvasChange：修改记录怎么说", () => {
  it("加、挪、改、删分开数；资产改了也说", () => {
    const c = board();
    const next = applyCanvasEdit(c, { put: [item("new")], change: [{ id: "ice", x: 9 }, { id: "cup", text: "两杯水" }], remove: ["v2"] });
    expect(canvasChange({ canvas: c }, { canvas: next })).toBe("画布：加了 1 张、挪了 1 张、改了 1 张、删了 1 张");
    expect(canvasChange({ canvas: c, anchors: [] }, { canvas: c, anchors: [{ id: "a1" }] })).toBe("改了资产");
    expect(canvasChange({ canvas: c }, { canvas: c })).toBe("");
    expect(canvasChange({}, {})).toBe("");
  });
});

describe("refProblem：参考用不用得上", () => {
  it("图片哪种都能当参考；文字给文本、代码视频；视频、声音不能；还在做的、没做出来的不能", () => {
    const img = item("i", { media: "m" });
    expect(refProblem("image", img)).toBeNull();
    expect(refProblem("video", img)).toBeNull();
    expect(refProblem("image", item("v", { kind: "video", media: "m" }))).toBe("视频不能当图片参考");
    expect(refProblem("text", item("t", { kind: "text", text: "一句话" }))).toBeNull();
    expect(refProblem("image", item("t", { kind: "text", text: "一句话" }))).toBe("文字不能当图片参考，写进要求里");
    expect(refProblem("image", item("p", { media: "m", pending: "g" }))).toBe("还在生成，等它做好");
    expect(refProblem("image", item("e", { error: "坏了" }))).toBe("这张没做出来");
  });
});

describe("还在转圈的卡照它那一组的任务显示", () => {
  it("在做：转圈带在做什么；结束了卡还没写上：照结局显示；没有任务：先转圈（打开画布的兜底会写上）", async () => {
    const { pendingShown, INTERRUPTED } = await import("../src/core/canvas/model.ts");
    expect(pendingShown({ status: "running", message: "第 2 轮：复查中" })).toEqual({ spinning: true, step: "第 2 轮：复查中" });
    expect(pendingShown(undefined)).toEqual({ spinning: true });
    expect(pendingShown({ status: "error", message: "AI 没回" })).toEqual({ spinning: false, error: "AI 没回" });
    expect(pendingShown({ status: "cancelled" })).toEqual({ spinning: false, error: "已停止" });
    expect(pendingShown({ status: "interrupted" })).toEqual({ spinning: false, error: INTERRUPTED });
    expect(INTERRUPTED).toBe("上次没做完");
  });
});
