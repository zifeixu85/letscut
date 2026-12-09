import { vi } from "vitest";
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-store-after-edit-test-${process.pid}`;
});

import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { autoAfterEdit } from "../src/core/canvas/auto-hook.ts";
import { readCanvas } from "../src/core/canvas/model.ts";
import type { Asset } from "../src/core/model.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { ProjectStore } from "../src/server/store.ts";

/** 编辑后补几步（store.ts）：和原来那笔同一步撤销；钩子自己的改动不再触发钩子；出错不连累原来那笔 */

const pic = (id: string): Asset => ({ id, kind: "image", name: `${id}.png`, path: `/p/${id}.png`, duration: 5e6, hasAudio: false, role: "image", tags: [], width: 1920, height: 1080 }) as Asset;
afterAll(async () => { await rm(DATA_ROOT, { recursive: true, force: true }); });

describe("ProjectStore.addAfterEdit", () => {
  it("补的改动和原来那笔是同一步：撤销一次，素材和画布上的卡一起退回", async () => {
    const store = new ProjectStore(join(DATA_ROOT, "projects-a"));
    store.addAfterEdit(autoAfterEdit);
    const p = await store.create("一步");
    await store.edit(p.id, [{ type: "addAssets", assets: [pic("a1")] }], { author: "user", label: "导入 1 个素材" });
    expect(Object.values(readCanvas((await store.get(p.id)).canvas).items).map((c) => c.media)).toEqual(["a1"]);
    expect((await store.history(p.id)).undo.map((t) => t.label)).toEqual(["导入 1 个素材"]);
    await store.undo(p.id);
    const back = await store.get(p.id);
    expect(back.assets).toEqual([]);
    expect(Object.keys(readCanvas(back.canvas).items)).toEqual([]);
  });

  it("钩子出错：原来那笔照常保存", async () => {
    const store = new ProjectStore(join(DATA_ROOT, "projects-b"));
    store.addAfterEdit(() => { throw new Error("坏了"); });
    const p = await store.create("出错");
    await store.edit(p.id, [{ type: "rename", name: "新名字" }], { author: "user", label: "改名" });
    expect((await store.get(p.id)).name).toBe("新名字");
  });

  it("钩子补的改动不再触发钩子；取下以后不再补", async () => {
    const store = new ProjectStore(join(DATA_ROOT, "projects-c"));
    let calls = 0;
    const off = store.addAfterEdit((_b, _a, ops) => { calls++; return ops.some((o) => o.type === "rename") ? [{ type: "remember", note: "补的" }] : []; });
    const p = await store.create("一次");
    await store.edit(p.id, [{ type: "rename", name: "甲" }], { author: "user", label: "改名" });
    expect(calls).toBe(1);
    off();
    await store.edit(p.id, [{ type: "rename", name: "乙" }], { author: "user", label: "改名" });
    expect(calls).toBe(1);
  });
});
