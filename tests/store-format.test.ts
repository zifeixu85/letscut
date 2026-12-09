import { PRODUCT } from "../src/core/product.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROJECT_FORMAT } from "../src/server/store-files.ts";
import { ProjectStore } from "../src/server/store.ts";

/**
 * project.json 的格式版本号：开源后各人的版本不齐，新版写的项目被旧版打开再保存，旧版不认识的字段
 * 就丢了。所以：文件里存 schemaVersion；没有的（以前的文件）按 1；读的时候低版本先过迁移；比自己新的版本写的只读打开，
 * 说清楚「这个项目是更新的版本做的」，什么都不写回去。
 */

let root: string;
beforeAll(async () => { root = await mkdtemp(join(tmpdir(), "aicut-store-format-")); });
afterAll(() => rm(root, { recursive: true, force: true }));

const fresh = () => new ProjectStore(join(root, `p-${Math.random().toString(36).slice(2, 8)}`));
const raw = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;

describe("项目文件的格式版本号", () => {
  it("写的时候带上版本号；交给界面和 AI 的项目里没有它", async () => {
    const s = fresh();
    const p = await s.create("带版本");
    expect(await s.readOnly(p.id), "这一版写的项目能改").toBeUndefined();
    expect(raw(join(s.projectDir(p.id), "project.json")).schemaVersion).toBe(PROJECT_FORMAT);
    expect(await s.get(p.id)).not.toHaveProperty("schemaVersion");
    expect(p).not.toHaveProperty("schemaVersion");
  });

  it("以前的文件（没有版本号）按 1 读，照常能改，改完带上版本号", async () => {
    const s = fresh();
    const p = await s.create("老文件");
    const file = join(s.projectDir(p.id), "project.json");
    const { schemaVersion: _v, ...old } = raw(file);
    writeFileSync(file, JSON.stringify(old));
    const again = new ProjectStore(join(s.projectDir(p.id), ".."));
    await again.edit(p.id, [{ type: "rename", name: "老文件·改" }], { author: "user", label: "改名" });
    expect(raw(file)).toMatchObject({ schemaVersion: PROJECT_FORMAT, name: "老文件·改" });
  });

  it("更新的版本写的：只读打开，说清楚；改、撤销都不写盘，新版加的字段原样留着", async () => {
    const s = fresh();
    const p = await s.create("新版做的");
    const file = join(s.projectDir(p.id), "project.json");
    const newer = { ...raw(file), schemaVersion: PROJECT_FORMAT + 1, fromTheFuture: { keep: "me" } };
    writeFileSync(file, JSON.stringify(newer));
    const before = readFileSync(file, "utf8");
    const again = new ProjectStore(join(s.projectDir(p.id), ".."));
    expect((await again.get(p.id)).name).toBe("新版做的");
    // the editor page reads this (GET /api/projects/:id carries it): it greys what would change the project
    const why = await again.readOnly(p.id);
    expect(why).toMatch(`这个项目是新版本的 ${PRODUCT.name} 做的，这里只能看、不能改`);
    expect(why, "不给用户看格式编号").not.toMatch(/格式|\d/);
    expect((await again.list()).find((x) => x.id === p.id)?.readOnly).toMatch(/新版本/);
    await expect(again.edit(p.id, [{ type: "rename", name: "旧版改的" }], { author: "user", label: "改名" })).rejects.toThrow(`这个项目是新版本的 ${PRODUCT.name} 做的`);
    await expect(again.undo(p.id)).rejects.toThrow(/没有可以撤销|新版本/);
    expect(readFileSync(file, "utf8"), "一个字节都没写").toBe(before);
    expect((await again.get(p.id)).name, "内存里也没改").toBe("新版做的");
  });

  it("更新的版本写的、这个版本连读都读不懂：说的是「更新的版本做的」，不是「坏了」", async () => {
    const s = fresh();
    const p = await s.create("读不懂");
    const file = join(s.projectDir(p.id), "project.json");
    writeFileSync(file, JSON.stringify({ schemaVersion: PROJECT_FORMAT + 3, id: p.id, layers: [] }));
    const again = new ProjectStore(join(s.projectDir(p.id), ".."));
    await expect(again.get(p.id)).rejects.toThrow(`新版本的 ${PRODUCT.name} 做的`);
    expect((await again.unreadable())[0]?.problem).toMatch(/新版本/);
  });
});
