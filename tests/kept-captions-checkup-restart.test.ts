import { vi } from "vitest";
// app data of its own, set before any module reads it
const temp = vi.hoisted(() => {
  const root = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/aicut-kept-captions-${process.pid}`;
  process.env.AICUT_HOME = `${root}/data`;
  return { root };
});
// the local AI and the on-screen text measure never answer: each task is cut off in the middle of its work
vi.mock("../src/server/structured.ts", async (original) => ({ ...(await original<typeof import("../src/server/structured.ts")>()), runStructured: () => new Promise(() => {}) }));
vi.mock("../src/server/checkup/onscreen.ts", async (original) => ({ ...(await original<typeof import("../src/server/checkup/onscreen.ts")>()), onscreenText: () => new Promise(() => {}) }));

import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { US } from "../src/core/model.ts";
import { TaskRunner } from "../src/server/base/tasks/runner.ts";
import { pickKeywordsJob, recommendCaptionsJob, translateCaptionsJob } from "../src/server/captions-ai.ts";
import { checkupJob } from "../src/server/checkup/index.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";

/**
 * 字幕翻译、挑重点词、推荐字幕模板、出片体检存盘（base/tasks/kept.ts）：做到一半关掉服务端，重启后都是「上次没做完」、
 * 不自己再做，点重试用原来的输入再做。以前走 jobs.start，不存盘，重启后什么都不说。
 */

afterAll(() => rmSync(temp.root, { recursive: true, force: true }));
const servicesOn = () => new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs(new TaskRunner({ dir: join(DATA_ROOT, "tasks") })));
const until = async (ok: () => boolean, ms = 10_000) => {
  const t0 = Date.now();
  while (!ok()) { if (Date.now() - t0 > ms) throw new Error("等不到"); await new Promise((r) => setTimeout(r, 20)); }
};

describe("字幕的 AI 活和出片体检：做到一半关服务端", () => {
  it("重启后四个任务都是上次没做完、不自己再做；重试翻译用原来的语言", async () => {
    const before = servicesOn();
    const pid = (await before.store.create("中途关掉")).id;
    await before.store.edit(pid, [{ type: "addClip", trackKind: "caption", clip: { id: "cap1", start: 0, duration: 2 * US, text: "第一句" } }], { author: "user", label: "字幕" });
    const jobs = [translateCaptionsJob(before, pid, "en"), pickKeywordsJob(before, pid), recommendCaptionsJob(before, pid), await checkupJob(before, pid)];
    await until(() => jobs.every((j) => before.jobs.runner.get(j.id)?.status === "running"));
    await before.jobs.runner.stop(100);

    const after = servicesOn();
    await after.jobs.runner.recover();
    for (const j of jobs) expect(after.jobs.runner.get(j.id), j.label).toMatchObject({ status: "interrupted", canRetry: true });
    expect(after.jobs.runner.list(pid).filter((t) => t.status === "running"), "没有自己再做").toEqual([]);

    const again = after.jobs.runner.retry(jobs[0]!.id);
    await until(() => after.jobs.runner.get(again.id)?.status === "running");
    expect(after.jobs.runner.get(again.id)).toMatchObject({ kind: "translate", label: "翻译字幕：英语" });
    await after.jobs.runner.stop(100);
  });
});
