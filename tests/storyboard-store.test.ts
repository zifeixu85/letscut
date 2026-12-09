import { vi } from "vitest";
// app data in a temp dir of its own (set before any module reads it)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-storyboard-store-test-${process.pid}`;
});

import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Storyboard } from "../src/core/storyboard/model.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { workbenchDir } from "../src/server/workbenches.ts";
import { createBoard } from "../src/workbenches/storyboard/ai.ts";
import { BoardStore, boards } from "../src/server/storyboard/store.ts";

/** 分镜存在项目里（project.storyboard）：和时间线共用撤销；11-11 以前存在单独文件里的分镜第一次读到时搬进项目 */

let services: Services;
/** two storyboards the old way, one file each (written before the store first looks) */
let old: Storyboard;
let older: Storyboard;
const OLD_DIR = workbenchDir("storyboard");

beforeAll(async () => {
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  boards().bind(services.store);
  old = await createBoard(services, { topic: "为什么冰会浮在水上" });
  older = await createBoard(services, { topic: "讲讲邓巴数" });
  // the very old shape (cast → anchors) still reads
  await writeFile(join(OLD_DIR, `${old.id}.json`), JSON.stringify({ ...old, cast: [{ id: "c1", name: "冰块", look: "方块", refAssetIds: [], photos: [] }], anchors: undefined }));
  await writeFile(join(OLD_DIR, `${older.id}.json`), JSON.stringify(older));
});

afterAll(async () => {
  await rm(DATA_ROOT, { recursive: true, force: true });
});

describe("旧存储的分镜搬进项目", () => {
  it("moves an old storyboard into its project the first time it is read by id, keeping the old file aside", async () => {
    const b = await boards().get(old.id);
    expect(b).toMatchObject({ id: old.id, projectId: old.projectId, name: old.name });
    expect(b.anchors).toMatchObject([{ name: "冰块", kind: "人物" }]);
    const p = await services.store.get(old.projectId);
    expect(p.storyboard).toMatchObject({ id: old.id });
    expect(p.storyboard).not.toHaveProperty("projectId");
    // as if it had always been there: no undo step for the move
    expect((await services.store.history(old.projectId)).undo).toHaveLength(0);
    expect(existsSync(join(OLD_DIR, `${old.id}.json`))).toBe(false);
    expect(existsSync(join(OLD_DIR, "moved", `${old.id}.json`))).toBe(true);
    // read again: no second move
    await boards().byProject(old.projectId);
    expect((await services.store.history(old.projectId)).undo).toHaveLength(0);
  });

  it("keeps a moved-in storyboard through undo of the edits made before the move", async () => {
    const p = await services.store.create("早就有的项目");
    await services.store.edit(p.id, [{ type: "rename", name: "改过名的项目" }], { author: "user", label: "改名" });
    const b = await createBoard(services, { topic: "早先的分镜", projectId: p.id });
    await writeFile(join(OLD_DIR, `${b.id}.json`), JSON.stringify(b));
    // the old-file index was read already: a fresh store reads the folder again
    const store = new BoardStore().bind(services.store);
    expect((await store.byProject(p.id))?.id).toBe(b.id);
    await services.store.undo(p.id);
    expect((await services.store.get(p.id)).name).toBe("早就有的项目");
    expect((await store.byProject(p.id))?.id).toBe(b.id);
    await services.store.redo(p.id);
    expect((await store.byProject(p.id))?.id).toBe(b.id);
  });

  it("moves one in when its project is opened, and lists both", async () => {
    expect((await boards().list()).map((b) => b.id)).toEqual(expect.arrayContaining([old.id, older.id]));
    const b = await boards().byProject(older.projectId);
    expect(b?.id).toBe(older.id);
    expect((await services.store.get(older.projectId)).storyboard).toMatchObject({ id: older.id });
  });

  it("has nothing for a project without a storyboard", async () => {
    const p = await services.store.create("空项目");
    expect(await boards().byProject(p.id)).toBeUndefined();
  });
});

describe("分镜和时间线共用撤销", () => {
  let fresh: Storyboard;

  it("starts a storyboard in a project as one edit", async () => {
    const p = await services.store.create("新片子");
    fresh = await boards().create(await createBoard(services, { topic: "讲讲幸存者偏差", projectId: p.id }));
    expect((await services.store.get(p.id)).storyboard).toMatchObject({ id: fresh.id, rev: 1 });
    expect((await services.store.history(p.id)).undo[0]!.label).toBe("分镜：开始「讲讲幸存者偏差」");
    await expect(boards().create(await createBoard(services, { topic: "再来一个", projectId: p.id }))).rejects.toThrow("已经有分镜");
  });

  it("undoes and redoes a storyboard change like any edit", async () => {
    const pid = fresh.projectId;
    const v = (await services.store.get(pid)).version;
    const b = await boards().update(fresh.id, (cur) => ({ ...cur, name: "没有弹孔的地方" }), { label: "分镜：改名", author: "user" });
    expect(b.rev).toBe(2);
    expect((await services.store.get(pid)).version).toBe(v + 1);
    expect((await services.store.history(pid)).undo[0]).toMatchObject({ label: "分镜：改名", author: "user" });
    await services.store.undo(pid);
    expect((await boards().get(fresh.id)).name).toBe("讲讲幸存者偏差");
    await services.store.redo(pid);
    expect((await boards().get(fresh.id)).name).toBe("没有弹孔的地方");
  });

  it("writes nothing when the change gives the board back as it was", async () => {
    const pid = fresh.projectId;
    const v = (await services.store.get(pid)).version;
    await boards().update(fresh.id, (cur) => cur);
    expect((await services.store.get(pid)).version).toBe(v);
  });

  it("puts timeline ops and the storyboard change in one edit, the clip marked with its shot", async () => {
    const pid = fresh.projectId;
    const before = (await services.store.history(pid)).undo.length;
    await boards().update(fresh.id, (cur) => ({ ...cur, compose: { ...cur.compose, clipIds: ["clp_test0001"] } }), {
      label: "分镜：放一句字幕",
      ops: [{ type: "addClip", trackKind: "caption", clip: { id: "clp_test0001", text: "飞回来的飞机", start: 0, duration: 1_000_000, shotId: "shot_aaaaaaaa" } }],
    });
    expect((await services.store.history(pid)).undo).toHaveLength(before + 1);
    const clip = (await services.store.get(pid)).tracks.flatMap((t) => t.clips).find((c) => c.id === "clp_test0001");
    expect(clip?.shotId).toBe("shot_aaaaaaaa");
    await services.store.undo(pid);
    expect((await services.store.get(pid)).tracks.flatMap((t) => t.clips).some((c) => c.id === "clp_test0001")).toBe(false);
    expect((await boards().get(fresh.id)).compose.clipIds).toEqual([]);
  });

  it("is gone once undone past its start, and writes after that fail", async () => {
    const pid = fresh.projectId;
    while ((await services.store.history(pid)).undo.length) await services.store.undo(pid);
    expect(await boards().byProject(pid)).toBeUndefined();
    await expect(boards().get(fresh.id)).rejects.toThrow("不存在");
    await expect(boards().update(fresh.id, (cur) => ({ ...cur, name: "x" }))).rejects.toThrow("不存在");
    await services.store.redo(pid);
    expect((await boards().get(fresh.id)).name).toBe("讲讲幸存者偏差");
  });

  it("makes a background job's progress one undo step", async () => {
    const pid = fresh.projectId;
    const n = (await services.store.history(pid)).undo.length;
    await services.store.step("分镜：画每镜画面", async () => {
      for (const k of [1, 2, 3]) await boards().update(fresh.id, (cur) => ({ ...cur, asks: [...cur.asks, `进度 ${k}`] }), { label: `进度 ${k}` });
    });
    expect((await services.store.history(pid)).undo).toHaveLength(n + 1);
    await services.store.undo(pid);
    expect((await boards().get(fresh.id)).asks.filter((a) => a.startsWith("进度"))).toEqual([]);
    await services.store.redo(pid);
  });

  it("queues writes to one project: none is lost", async () => {
    const pid = fresh.projectId;
    await Promise.all(Array.from({ length: 5 }, (_, k) => boards().update(fresh.id, (cur) => ({ ...cur, asks: [...cur.asks, `要求 ${k}`] }))));
    expect((await boards().byProject(pid))!.asks.filter((a) => a.startsWith("要求"))).toHaveLength(5);
  });
});
