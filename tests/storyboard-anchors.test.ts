import { vi } from "vitest";
// app data in a temp dir of its own (set before any module reads it)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-storyboard-anchors-test-${process.pid}`;
});

import { writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { anchorUses, changedSince, readAnchors } from "../src/core/canvas/anchors.ts";
import { readCanvas } from "../src/core/canvas/model.ts";
import type { Storyboard } from "../src/core/storyboard/model.ts";
import { createApp } from "../src/server/app.ts";
import { registerAssetRoutes } from "../src/server/canvas/assets.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { workbenchDir } from "../src/server/workbenches.ts";
import { createBoard } from "../src/workbenches/storyboard/ai.ts";
import { BoardStore, boards } from "../src/server/storyboard/store.ts";

/** 分镜的锚点就是本片资产 project.anchors：和画布共用一份 */

let services: Services;
let app: ReturnType<typeof createApp>;
const headers = { host: "127.0.0.1", "content-type": "application/json", "x-aicut-client": "1" };
const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers, body: JSON.stringify(body) });
const patch = (path: string, body: unknown) => app.request(path, { method: "PATCH", headers, body: JSON.stringify(body) });

/** a project with a storyboard in it */
async function withBoard(name: string): Promise<Storyboard> {
  const p = await services.store.create(name);
  return boards().create(await createBoard(services, { topic: name, projectId: p.id }));
}

/** the canvas saves a 人物 asset (its own route), returns its id */
async function canvasSaves(pid: string, name: string, look: string): Promise<string> {
  const r = await post(`/api/canvas/${pid}/assets`, { name, kind: "人物", look });
  expect(r.status).toBe(200);
  return ((await r.json()) as { own: { id: string } }).own.id;
}

/** the storyboard writes an anchor's name or look; the store keeps the project's assets in step (the old 改锚点 action went with the step-by-step flow, 11-13) */
const editAnchor = (id: string, anchorId: string, patch: { name?: string; look?: string }) =>
  boards().update(id, (cur) => ({ ...cur, anchors: cur.anchors.map((a) => (a.id === anchorId ? { ...a, ...patch } : a)) }));

beforeAll(() => {
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  boards().bind(services.store);
  app = createApp(services, (a) => registerAssetRoutes(a, services));
});

afterAll(async () => {
  await rm(DATA_ROOT, { recursive: true, force: true });
});

describe("分镜和画布共用本片资产", () => {
  it("changes a 人物's look in the storyboard: the canvas cards made with it say 资产改过", async () => {
    const b = await withBoard("资产改过");
    const pid = b.projectId;
    const id = await canvasSaves(pid, "小明", "短发，蓝外套");
    // the storyboard sees the canvas's asset
    expect((await boards().byProject(pid))!.anchors.map((a) => a.name)).toEqual(["小明"]);
    // a canvas group made with 小明 (what the canvas records when it generates)
    const at = new Date().toISOString();
    const uses = anchorUses(readAnchors(await services.store.get(pid)), [id]);
    await services.store.edit(pid, [{ type: "editCanvas", put: [{ id: "c1", kind: "image", x: 0, y: 0, w: 200, h: 200, group: "g1", from: [], by: "ai", at }], groups: [{ id: "g1", kind: "image", n: 1, prompt: "小明在操场", count: 1, from: [], anchors: uses, at }] }], { author: "user", label: "画布：出图" });
    const changed = async () => {
      const p = await services.store.get(pid);
      return changedSince(readAnchors(p), readCanvas(p.canvas).groups.g1!.anchors);
    };
    expect(await changed()).toEqual([]);
    // a new name is no new look
    await editAnchor(b.id, id, { name: "小明同学" });
    expect(await changed()).toEqual([]);
    // the storyboard changes his look: one asset, rev up, the card is marked
    await editAnchor(b.id, id, { look: "长发，戴眼镜" });
    const p = await services.store.get(pid);
    expect(readAnchors(p)).toMatchObject([{ id, name: "小明同学", look: "长发，戴眼镜", rev: 2 }]);
    expect(await changed()).toEqual([id]);
    // only one copy: the storyboard keeps none of its own
    expect(p.storyboard).not.toHaveProperty("anchors");
    // one undo takes the look back, and the mark
    await services.store.undo(pid);
    expect(await changed()).toEqual([]);
  });

  it("sees what the canvas changes: its look, its pin, a new one", async () => {
    const b = await withBoard("画布改的");
    const id = await canvasSaves(b.projectId, "老师", "白衬衫");
    expect((await patch(`/api/canvas/${b.projectId}/assets/${id}`, { look: "灰西装", pinned: true })).status).toBe(200);
    await canvasSaves(b.projectId, "校长", "戴帽子");
    expect((await boards().get(b.id)).anchors.map((a) => [a.name, a.look])).toEqual([["老师", "灰西装"], ["校长", "戴帽子"]]);
    // a storyboard write keeps the canvas's own fields (pinned, rev)
    await boards().update(b.id, (cur) => ({ ...cur, name: "改个名" }));
    expect(readAnchors(await services.store.get(b.projectId))).toMatchObject([{ id, pinned: true, rev: 2 }, { name: "校长", rev: 1 }]);
  });

  it("does not delete or take back the canvas's assets when the AI wrote from an older board", async () => {
    const b = await withBoard("AI 写了很久");
    const keep = await canvasSaves(b.projectId, "主角", "红围巾");
    const from = await boards().get(b.id);
    // the AI works from `from`: its draft has 主角 as it was then, adds 配角
    const next: Storyboard = { ...from, anchors: [...from.anchors, { id: "anc_newone01", kind: "人物", name: "配角", look: "黄帽子", refAssetIds: [], photos: [] }] };
    // meanwhile the canvas changes 主角 and adds 路人
    await patch(`/api/canvas/${b.projectId}/assets/${keep}`, { look: "蓝围巾" });
    await canvasSaves(b.projectId, "路人", "背影");
    await boards().update(b.id, () => next, { anchorsFrom: from.anchors });
    // 主角 keeps the canvas's new look (not taken back to 红围巾), 路人 stays though the draft has none
    expect(readAnchors(await services.store.get(b.projectId)).map((a) => [a.name, a.look])).toEqual([["主角", "蓝围巾"], ["路人", "背影"], ["配角", "黄帽子"]]);
    // a draft with no 路人 and no 配角 deletes neither
    await boards().update(b.id, (cur) => ({ ...cur, anchors: cur.anchors.filter((a) => a.name === "主角") }));
    expect(readAnchors(await services.store.get(b.projectId))).toHaveLength(3);
    // deleting is by name only
    await boards().update(b.id, (cur) => ({ ...cur, anchors: cur.anchors.filter((a) => a.id !== "anc_newone01") }), { dropAnchors: ["anc_newone01"] });
    expect(readAnchors(await services.store.get(b.projectId)).map((a) => a.name)).toEqual(["主角", "路人"]);
  });
});

describe("旧项目的锚点不丢", () => {
  it("reads an 11-11 project whose anchors are still in the storyboard, moves them up on the first write, and undo keeps them", async () => {
    const b = await withBoard("锚点还在分镜里");
    const pid = b.projectId;
    // the way a storyboard was kept before: anchors inside it, no project.anchors
    const { projectId: _pid, ...stored } = b;
    await services.store.edit(pid, [{ type: "setStoryboard", storyboard: { ...stored, anchors: [{ id: "anc_oldone01", kind: "人物", name: "冰块", look: "方块", refAssetIds: [], photos: [] }] } }], { author: "system", label: "旧的样子" });
    expect((await services.store.get(pid)).anchors).toBeUndefined();
    // opened: the storyboard and the canvas both see it
    expect((await boards().byProject(pid))!.anchors.map((a) => a.name)).toEqual(["冰块"]);
    expect(readAnchors(await services.store.get(pid)).map((a) => a.name)).toEqual(["冰块"]);
    // the first write moves it up into project.anchors and the storyboard keeps none
    await boards().update(b.id, (cur) => ({ ...cur, name: "冰为什么浮着" }), { label: "分镜：改名" });
    const p = await services.store.get(pid);
    expect(p.anchors).toMatchObject([{ id: "anc_oldone01", name: "冰块", rev: 1 }]);
    expect(p.storyboard).not.toHaveProperty("anchors");
    // undo that write: back in the storyboard, still read
    await services.store.undo(pid);
    expect((await boards().byProject(pid))!.anchors.map((a) => a.name)).toEqual(["冰块"]);
    await services.store.redo(pid);
    expect((await boards().byProject(pid))!.anchors.map((a) => a.name)).toEqual(["冰块"]);
  });

  it("moves an old storyboard file's anchors into the project's assets, kept through undo, next to the canvas's", async () => {
    const p = await services.store.create("旧文件");
    await services.store.edit(p.id, [{ type: "rename", name: "旧文件改过名" }], { author: "user", label: "改名" });
    const id = await canvasSaves(p.id, "画布先有的", "圆脸");
    const b = await createBoard(services, { topic: "旧分镜", projectId: p.id });
    // the very old shape (cast → anchors)
    await writeFile(join(workbenchDir("storyboard"), `${b.id}.json`), JSON.stringify({ ...b, cast: [{ id: "c1", name: "冰块", look: "方块", refAssetIds: [], photos: [] }], anchors: undefined }));
    const store = new BoardStore().bind(services.store);
    expect((await store.byProject(p.id))!.anchors.map((a) => a.name)).toEqual(["画布先有的", "冰块"]);
    const after = await services.store.get(p.id);
    expect(readAnchors(after)).toMatchObject([{ id, rev: 1 }, { id: "c1", kind: "人物", name: "冰块", rev: 1 }]);
    expect(after.storyboard).not.toHaveProperty("anchors");
    // no undo step for the move; undoing the edits before it keeps them
    await services.store.undo(p.id);
    await services.store.undo(p.id);
    expect(readAnchors(await services.store.get(p.id)).map((a) => a.name)).toContain("冰块");
    expect((await store.byProject(p.id))!.anchors.map((a) => a.name)).toContain("冰块");
  });

  it("keeps the assets when the storyboard is taken out of the project", async () => {
    const b = await withBoard("拿掉分镜");
    const { projectId: _pid, ...stored } = b;
    await services.store.edit(b.projectId, [{ type: "setStoryboard", storyboard: { ...stored, anchors: [{ id: "anc_stay0001", kind: "物品", name: "地球仪", look: "", refAssetIds: [], photos: [] }] } }], { author: "system", label: "旧的样子" });
    await boards().remove(b.id);
    const p = await services.store.get(b.projectId);
    expect(p.storyboard).toBeUndefined();
    expect(readAnchors(p).map((a) => a.name)).toEqual(["地球仪"]);
  });
});
