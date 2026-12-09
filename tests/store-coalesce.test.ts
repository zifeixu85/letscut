import { vi } from "vitest";
// every save of a project's files, counted; told to, the next one fails (a full disk)
const saves = vi.hoisted(() => ({ count: 0, failNext: 0, slowMs: 0 }));
vi.mock("../src/server/store-files.ts", async (original) => {
  const real = await original<typeof import("../src/server/store-files.ts")>();
  return {
    ...real,
    saveProject: async (...args: Parameters<typeof real.saveProject>) => {
      saves.count++;
      if (saves.slowMs) await new Promise((r) => setTimeout(r, saves.slowMs));
      if (saves.failNext > 0) { saves.failNext--; throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" }); }
      return real.saveProject(...args);
    },
  };
});

import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ProjectStore } from "../src/server/store.ts";

/**
 * 连续写入合并成一次落盘（server-base.md 10.3）：一个写正在进行时，后面来的编辑只记一笔，这次写完把
 * 最新的状态再写一次；中间的状态不落盘。每一笔编辑仍要等「包含它的那一次」写完才算成功；那一次写失败，这一批和排在
 * 后面的编辑一起退回到上次写成的样子、报错。后台任务写进度时，最大那个项目原来每次进度都要整份写 72 MB。
 */

let root: string;
beforeAll(async () => { root = await mkdtemp(join(tmpdir(), "aicut-store-coalesce-")); });
afterAll(() => rm(root, { recursive: true, force: true }));

const disk = (s: ProjectStore, id: string) => JSON.parse(readFileSync(join(s.projectDir(id), "project.json"), "utf8")) as { name: string; version: number };

describe("连续写入合并", () => {
  it("20 笔编辑一起来：落盘不超过 3 次（原来 20 次），每笔都在包含它的那次写完后才算成功，盘上是最后的样子", async () => {
    const s = new ProjectStore(join(root, "a"));
    const p = await s.create("合并");
    saves.count = 0;
    saves.slowMs = 30;
    const seen: Array<{ wanted: number; onDisk: number }> = [];
    await Promise.all(Array.from({ length: 20 }, (_, k) =>
      s.edit(p.id, [{ type: "rename", name: `第${k}笔` }], { author: "user", label: "进度", merge: "job" }).then((r) => {
        seen.push({ wanted: r.project.version, onDisk: disk(s, p.id).version });
      })));
    saves.slowMs = 0;
    expect(saves.count).toBeLessThanOrEqual(3);
    for (const x of seen) expect(x.onDisk, "成功时盘上已经有它").toBeGreaterThanOrEqual(x.wanted);
    expect(disk(s, p.id).name).toBe((await s.get(p.id)).name);
    expect((await s.history(p.id)).undo, "同一个进度键：一步撤销").toHaveLength(1);
    await s.undo(p.id);
    expect((await s.get(p.id)).name).toBe("合并");
  });

  it("那次写失败：这一批和排在后面的都退回上次写成的样子、报「保存失败」；之后的编辑照常", async () => {
    const s = new ProjectStore(join(root, "b"));
    const p = await s.create("失败");
    await s.edit(p.id, [{ type: "rename", name: "写成的" }], { author: "user", label: "改名" });
    saves.slowMs = 30;
    saves.failNext = 1;
    const results = await Promise.allSettled(Array.from({ length: 5 }, (_, k) => s.edit(p.id, [{ type: "rename", name: `没写成${k}` }], { author: "user", label: "改名" })));
    saves.slowMs = 0;
    const failed = results.filter((r) => r.status === "rejected");
    expect(failed.length).toBeGreaterThanOrEqual(1);
    for (const r of failed) expect(String((r as PromiseRejectedResult).reason)).toMatch(/保存失败，修改未生效：磁盘空间不够了/);
    // whatever was confirmed is on disk, and memory is what is on disk
    expect((await s.get(p.id)).name).toBe(disk(s, p.id).name);
    const ok = results.filter((r) => r.status === "fulfilled") as Array<PromiseFulfilledResult<{ project: { name: string } }>>;
    if (ok.length) expect(disk(s, p.id).name).toBe(ok.at(-1)!.value.project.name);
    else expect(disk(s, p.id).name).toBe("写成的");
    await s.edit(p.id, [{ type: "rename", name: "之后" }], { author: "user", label: "改名" });
    expect(disk(s, p.id).name).toBe("之后");
  });
});
