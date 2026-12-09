import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ProjectStore } from "../src/server/store.ts";

/**
 * 项目存盘（src/server/store.ts）扎实到开源前能交出去（
 * 足够扎实」）。和 chat.json 那次是同一类问题：
 * - 两个文件（project.json、history.json）的保存要么都成、要么都不动，内存和盘上不分叉；失败不留临时文件；
 * - 读不出来的 project.json 不抛英文的 zod 原文：另存一份、说清楚，上一份好的留着可以恢复；首页列得出它；
 * - 读不出来的 history.json 不当成空的再盖掉：另存。
 */

let root: string;
let store: ProjectStore;
beforeAll(async () => { root = await mkdtemp(join(tmpdir(), "aicut-store-durable-")); });
afterAll(() => rm(root, { recursive: true, force: true }));

const fresh = () => { store = new ProjectStore(join(root, `projects-${Math.random().toString(36).slice(2, 8)}`)); return store; };
const named = async (name: string) => {
  const s = fresh();
  const p = await s.create(name);
  await s.edit(p.id, [{ type: "rename", name: `${name}·一` }], { author: "user", label: "改名一" });
  return { s, id: p.id, dir: s.projectDir(p.id) };
};
const onDisk = (dir: string, f: string) => readFileSync(join(dir, f), "utf8");
const leftovers = (dir: string) => readdirSync(dir).filter((f) => f.endsWith(".tmp"));

describe("保存：两个文件一起成，或者都不动", () => {
  it("history.json 写不进去：保存失败（中文），project.json 还是上一份，内存也退回上一份，不留临时文件", async () => {
    const { s, id, dir } = await named("写不进");
    const projectBefore = onDisk(dir, "project.json");
    // history.json can no longer be replaced: a folder (with something in it) is in its place
    rmSync(join(dir, "history.json"));
    mkdirSync(join(dir, "history.json", "x"), { recursive: true });
    await expect(s.edit(id, [{ type: "rename", name: "写不进·二" }], { author: "user", label: "改名二" })).rejects.toThrow(/保存失败，修改未生效/);
    expect(onDisk(dir, "project.json"), "盘上的项目没有半新半旧").toBe(projectBefore);
    expect((await s.get(id)).name).toBe("写不进·一");
    expect(leftovers(dir)).toEqual([]);
  });

  it("project.json 换不上（history.json 已经换了）：history.json 退回上一份", async () => {
    const { s, id, dir } = await named("换不上");
    const historyBefore = onDisk(dir, "history.json");
    rmSync(join(dir, "project.json"));
    mkdirSync(join(dir, "project.json", "x"), { recursive: true });
    await expect(s.edit(id, [{ type: "rename", name: "换不上·二" }], { author: "user", label: "改名二" })).rejects.toThrow(/保存失败/);
    expect(onDisk(dir, "history.json")).toBe(historyBefore);
    expect((await s.get(id)).name).toBe("换不上·一");
    expect(leftovers(dir)).toEqual([]);
  });

  it("上一份好的 project.json 留在 project.json.bak", async () => {
    const { s, id, dir } = await named("留一份");
    await s.edit(id, [{ type: "rename", name: "留一份·二" }], { author: "user", label: "改名二" });
    expect(JSON.parse(onDisk(dir, "project.json.bak")).name).toBe("留一份·一");
    expect(JSON.parse(onDisk(dir, "project.json")).name).toBe("留一份·二");
  });
});

describe("读不出来的 project.json", () => {
  for (const [what, body] of [["0 字节", ""], ["写了一半", '{"id":"prj_x","name":"半'], ["内容对不上", '{"id":3,"tracks":"不是数组"}']] as const) {
    it(`${what}：说中文（不带 zod 原文），另存一份，上一份好的能恢复，首页列得出来`, async () => {
      const { id, dir } = await named(`坏了${what}`);
      writeFileSync(join(dir, "project.json"), body);
      const s = new ProjectStore(join(dir, ".."));
      const err = await s.get(id).then(() => null, (e: Error) => e);
      expect(err?.message).toMatch(/项目文件读不出来/);
      expect(err?.message).not.toMatch(/invalid_type|Expected|Unexpected end|JSON|"code"|E[A-Z]{3,}/);
      const kept = readdirSync(dir).filter((f) => f.startsWith("project.json.unreadable-"));
      expect(kept).toHaveLength(1);
      expect(onDisk(dir, kept[0]!), "原样另存").toBe(body);
      // read again: not set aside twice
      await s.get(id).catch(() => {});
      expect(readdirSync(dir).filter((f) => f.startsWith("project.json.unreadable-"))).toHaveLength(1);

      expect((await s.list()).map((p) => p.id), "正常的列表里没有它").not.toContain(id);
      const broken = await s.unreadable();
      expect(broken).toEqual([expect.objectContaining({ id, name: `坏了${what}`, canRestore: true })]);
      expect(broken[0]!.problem).toMatch(/读不出来/);
      expect(broken[0]!.problem, "首页那句话里没有行话").not.toMatch(/JSON|zod|E[A-Z]{3,}/);

      const back = await s.restore(id);
      expect(back.name, "恢复成上一次保存的样子").toBe(`坏了${what}`);
      expect((await s.list()).map((p) => p.id)).toContain(id);
      expect(await s.unreadable()).toEqual([]);
      expect(onDisk(dir, kept[0]!), "另存的那份还在").toBe(body);
    });
  }

  it("没有上一份可恢复时也列得出来，说明没有可恢复的", async () => {
    const s = fresh();
    const p = await s.create("只有一份");
    const dir = s.projectDir(p.id);
    rmSync(join(dir, "project.json.bak"), { force: true });
    writeFileSync(join(dir, "project.json"), "{");
    const again = new ProjectStore(join(dir, ".."));
    expect(await again.unreadable()).toEqual([expect.objectContaining({ id: p.id, canRestore: false })]);
    await expect(again.restore(p.id)).rejects.toThrow(/没有可以恢复的上一份/);
  });
});

describe("读不出来的 history.json", () => {
  for (const [what, body] of [["写了一半", '[{"id":"tx_1","before":{'], ["形状不对", '{"undo":[]}'], ["里面不是撤销步骤", "[1,2,3]"]] as const) {
    it(`${what}：项目照常打开，撤销记录从空开始；坏的另存，之后保存不盖掉它`, async () => {
      const { id, dir } = await named(`历史${what}`);
      writeFileSync(join(dir, "history.json"), body);
      const s = new ProjectStore(join(dir, ".."));
      expect((await s.get(id)).name).toBe(`历史${what}·一`);
      expect((await s.history(id)).undo).toEqual([]);
      await s.edit(id, [{ type: "rename", name: "之后" }], { author: "user", label: "之后" });
      const kept = readdirSync(dir).filter((f) => f.startsWith("history.json.unreadable-"));
      expect(kept).toHaveLength(1);
      expect(onDisk(dir, kept[0]!)).toBe(body);
    });
  }
});
