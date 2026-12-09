import { vi } from "vitest";
// a save that can be held (a write in progress)
const saves = vi.hoisted(() => ({ hold: null as Promise<void> | null }));
vi.mock("../src/server/store-files.ts", async (original) => {
  const real = await original<typeof import("../src/server/store-files.ts")>();
  return { ...real, saveProject: async (...args: Parameters<typeof real.saveProject>) => { if (saves.hold) await saves.hold; return real.saveProject(...args); } };
});

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ProjectStore } from "../src/server/store.ts";

/**
 * 打开过的项目以前永远留在内存里（连同撤销记录）。现在长时间没用的放掉：有任务、有窗口在看、正在写盘的不放；
 * 放掉以后再用照常从盘上读回来，能接着改、接着撤销。
 */

let root: string;
beforeAll(async () => { root = await mkdtemp(join(tmpdir(), "aicut-store-release-")); });
afterAll(() => rm(root, { recursive: true, force: true }));

describe("长时间不用的项目放出内存", () => {
  it("没用够久的、调用方说还在用的、正在写盘的都不放；其余放掉；再用时从盘上读回来、能撤销", async () => {
    const s = new ProjectStore(join(root, "a"));
    const [a, b, c] = [await s.create("一"), await s.create("二"), await s.create("三")];
    await s.edit(a.id, [{ type: "rename", name: "一改" }], { author: "user", label: "改名" });
    expect(s.releaseIdle(60_000, () => false), "刚用过的不放").toEqual([]);

    // c is being written right now
    let let_go!: () => void;
    saves.hold = new Promise<void>((r) => { let_go = r; });
    const writing = s.edit(c.id, [{ type: "rename", name: "三改" }], { author: "user", label: "改名" });
    await new Promise((r) => setTimeout(r, 20));
    expect(s.releaseIdle(0, (id) => id === b.id).sort()).toEqual([a.id]);
    expect(s.isLoaded(b.id), "调用方说还在用（有任务、有窗口）").toBe(true);
    expect(s.isLoaded(c.id), "正在写盘").toBe(true);
    saves.hold = null;
    let_go();
    await writing;
    expect(s.releaseIdle(0, () => false).sort()).toEqual([b.id, c.id].sort());

    // read back from disk on the next use: the change is there, it can be undone
    expect((await s.get(a.id)).name).toBe("一改");
    expect(s.isLoaded(a.id)).toBe(true);
    await s.undo(a.id);
    expect((await s.get(a.id)).name).toBe("一");
    expect((await s.get(c.id)).name).toBe("三改");
  });
});
