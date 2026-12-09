import { vi } from "vitest";
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-canvas-specs-test-${process.pid}`;
});

import { cp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readCanvas, type CanvasItem } from "../src/core/canvas/model.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { readSpec, saveSpec, specDir, specId } from "../src/server/canvas/specs.ts";
import { ProjectStore } from "../src/server/store.ts";

/** 代码视频的 spec 另存在项目目录里：只读、跟着项目走、撤销回到旧卡时还读得到 */

const store = new ProjectStore(join(DATA_ROOT, "projects"));
afterAll(async () => { await rm(DATA_ROOT, { recursive: true, force: true }); });
const AT = "2026-11-11T10:00:00.000Z";
const SPEC = { brief: "冰的分子格子慢慢撑开，旁边标出多了 9%", seconds: 6, aspect: "16:9", style: { palette: ["#0E1117", "#7FB2CF"] } };

describe("canvas specs", () => {
  it("内容一样 id 一样（键的顺序不算），存两次只有一个文件", async () => {
    const p = await store.create("spec");
    expect(specId(SPEC)).toBe(specId({ style: { palette: ["#0E1117", "#7FB2CF"] }, aspect: "16:9", seconds: 6, brief: SPEC.brief }));
    const a = await saveSpec(store, p.id, SPEC);
    const b = await saveSpec(store, p.id, { ...SPEC });
    expect(a).toBe(b);
    expect(await readdir(specDir(store, p.id))).toEqual([`${a}.json`]);
    expect(await readSpec(store, p.id, a)).toEqual(SPEC);
  });

  it("id 不对、文件不在都是 null，不读到目录外面", async () => {
    const p = await store.create("spec 2");
    expect(await readSpec(store, p.id, "../../project")).toBeNull();
    expect(await readSpec(store, p.id, "0123456789abcdef")).toBeNull();
  });

  it("卡上只记 id；重渲换成新卡后撤销回到旧卡，旧 spec 还读得到", async () => {
    const p = await store.create("撤销");
    const old = await saveSpec(store, p.id, SPEC);
    const card = (spec: string): CanvasItem => ({ id: "k1", kind: "code", x: 0, y: 0, w: 240, h: 135, spec, from: [], by: "ai", at: AT });
    await store.edit(p.id, [{ type: "editCanvas", put: [card(old)] }], { author: "user", label: "画布：生成代码视频" });
    const fresh = await saveSpec(store, p.id, { ...SPEC, seconds: 8 });
    await store.edit(p.id, [{ type: "editCanvas", change: [{ id: "k1", spec: fresh }] }], { author: "user", label: "画布：重渲" });
    await store.undo(p.id);
    const back = readCanvas((await store.get(p.id)).canvas).items.k1;
    expect(back?.spec).toBe(old);
    expect(await readSpec(store, p.id, old)).toEqual(SPEC);
  });

  it("跟着项目目录走：整个目录复制过去，spec 也在", async () => {
    const p = await store.create("复制");
    const id = await saveSpec(store, p.id, SPEC);
    const copy = new ProjectStore(join(DATA_ROOT, "copied"));
    await cp(store.projectDir(p.id), copy.projectDir(p.id), { recursive: true });
    expect(await readSpec(copy, p.id, id)).toEqual(SPEC);
  });
});
