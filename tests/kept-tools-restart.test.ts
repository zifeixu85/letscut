import { vi } from "vitest";
// app data and a built page of its own (the renderer needs the page to exist), set before any module reads them
const temp = vi.hoisted(() => {
  const root = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/aicut-kept-tools-${process.pid}`;
  process.env.AICUT_HOME = `${root}/data`;
  process.env.AICUT_WEB_DIST = `${root}/web`;
  return { root };
});
// the renderer (Electron) never finishes: the task is cut off in the middle of its render
vi.mock("../src/server/process.ts", async (original) => {
  const real = await original<typeof import("../src/server/process.ts")>();
  return { ...real, run: (cmd: string, ...rest: Parameters<typeof real.run> extends [string, ...infer R] ? R : never) => (cmd.includes("Electron") ? new Promise(() => {}) : real.run(cmd, ...rest)) };
});

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TaskRunner } from "../src/server/base/tasks/runner.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { callTool } from "../src/server/tools.ts";
import "../src/server/audio-gen.ts";
import "../src/server/graphics.ts";

/**
 * AI 生成的配乐、音效和动态图形存盘（base/tasks/kept.ts）：渲染到一半关掉服务端，重启后任务是「上次没做完」、
 * 不自己再渲染，点重试用原来的程序再渲染一次。以前走 jobs.start，不存盘，重启后什么都不说。
 */

const TASKS = join(DATA_ROOT, "tasks");
const PROJECTS = join(DATA_ROOT, "projects");
beforeAll(() => {
  mkdirSync(join(temp.root, "web"), { recursive: true });
  writeFileSync(join(temp.root, "web", "index.html"), "<!doctype html>");
});
afterAll(() => rmSync(temp.root, { recursive: true, force: true }));

const until = async (ok: () => boolean, ms = 10_000) => {
  const t0 = Date.now();
  while (!ok()) { if (Date.now() - t0 > ms) throw new Error("等不到"); await new Promise((r) => setTimeout(r, 20)); }
};
const servicesOn = () => new Services(new ProjectStore(PROJECTS), new Jobs(new TaskRunner({ dir: TASKS })));

describe("配乐、音效、动态图形：渲染到一半关服务端", () => {
  it("重启后两个任务都是上次没做完、带着原来的程序和是谁要的；不自己再渲染；重试重新渲染", async () => {
    const before = servicesOn();
    const pid = (await before.store.create("中途关掉")).id;
    const ctx = { author: "codex" as const, turnId: "turn_1", services: before };
    // the server is stopped mid-task below, so both calls end in an error: caught here, or it surfaces as an unhandled rejection
    void callTool("create_audio", { projectId: pid, kind: "music", label: "片头", code: "const s = new Tone.Synth().toDestination(); s.triggerAttackRelease('C4', 1);", duration: 4 }, ctx).catch(() => undefined);
    void callTool("create_motion_graphic", { projectId: pid, html: "<div style='color:white'>标题标题标题</div>", start: 0, duration: 2, label: "标题" }, ctx).catch(() => undefined);
    const kinds = () => before.jobs.runner.list(pid).filter((t) => t.status === "running").map((t) => t.kind).sort();
    await until(() => kinds().join() === "audio,graphic");
    const [audio, graphic] = ["audio", "graphic"].map((k) => before.jobs.runner.list(pid).find((t) => t.kind === k)!);
    await before.jobs.runner.stop(100);

    const after = servicesOn();
    await after.jobs.runner.recover();
    for (const t of [audio!, graphic!]) expect(after.jobs.runner.get(t.id)).toMatchObject({ status: "interrupted", canRetry: true, messageMsg: { key: "task.interrupted" } });
    expect(after.jobs.runner.list(pid).filter((t) => t.status === "running"), "没有自己再渲染").toEqual([]);

    const again = after.jobs.runner.retry(audio!.id);
    await until(() => after.jobs.runner.get(again.id)?.status === "running");
    expect(after.jobs.runner.get(again.id)).toMatchObject({ kind: "audio", label: "生成配乐：片头" });
    await after.jobs.runner.stop(100);
  });
});
