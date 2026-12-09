import { vi } from "vitest";
vi.hoisted(() => {
  process.env.AICUT_HOME = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/aicut-enhance-interrupt-${process.pid}`;
});

/** stand-ins for the processing: an effect that waits until let go; 统一人声 that does 2 of 3 recordings, then waits */
const work = vi.hoisted(() => ({ effects: 0, matches: 0, hold: true, release: [] as Array<() => void> }));
const waitHere = () => new Promise<void>((r) => { if (work.hold) work.release.push(r); else r(); });
vi.mock("../src/server/enhance/index.ts", async (original) => ({
  ...(await original<object>()),
  enhance: async () => { work.effects += 1; await waitHere(); return { clips: 1 }; },
}));
vi.mock("../src/server/enhance/voices.ts", async (original) => ({
  ...(await original<object>()),
  matchVoices: async (_s: unknown, _p: string, _i: unknown, _m: unknown, _r: unknown, parted: (parts: Array<{ id: string; label: string; status: string; progress: null }>) => void) => {
    work.matches += 1;
    const parts = ["c1", "c2", "c3"].map((id) => ({ id, label: `${id}.mp4`, status: "queued", progress: null }));
    parted(parts.map((p, k) => ({ ...p, status: k < 2 ? "done" : "running" })));
    await waitHere();
    return { recordings: [] };
  },
}));

import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { TaskRunner } from "../src/server/base/tasks/runner.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { defineEnhanceKind, startEffect, startMatchVoices } from "../src/server/enhance/tasks.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { callTool } from "../src/server/tools.ts";

/**
 * 画面声音增强、统一人声被打断：重启后说「上次没做完」，统一人声说清已经
 * 统一了几段、还差几段；不自己接着做；AI 读项目时知道效果还没生效；重试做完以后这句话就没了。
 */

const app = () => new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs(new TaskRunner({ dir: join(DATA_ROOT, "tasks") })));
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

afterAll(async () => { await rm(DATA_ROOT, { recursive: true, force: true }); });

describe("增强被打断", () => {
  it("重启后：效果说「还没生效」，统一人声说清 2 段已经统一、还差 1 段；不自己接着做；AI 知道；重试做完后不再提", async () => {
    const before = app();
    const p = await before.store.create("增强");
    const effect = startEffect(before, { projectId: p.id, clipId: "clip_1", effect: "background", params: { mode: "remove" } }, { author: "claude" });
    const match = startMatchVoices(before, { projectId: p.id, strength: 0.8 }, { author: "claude" });
    expect([effect.kind, match.kind]).toEqual(["enhance", "enhance"]);
    await tick();
    expect([work.effects, work.matches]).toEqual([1, 1]);

    // the app stops here; it starts again on the same data folder
    const after = app();
    defineEnhanceKind(after);
    expect(await after.jobs.runner.recover()).toBe(0);
    await tick();
    expect([work.effects, work.matches], "重启后没有自己接着做").toEqual([1, 1]);
    expect(after.jobs.runner.get(effect.id)).toMatchObject({ status: "interrupted", message: "上次没做完，效果还没生效，可以重试", label: "背景处理" });
    expect(after.jobs.runner.get(match.id)?.message).toBe("上次没做完：2 段已经统一，还差 1 段，现在前后音色不一样，可以重试");

    const read = async () => ((await callTool("get_project", { projectId: p.id }, { author: "claude", services: after } as never)) as { unfinishedEffects?: string[] }).unfinishedEffects ?? [];
    const notes = await read();
    expect(notes.join("\n")).toMatch(/「背景处理」（片段 clip_1）上次没做完.*还没生效/);
    expect(notes.join("\n")).toMatch(/「统一人声」上次没做完：2 段已经统一，还差 1 段/);

    work.hold = false;
    const again = after.jobs.runner.retry(effect.id);
    expect((await after.jobs.runner.wait(again.id, 5000)).status).toBe("done");
    expect((await read()).join("\n"), "做完以后不再提这个效果").not.toMatch(/背景处理/);
    expect((await read()).join("\n")).toMatch(/统一人声/);
  });
});
