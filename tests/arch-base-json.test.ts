import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { jsonFile, writeAtomic, writeAtomicSync } from "../src/server/base/json-file.ts";
import { keyedMutex } from "../src/server/base/mutex.ts";

/** src/server/base/json-file.ts 和 mutex.ts */

const dir = mkdtempSync(join(tmpdir(), "aicut-jsonfile-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const fresh = () => join(dir, `f${++n}`, "data.json");

const Prefs = z.object({ name: z.string().default("无名"), size: z.number().int().default(1), tags: z.array(z.string()).default([]) });
type Prefs = z.infer<typeof Prefs>;
const prefs = (path: string, extra: Partial<Parameters<typeof jsonFile<Prefs>>[0]> = {}) =>
  jsonFile<Prefs>({ path, schema: Prefs, fallback: () => Prefs.parse({}), ...extra });

describe("jsonFile", () => {
  it("没有文件时读到默认值；写了再读回来，目录自动建", async () => {
    const f = prefs(fresh());
    expect(await f.read()).toEqual({ name: "无名", size: 1, tags: [] });
    await f.write({ name: "甲", size: 2, tags: ["a"] });
    expect(await f.read()).toEqual({ name: "甲", size: 2, tags: ["a"] });
  });

  it("写之前校验，不合法的不写", async () => {
    const path = fresh();
    const f = prefs(path);
    await f.write({ name: "甲", size: 2, tags: [] });
    await expect(f.write({ name: "乙", size: 1.5, tags: [] })).rejects.toThrow();
    expect(JSON.parse(readFileSync(path, "utf8")).name).toBe("甲");
  });

  it("同时 update 都落地，不留临时文件", async () => {
    const path = fresh();
    const f = prefs(path);
    await Promise.all(Array.from({ length: 20 }, (_, i) => f.update((p) => ({ ...p, tags: [...p.tags, String(i)] }))));
    expect((await f.read()).tags).toHaveLength(20);
    expect(readdirSync(join(path, "..")).filter((x) => x.endsWith(".tmp"))).toEqual([]);
  });

  it("drop-fields：只丢不合法的字段，其余留着", async () => {
    const path = fresh();
    const f = prefs(path, { recover: "drop-fields" });
    await f.write({ name: "甲", size: 3, tags: [] });
    writeFileSync(path, JSON.stringify({ name: "甲", size: "很多", tags: ["x"] }));
    const r = await f.inspect();
    expect(r).toMatchObject({ value: { name: "甲", size: 1, tags: ["x"] }, repaired: true, damaged: false });
  });

  it("读不了的文件：读到默认值，下次写之前另存一份，不覆盖", async () => {
    const path = fresh();
    const f = prefs(path);
    await f.write({ name: "甲", size: 1, tags: [] });
    writeFileSync(path, "{ not json");
    expect((await f.inspect()).damaged).toBe(true);
    await f.update((p) => ({ ...p, name: "乙" }));
    const kept = readdirSync(join(path, "..")).filter((x) => x.startsWith("data.json.unreadable-"));
    expect(kept).toHaveLength(1);
    expect(readFileSync(join(path, "..", kept[0]!), "utf8")).toBe("{ not json");
    expect(JSON.parse(readFileSync(path, "utf8")).name).toBe("乙");
  });

  it("版本号：写进 schemaVersion，读时旧版本先迁移，读出来的数据不带它", async () => {
    const path = fresh();
    const f = prefs(path, { version: 2, migrate: (raw, from) => (from < 2 ? { ...(raw as object), name: `迁移自 v${from}` } : raw) });
    await f.write({ name: "甲", size: 1, tags: [] });
    expect(JSON.parse(readFileSync(path, "utf8")).schemaVersion).toBe(2);
    expect(await f.read()).toEqual({ name: "甲", size: 1, tags: [] });
    writeFileSync(path, JSON.stringify({ name: "老的", size: 5 }));
    expect(await f.read()).toMatchObject({ name: "迁移自 v0", size: 5 });
    writeFileSync(path, JSON.stringify({ schemaVersion: 1, name: "老的" }));
    expect((await f.read()).name).toBe("迁移自 v1");
  });

  it("更新版本写的文件照常读，但写之前留一份", async () => {
    const path = fresh();
    const f = prefs(path, { version: 1 });
    await f.write({ name: "甲", size: 1, tags: [] });
    writeFileSync(path, JSON.stringify({ schemaVersion: 9, name: "新版", size: 1, tags: [], future: true }));
    const r = await f.inspect();
    expect(r).toMatchObject({ value: { name: "新版" }, damaged: true });
    await f.update((p) => p);
    expect(readdirSync(join(path, "..")).some((x) => x.startsWith("data.json.unreadable-"))).toBe(true);
  });

  it("可以指定文件权限（存 Key 的文件 0600）", async () => {
    const path = fresh();
    await prefs(path, { mode: 0o600 }).write({ name: "甲", size: 1, tags: [] });
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("writeAtomic 失败时不留临时文件", async () => {
    const path = join(dir, "no-such-folder", "x.json");
    await expect(writeAtomic(path, "{}")).rejects.toThrow();
  });

  it("同一个文件同时写好几次：每次用自己的临时名，都写成，盘上是其中完整的一份，不留临时文件（以前有几处用固定的 .tmp，两次一起写会撞）", async () => {
    const path = join(dir, "together.json");
    const bodies = Array.from({ length: 8 }, (_, k) => JSON.stringify({ k, pad: "x".repeat(50_000) }));
    await Promise.all(bodies.map((b) => writeAtomic(path, b)));
    expect(bodies).toContain(readFileSync(path, "utf8"));
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("writeAtomicSync：写成；失败时不留临时文件", () => {
    const path = join(dir, "sync.json");
    writeAtomicSync(path, "{\"a\":1}");
    expect(readFileSync(path, "utf8")).toBe("{\"a\":1}");
    expect(() => writeAtomicSync(join(dir, "no-such-folder", "y.json"), "{}")).toThrow();
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
});

describe("keyedMutex", () => {
  it("同一个 key 一个一个来，不同 key 同时跑；出错不挡后面的", async () => {
    const lock = keyedMutex();
    const log: string[] = [];
    const step = (key: string, tag: string, fail = false) => lock(key, async () => {
      log.push(`${tag}+`);
      await new Promise((r) => setTimeout(r, 5));
      log.push(`${tag}-`);
      if (fail) throw new Error(tag);
      return tag;
    });
    const a1 = step("a", "a1", true);
    const a2 = step("a", "a2");
    const b1 = step("b", "b1");
    await expect(a1).rejects.toThrow("a1");
    expect(await a2).toBe("a2");
    expect(await b1).toBe("b1");
    expect(log.indexOf("a1-")).toBeLessThan(log.indexOf("a2+"));
    expect(log.indexOf("b1+")).toBeLessThan(log.indexOf("a1-"));
    await new Promise((r) => setTimeout(r, 0));
    expect(lock.busy("a")).toBe(false);
  });
});
