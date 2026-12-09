import { vi } from "vitest";
vi.hoisted(() => {
  process.env.AICUT_HOME = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/aicut-export-interrupt-${process.pid}`;
});

/** the draft writer: a stand-in that waits until let go (no 剪映 folder is touched) */
const drafts = vi.hoisted(() => ({ calls: 0, hold: true, release: [] as Array<() => void> }));
vi.mock("../src/jianying/draft.ts", async (original) => ({
  ...(await original<object>()),
  exportDraft: async () => {
    drafts.calls += 1;
    if (drafts.hold) await new Promise<void>((r) => drafts.release.push(r));
    return { folder: "/tmp/stand-in-draft", draftId: "D", name: "草稿", registered: true, updated: false, notes: [] };
  },
}));

import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { TaskRunner } from "../src/server/base/tasks/runner.ts";
import { INTERRUPTED_TEXT } from "../src/server/base/tasks/types.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { addRenderWay, defineDraftKind, defineRenderKind, jianyingJob, startRender } from "../src/server/exports.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";

/**
 * 导出成片存盘：导到一半应用关了，重启后这个导出说「上次没做完，可以重试」，种类仍是
 * render（页面认的）；不自己重导；重试再导一次。这里用一种替身导出方式，不起 FFmpeg（真渲染的半截文件见 render-part.test.ts）。
 */

const TASKS = join(DATA_ROOT, "tasks");
const app = () => new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs(new TaskRunner({ dir: TASKS })));
const runs: string[] = [];
let hold = true;
addRenderWay("test-stand-in", async (services, input, report, signal, exporting) => {
  runs.push(input.projectId);
  exporting((await services.store.get(input.projectId)).version);
  report(0.5, "正在合成");
  if (hold) await new Promise<void>((_, no) => signal.addEventListener("abort", () => no(new Error("已停止"))));
  return { path: "/tmp/stand-in.mp4" };
});

afterAll(async () => { await rm(DATA_ROOT, { recursive: true, force: true }); });

describe("导出被打断", () => {
  it("重启后是「上次没做完，可以重试」、种类是 render、不自己重导；重试再导一次", async () => {
    const before = app();
    const p = await before.store.create("导出");
    const job = startRender(before, "导出成片", { projectId: p.id, quality: "final", way: "test-stand-in" }, `${p.id}:test`);
    expect(job.kind).toBe("render");
    await new Promise((r) => setTimeout(r, 20));
    expect(runs).toEqual([p.id]);

    // the app stops mid-export and starts again on the same data folder
    const after = app();
    defineRenderKind(after);
    expect(await after.jobs.runner.recover()).toBe(0);
    expect(after.jobs.runner.get(job.id)).toMatchObject({ kind: "render", status: "interrupted", message: INTERRUPTED_TEXT, canRetry: true });
    // the old page shape too: an export that ended with that sentence
    expect(after.jobs.get(job.id)).toMatchObject({ kind: "render", status: "error", message: INTERRUPTED_TEXT });
    await new Promise((r) => setTimeout(r, 20));
    expect(runs, "重启后没有自己重导").toEqual([p.id]);

    // edited after the restart: the retry exports the project as it is now, and says which version
    const edited = await after.store.edit(p.id, [{ type: "rename", name: "重启后改过" }], { author: "user", label: "改名" });
    hold = false;
    const again = after.jobs.runner.retry(job.id);
    const done = await after.jobs.runner.wait(again.id, 5000);
    expect(done.status).toBe("done");
    expect(done.label).toBe(`导出成片 · 第 ${edited.project.version} 版`);
    expect(runs).toEqual([p.id, p.id]);
  });

  it("导出剪映草稿也一样：重启后「上次没做完，可以重试」、种类是 jianying-export、不自己重导；重试再导一次", async () => {
    const before = app();
    const p = await before.store.create("草稿");
    const job = jianyingJob(before, p.id);
    expect(job.kind).toBe("jianying-export");
    expect(jianyingJob(before, p.id).id, "正在导的再要一次给回同一个").toBe(job.id);
    await new Promise((r) => setTimeout(r, 20));
    expect(drafts.calls).toBe(1);

    const after = app();
    defineDraftKind(after);
    expect(await after.jobs.runner.recover()).toBe(0);
    expect(after.jobs.runner.get(job.id)).toMatchObject({ kind: "jianying-export", status: "interrupted", message: INTERRUPTED_TEXT, canRetry: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(drafts.calls, "重启后没有自己重导").toBe(1);

    drafts.hold = false;
    const again = after.jobs.runner.retry(job.id);
    expect((await after.jobs.runner.wait(again.id, 5000)).status).toBe("done");
    expect(drafts.calls).toBe(2);
  });

  it("同一个导出还在做时再要一次，给回同一个任务", async () => {
    hold = true;
    const s = app();
    const p = await s.store.create("再要一次");
    const a = startRender(s, "导出成片", { projectId: p.id, quality: "final", way: "test-stand-in" }, `${p.id}:same`);
    const b = startRender(s, "导出成片", { projectId: p.id, quality: "final", way: "test-stand-in" }, `${p.id}:same`);
    expect(b.id).toBe(a.id);
    s.jobs.cancel(a.id);
  });
});
