import { vi } from "vitest";
// every parse of a project file, counted
const parses = vi.hoisted(() => ({ count: 0 }));
vi.mock("../src/server/store-files.ts", async (original) => {
  const real = await original<typeof import("../src/server/store-files.ts")>();
  return { ...real, parseProject: (...args: Parameters<typeof real.parseProject>) => { parses.count++; return real.parseProject(...args); } };
});

import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ProjectStore } from "../src/server/store.ts";

/**
 * 项目列表（首页、AI 的 list_projects、生成记录、包装台都在调）：以前每次都把全部 project.json 读一遍、解析一遍
 * （140 个项目、14 MB）。现在每个项目的摘要按文件的大小和修改时间留着，文件变了才重新解析。
 */

let root: string;
beforeAll(async () => { root = await mkdtemp(join(tmpdir(), "aicut-store-list-")); });
afterAll(() => rm(root, { recursive: true, force: true }));

describe("项目列表的摘要缓存", () => {
  it("没变的项目第二次不再解析；改了的只解析它；新的、删的、别处改的都跟得上", async () => {
    const s = new ProjectStore(join(root, "a"));
    const [a, b, c] = [await s.create("一"), await s.create("二"), await s.create("三")];
    parses.count = 0;
    expect((await s.list()).map((x) => x.name).sort()).toEqual(["一", "三", "二"]);
    const first = parses.count;
    expect(first).toBeLessThanOrEqual(3);

    parses.count = 0;
    await s.list();
    expect(parses.count, "都没变：一个都不解析").toBe(0);

    await s.edit(b.id, [{ type: "rename", name: "二改" }], { author: "user", label: "改名" });
    parses.count = 0;
    const after = await s.list();
    expect(parses.count, "只解析改了的那个").toBe(1);
    expect(after.find((x) => x.id === b.id)?.name).toBe("二改");
    expect(after[0]!.id, "最近改的在最前").toBe(b.id);

    // another program changed the file (a sync, a restore): picked up by its size and time
    const file = join(s.projectDir(c.id), "project.json");
    const raw = JSON.parse(readFileSync(file, "utf8")) as { name: string; updatedAt: string };
    writeFileSync(file, JSON.stringify({ ...raw, name: "三（别处改的）", updatedAt: new Date(Date.now() + 1000).toISOString() }));
    expect((await s.list()).find((x) => x.id === c.id)?.name).toBe("三（别处改的）");

    await s.remove(a.id);
    const d = await s.create("四");
    const now = await s.list();
    expect(now.map((x) => x.id)).not.toContain(a.id);
    expect(now.map((x) => x.id)).toContain(d.id);
  });
});
