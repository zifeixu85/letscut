import { vi } from "vitest";
vi.hoisted(() => {
  process.env.AICUT_HOME = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/aicut-transcribe-interrupt-${process.pid}`;
});

/** the recognizer: answers per file, or holds a file until released; records every call and how many run at once */
const asr = vi.hoisted(() => ({
  calls: [] as string[],
  now: 0,
  most: 0,
  hold: new Set<string>(),
  release: new Map<string, () => void>(),
}));
vi.mock("../src/server/asr.ts", async (original) => ({
  ...(await original<object>()),
  asrAvailable: () => ({ ok: true }),
  transcribe: async (asset: { id: string }) => {
    asr.calls.push(asset.id);
    asr.now += 1;
    asr.most = Math.max(asr.most, asr.now);
    try {
      if (asr.hold.has(asset.id)) await new Promise<void>((r) => asr.release.set(asset.id, r));
      return [{ text: `说了${asset.id}`, start: 0, end: 500_000 }];
    } finally {
      asr.now -= 1;
    }
  },
}));
// the proofreading that follows recognition asks for the local AI: none here (no process is started)
vi.mock("../src/server/runtimes.ts", async (original) => ({ ...(await original<object>()), probeRuntime: async () => { throw new Error("测试里没有本机 AI"); } }));

import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { transcriptState } from "../src/core/transcript-state.ts";
import type { Asset } from "../src/core/model.ts";
import { TaskRunner } from "../src/server/base/tasks/runner.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { callTool } from "../src/server/tools.ts";

/**
 * 口播识别到一半应用关了：重启后这个文件是「上次没识别完」，不是「没有声音」；
 * 不自己接着跑；重试只识别没识别完的；同一时间只识别一个。
 */

const TASKS = join(DATA_ROOT, "tasks");
const video = (id: string): Asset => ({ id, kind: "video", name: `${id}.mp4`, path: `/tmp/${id}.mp4`, duration: 2_000_000, width: 640, height: 360, fps: 30, hasAudio: true, role: "footage", tags: [] });
const app = () => { const store = new ProjectStore(join(DATA_ROOT, "projects")); return new Services(store, new Jobs(new TaskRunner({ dir: TASKS }))); };
const until = async (ok: () => boolean | Promise<boolean>, what: string) => {
  for (let k = 0; k < 400; k++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error(`等不到：${what}`);
};

afterAll(async () => { await rm(DATA_ROOT, { recursive: true, force: true }); });

describe("口播识别被打断", () => {
  it("退出后：做完的是 done，没做完的是 interrupted（不是 none）；排队的也不自己跑；重试只识别没做完的", async () => {
    const before = app();
    const p = await before.store.create("采访");
    await before.store.edit(p.id, [{ type: "addAssets", assets: [video("a1"), video("a2"), video("a3"), { ...video("mute"), hasAudio: false }] }], { author: "user", label: "导入" });
    asr.hold.add("a2");
    const first = before.transcribeAssets(p.id, ["a1", "a2"]);
    // a second import waits in line behind it (one recognizer at a time)
    const second = before.transcribeAssets(p.id, ["a3"]);
    await until(() => asr.release.has("a2"), "a2 开始识别");
    expect(before.jobs.runner.get(second.id)?.status).toBe("queued");
    expect((await before.store.get(p.id)).assets.find((a) => a.id === "a1")?.words?.length).toBe(1);

    // the app stops here (a2 still being recognized, a3 waiting); it starts again on the same data folder
    const callsBefore = asr.calls.length;
    const after = app();
    expect(await after.jobs.runner.recover()).toBe(0);
    const tasks = after.jobs.runner.list(p.id);
    expect(tasks.find((t) => t.id === first.id)).toMatchObject({ status: "interrupted", message: "上次没做完", messageMsg: { key: "task.interrupted" } });
    expect(tasks.find((t) => t.id === second.id)?.status, "排队的也不自己跑").toBe("interrupted");
    await new Promise((r) => setTimeout(r, 50));
    expect(asr.calls.length, "重启后什么都没开始识别").toBe(callsBefore);

    const now = await after.store.get(p.id);
    const state = (id: string) => transcriptState(now.assets.find((a) => a.id === id)!, tasks);
    expect(state("a1")).toBe("done");
    expect(state("a2")).toBe("interrupted");
    expect(state("a3")).toBe("interrupted");
    expect(state("mute")).toBe("none");

    // the AI is told, not left to think the file has no sound
    const project = (await callTool("get_project", { projectId: p.id }, { author: "claude", services: after } as never)) as { transcriptNotes?: string[] };
    expect(project.transcriptNotes?.join("\n")).toMatch(/a2\.mp4.*上次没做完/);
    expect(project.transcriptNotes?.join("\n")).not.toMatch(/a1\.mp4/);

    // retry: only the file not finished then
    asr.hold.clear();
    const again = after.jobs.runner.retry(first.id);
    const done = await after.jobs.runner.wait(again.id, 10_000);
    expect(done.status).toBe("done");
    expect(asr.calls.slice(callsBefore)).toEqual(["a2"]);
    expect((await after.store.get(p.id)).assets.find((a) => a.id === "a2")?.words?.length).toBe(1);
    expect(transcriptState((await after.store.get(p.id)).assets.find((a) => a.id === "a2")!, after.jobs.runner.list(p.id))).toBe("done");
  });

  it("同一时间只识别一个文件，几次导入排队；正在识别的文件再要一次给回同一个任务", async () => {
    const s = app();
    const p = await s.store.create("两段");
    await s.store.edit(p.id, [{ type: "addAssets", assets: [video("b1"), video("b2"), video("b3")] }], { author: "user", label: "导入" });
    // (the first test left its pre-restart recognition hanging: count from here)
    asr.now = 0;
    asr.most = 0;
    asr.hold.add("b1");
    const one = s.transcribeAssets(p.id, ["b1"]);
    const two = s.transcribeAssets(p.id, ["b2", "b3"]);
    await until(() => asr.release.has("b1"), "b1 开始识别");
    await new Promise((r) => setTimeout(r, 50));
    expect(s.jobs.runner.get(two.id)?.status).toBe("queued");
    // the same file asked again while it is being recognized: the same job comes back
    expect(s.transcribeAssets(p.id, ["b1"]).id).toBe(one.id);
    asr.release.get("b1")!();
    await s.jobs.runner.wait(two.id, 10_000);
    expect(asr.most).toBe(1);
    expect(transcriptState((await s.store.get(p.id)).assets.find((a) => a.id === "b3")!, s.jobs.runner.list(p.id))).toBe("done");
  });
});
