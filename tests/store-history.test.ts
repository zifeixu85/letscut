import { vi } from "vitest";
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-store-history-test-${process.pid}`;
});

import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DATA_ROOT } from "../src/server/config.ts";
import { ProjectStore } from "../src/server/store.ts";

/** 撤销记录：后台任务的进度并成一步（merge、step），别处搬进来的数据不占撤销（backfill） */

const store = new ProjectStore(join(DATA_ROOT, "projects"));
afterAll(async () => { await rm(DATA_ROOT, { recursive: true, force: true }); });

describe("ProjectStore 的撤销记录", () => {
  it("joins edits sent one after another with the same merge key into one undo step", async () => {
    const p = await store.create("合并");
    await store.edit(p.id, [{ type: "rename", name: "用户改的" }], { author: "user", label: "改名" });
    for (const k of [1, 2, 3]) await store.edit(p.id, [{ type: "setStoryboard", storyboard: { id: "sb_aaaaaaaa", rev: k } }], { author: "system", label: "分镜：画每镜画面", merge: "job" });
    const h = await store.history(p.id);
    expect(h.undo.map((t) => t.label)).toEqual(["分镜：画每镜画面", "改名"]);
    await store.undo(p.id);
    const back = await store.get(p.id);
    expect(back.storyboard).toBeUndefined();
    expect(back.name).toBe("用户改的");
  });

  it("starts a new step when another edit came in between", async () => {
    const p = await store.create("中间有别的");
    await store.edit(p.id, [{ type: "setStoryboard", storyboard: { rev: 1 } }], { author: "system", label: "进度", merge: "job" });
    await store.edit(p.id, [{ type: "rename", name: "中途改名" }], { author: "user", label: "改名" });
    await store.edit(p.id, [{ type: "setStoryboard", storyboard: { rev: 2 } }], { author: "system", label: "进度", merge: "job" });
    expect((await store.history(p.id)).undo.map((t) => t.label)).toEqual(["进度", "改名", "进度"]);
  });

  it("makes every edit inside a step one undo step, whatever code makes it and whatever label it sends", async () => {
    const p = await store.create("一步");
    await store.edit(p.id, [{ type: "rename", name: "用户改的" }], { author: "user", label: "改名" });
    await store.step("分镜：生成成品", async () => {
      await store.edit(p.id, [{ type: "setStoryboard", storyboard: { rev: 1 } }], { author: "system", label: "进度" });
      // a renderer adding its picture, two at once
      await Promise.all([1, 2].map((k) => store.edit(p.id, [{ type: "updateSettings", patch: { fps: 24 + k } }], { author: "system", label: `导入 ${k} 个素材` })));
      await store.edit(p.id, [{ type: "setStoryboard", storyboard: { rev: 2 } }], { author: "system", label: "导出" });
    });
    const h = await store.history(p.id);
    expect(h.undo.map((t) => t.label)).toEqual(["分镜：生成成品", "改名"]);
    await store.undo(p.id);
    const back = await store.get(p.id);
    expect(back).toMatchObject({ name: "用户改的", settings: { fps: p.settings.fps } });
    expect(back.storyboard).toBeUndefined();
    await store.redo(p.id);
    expect((await store.get(p.id)).storyboard).toEqual({ rev: 2 });
  });

  it("keeps an edit from outside the step a step of its own, and two runs two steps", async () => {
    const p = await store.create("中途");
    let go!: () => void;
    const half = new Promise<void>((r) => { go = r; });
    let mid!: () => void;
    const reached = new Promise<void>((r) => { mid = r; });
    const job = store.step("画面", async () => {
      await store.edit(p.id, [{ type: "setStoryboard", storyboard: { rev: 1 } }], { author: "system", label: "进度" });
      mid();
      await half;
      await store.edit(p.id, [{ type: "setStoryboard", storyboard: { rev: 2 } }], { author: "system", label: "进度" });
    });
    await reached;
    // the user's edit, made outside the job while it runs
    await store.edit(p.id, [{ type: "rename", name: "中途改名" }], { author: "user", label: "改名" });
    go();
    await job;
    await store.step("画面", () => store.edit(p.id, [{ type: "setStoryboard", storyboard: { rev: 3 } }], { author: "system", label: "进度" }));
    expect((await store.history(p.id)).undo.map((t) => t.label)).toEqual(["画面", "画面", "改名", "画面"]);
  });

  it("backfills data into the project and every snapshot: undo and redo keep it, no step is added", async () => {
    const p = await store.create("搬进来");
    await store.edit(p.id, [{ type: "rename", name: "第二个名字" }], { author: "user", label: "改名" });
    await store.edit(p.id, [{ type: "rename", name: "第三个名字" }], { author: "user", label: "改名" });
    await store.undo(p.id);
    const v = (await store.get(p.id)).version;
    await store.backfill(p.id, [{ type: "setStoryboard", storyboard: { id: "sb_bbbbbbbb" } }]);
    expect((await store.get(p.id)).version).toBe(v + 1);
    expect((await store.history(p.id)).undo).toHaveLength(1);
    await store.undo(p.id);
    expect(await store.get(p.id)).toMatchObject({ name: "搬进来", storyboard: { id: "sb_bbbbbbbb" } });
    await store.redo(p.id);
    await store.redo(p.id);
    expect(await store.get(p.id)).toMatchObject({ name: "第三个名字", storyboard: { id: "sb_bbbbbbbb" } });
  });

  it("keeps the backfill after a restart (the history on disk has it too)", async () => {
    const p = await store.create("重启");
    await store.edit(p.id, [{ type: "rename", name: "改过" }], { author: "user", label: "改名" });
    await store.backfill(p.id, [{ type: "setStoryboard", storyboard: { id: "sb_cccccccc" } }]);
    const again = new ProjectStore(join(DATA_ROOT, "projects"));
    await again.undo(p.id);
    expect(await again.get(p.id)).toMatchObject({ name: "重启", storyboard: { id: "sb_cccccccc" } });
  });
});
