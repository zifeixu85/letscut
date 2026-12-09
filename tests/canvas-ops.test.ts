import { vi } from "vitest";
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-canvas-ops-test-${process.pid}`;
});

import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readAnchors } from "../src/core/canvas/anchors.ts";
import { readCanvas, type CanvasItem } from "../src/core/canvas/model.ts";
import { Project } from "../src/core/model.ts";
import { applyOps } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";
import { diffProjects } from "../src/core/diff.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { ProjectStore } from "../src/server/store.ts";

/** 画布和本片资产存进项目（op editCanvas / setCanvas / setAnchors）：一步编辑一次撤销，旧项目照样读 */

const AT = "2026-11-11T10:00:00.000Z";
const item = (id: string, over: Partial<CanvasItem> = {}): CanvasItem => ({ id, kind: "image", x: 0, y: 0, w: 240, h: 135, from: [], by: "user", at: AT, ...over });

describe("editCanvas", () => {
  it("加卡、挪卡、删卡各是一次 applyOps，不改原项目", () => {
    const p0 = createProject("冰为什么浮在水上");
    const p1 = applyOps(p0, [{ type: "editCanvas", put: [item("ice"), item("cup", { y: 200 })] }]);
    expect(p0.canvas).toBeUndefined();
    expect(Object.keys(readCanvas(p1.canvas).items)).toEqual(["ice", "cup"]);
    const p2 = applyOps(p1, [{ type: "editCanvas", put: [item("ice", { x: 80 })], remove: ["cup"] }]);
    expect(readCanvas(p2.canvas).items.ice?.x).toBe(80);
    expect(readCanvas(p2.canvas).items.cup).toBeUndefined();
    expect(readCanvas(p1.canvas).items.ice?.x).toBe(0);
    expect(p2.version).toBe(p1.version + 1);
  });

  it("出一组：卡和组同一步进来", () => {
    const p = applyOps(createProject("t"), [
      { type: "editCanvas", put: [item("ice")] },
      {
        type: "editCanvas",
        put: [item("v1", { kind: "video", group: "g1", from: ["ice"], by: "ai", pending: "card-1" })],
        groups: [{ id: "g1", kind: "video", n: 1, count: 1, from: ["ice"], anchors: [{ id: "a1", rev: 2 }], at: AT }],
      },
    ]);
    const c = readCanvas(p.canvas);
    expect(c.groups.g1?.anchors).toEqual([{ id: "a1", rev: 2 }]);
    expect(c.items.v1?.pending).toBe("card-1");
  });

  it("格式不对的卡整步拒掉", () => {
    expect(() => applyOps(createProject("t"), [{ type: "editCanvas", put: [{ id: "x", kind: "图片" }] } as never])).toThrow(/操作格式错误/);
  });

  it("项目存进去再读出来，画布和资产都还在", () => {
    const p = applyOps(createProject("t"), [
      { type: "editCanvas", put: [item("ice")] },
      { type: "setAnchors", anchors: [{ id: "a1", kind: "人物", name: "小林老师", look: "", refAssetIds: [], photos: [], rev: 1 }] },
    ]);
    const back = Project.parse(JSON.parse(JSON.stringify(p)));
    expect(readCanvas(back.canvas)).toEqual(readCanvas(p.canvas));
    expect(readAnchors(back)[0]?.name).toBe("小林老师");
  });
});

describe("setCanvas / setAnchors", () => {
  it("整块换掉；null 去掉", () => {
    const p1 = applyOps(createProject("t"), [{ type: "setCanvas", canvas: { items: { ice: item("ice") }, groups: {} } }]);
    expect(readCanvas(p1.canvas).items.ice).toBeDefined();
    const p2 = applyOps(p1, [{ type: "setCanvas", canvas: null }]);
    expect(p2.canvas).toBeUndefined();
    const p3 = applyOps(p2, [{ type: "setAnchors", anchors: [] }, { type: "setAnchors", anchors: null }]);
    expect(p3.anchors).toBeUndefined();
  });

  it("没有 project.anchors 的旧项目，资产从分镜里读", () => {
    const p = applyOps(createProject("t"), [{ type: "setStoryboard", storyboard: { anchors: [{ id: "a1", kind: "地点", name: "深夜厨房", look: "", refAssetIds: [], photos: [] }] } }]);
    expect(readAnchors(p).map((a) => [a.name, a.rev])).toEqual([["深夜厨房", 1]]);
  });
});

describe("经过 ProjectStore", () => {
  const store = new ProjectStore(join(DATA_ROOT, "projects"));
  afterAll(async () => { await rm(DATA_ROOT, { recursive: true, force: true }); });

  it("生成中把卡拖走，做完回填 media，位置不回退；撤销一步只退回填", async () => {
    const p = await store.create("拖动");
    await store.edit(p.id, [{ type: "editCanvas", put: [item("ice"), item("v1", { kind: "video", x: 304, from: ["ice"], pending: "card-1" })] }], { author: "user", label: "画布：生成视频" });
    await store.edit(p.id, [{ type: "editCanvas", change: [{ id: "v1", x: 900, y: 600 }] }], { author: "user", label: "画布：挪了 1 张" });
    const { tx } = await store.edit(p.id, [{ type: "editCanvas", change: [{ id: "v1", media: "m9", pending: null }] }], { author: "system", label: "画布：视频做好了" });
    const done = readCanvas((await store.get(p.id)).canvas).items.v1;
    expect(done).toMatchObject({ x: 900, y: 600, media: "m9" });
    expect(done && "pending" in done).toBe(false);
    expect(tx.diff.summary).toBe("画布：改了 1 张");
    await store.undo(p.id);
    expect(readCanvas((await store.get(p.id)).canvas).items.v1).toMatchObject({ x: 900, y: 600, pending: "card-1" });
  });

  it("修改记录：只动画布、资产的一步不再写「时间线没有变化」", () => {
    const p0 = createProject("t");
    const p1 = applyOps(p0, [{ type: "editCanvas", put: [item("ice"), item("cup")] }]);
    expect(diffProjects(p0, p1).summary).toBe("画布：加了 2 张");
    const p2 = applyOps(p1, [{ type: "editCanvas", change: [{ id: "ice", x: 40 }, { id: "cup", y: 300 }] }]);
    expect(diffProjects(p1, p2).summary).toBe("画布：挪了 2 张");
    const p3 = applyOps(p2, [{ type: "setAnchors", anchors: [{ id: "a1", kind: "人物", name: "小林老师", look: "", refAssetIds: [], photos: [] }] }]);
    expect(diffProjects(p2, p3).summary).toBe("改了资产");
  });
});
