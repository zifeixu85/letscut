import { vi } from "vitest";
// app data in a temp dir of its own (set before any module reads it)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-canvas-tasks-test-${process.pid}`;
});

import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { INTERRUPTED, readCanvas, type CanvasItem } from "../src/core/canvas/model.ts";
import { TaskRunner } from "../src/server/base/tasks/runner.ts";
import { INTERRUPTED_TEXT } from "../src/server/base/tasks/types.ts";
import { recoverCanvas, startCanvasGeneration, stopGroup } from "../src/server/canvas/generate.ts";
import { defineCanvasTasks, groupRef, type CanvasGenDeps } from "../src/server/canvas/tasks.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";

vi.setConfig({ testTimeout: 30_000 });

/**
 * 画布生成在任务运行器上：重启以后怎样、停下以后怎样、重试。
 * 「重启」= 同一个数据目录新建一个运行器和 Services，定义画布的任务，recover()。
 */

const TASKS = join(DATA_ROOT, "tasks");
const PROJECTS = join(DATA_ROOT, "projects");
const AT = "2026-11-13T10:00:00.000Z";
const never = new Promise<never>(() => {});

/** an app run: its own runner on the shared folders, the canvas kinds defined (as registerCanvasRoutes does) */
function boot(deps: CanvasGenDeps): { services: Services; runner: TaskRunner } {
  const runner = new TaskRunner({ dir: TASKS });
  const services = new Services(new ProjectStore(PROJECTS), new Jobs(runner));
  defineCanvasTasks(services, deps);
  return { services, runner };
}

const card = (id: string, over: Partial<CanvasItem> = {}): CanvasItem => ({ id, kind: "text", x: 0, y: 0, w: 240, h: 88, text: "冰比水轻", from: [], by: "user", at: AT, ...over });
const canvasOf = async (s: Services, pid: string) => readCanvas((await s.store.get(pid)).canvas);
const until = async (ok: () => Promise<boolean> | boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!(await ok())) { if (Date.now() > end) throw new Error("等太久了"); await new Promise((r) => setTimeout(r, 20)); }
};

/** the runner writes to disk in the background: a restart reads what is there, so wait until the task is kept as running */
const keptRunning = async (groupId: string): Promise<boolean> => {
  const files = await readdir(TASKS).catch(() => [] as string[]);
  const texts = await Promise.all(files.map((f) => readFile(join(TASKS, f), "utf8").catch(() => "")));
  return texts.some((t) => t.includes(groupRef(groupId)) && /"status":\s*"running"/.test(t));
};

beforeAll(async () => { await mkdir(DATA_ROOT, { recursive: true }); });
afterAll(async () => { await rm(DATA_ROOT, { recursive: true, force: true, maxRetries: 5 }); });

describe("重启以后", () => {
  it("写文本做到一半关了应用：不打开画布，任务和卡都是「上次没做完，可以重试」；重试照原样再写一次", async () => {
    const before = boot({ writeText: () => never });
    const p = await before.services.store.create("重启");
    await before.services.store.edit(p.id, [{ type: "editCanvas", put: [card("t1")] }], { author: "user", label: "画布" });
    const { group, items } = await startCanvasGeneration(before.services, p.id, { kind: "text", refs: ["t1"], prompt: "写一句", count: 1, aspect: "16:9", seconds: 6, anchors: [] } as never);
    expect((await canvasOf(before.services, p.id)).items[items[0]!]?.pending).toBe(group);
    await until(() => keptRunning(group));

    // the app restarts: a new runner on the same folders; nobody opens the canvas
    const after = boot({ writeText: async (_p, _i, count) => Array.from({ length: count }, () => "冰里有空格子") });
    await after.runner.recover();
    const task = after.runner.list(p.id).find((t) => t.ref === groupRef(group))!;
    expect(task).toMatchObject({ kind: "canvas.text", status: "interrupted", message: INTERRUPTED_TEXT, canRetry: true });
    await until(async () => !(await canvasOf(after.services, p.id)).items[items[0]!]?.pending);
    expect((await canvasOf(after.services, p.id)).items[items[0]!]).toMatchObject({ error: INTERRUPTED });
    expect(INTERRUPTED).toBe(INTERRUPTED_TEXT);

    // retry: the same card spins again and gets its text; the error goes away
    const again = after.runner.retry(task.id);
    await after.runner.wait(again.id);
    expect((await canvasOf(after.services, p.id)).items[items[0]!]).toMatchObject({ text: "冰里有空格子" });
    expect((await canvasOf(after.services, p.id)).items[items[0]!]?.error).toBeUndefined();
    expect((await canvasOf(after.services, p.id)).items[items[0]!]?.pending).toBeUndefined();
  });

  it("代码视频做到一半关了应用：同样标出来；还在做的另一组不碰", async () => {
    const before = boot({ renderCode: () => never });
    const p = await before.services.store.create("重启代码");
    const a = await startCanvasGeneration(before.services, p.id, { kind: "code", refs: [], prompt: "格子", count: 1, aspect: "16:9", seconds: 6, anchors: [] } as never);
    await until(() => keptRunning(a.group));
    const after = boot({ renderCode: () => never });
    await after.runner.recover();
    await until(async () => (await canvasOf(after.services, p.id)).items[a.items[0]!]?.error === INTERRUPTED);
    // a group started after the restart keeps spinning
    const b = await startCanvasGeneration(after.services, p.id, { kind: "code", refs: [], prompt: "格子二", count: 1, aspect: "16:9", seconds: 6, anchors: [] } as never);
    expect(await recoverCanvas(after.services, p.id)).toBe(0);
    expect((await canvasOf(after.services, p.id)).items[b.items[0]!]?.pending).toBe(b.group);
    expect(stopGroup(after.services, p.id, b.group)).toBe(true);
  });
});

describe("停下以后", () => {
  it("停下：卡写「已停止」，任务是已取消，能重试", async () => {
    const { services, runner } = boot({ renderCode: (_s, _spec, signal) => new Promise((_, no) => { if (signal.aborted) no(new Error("aborted")); signal.addEventListener("abort", () => no(new Error("aborted"))); }) });
    const p = await services.store.create("停下");
    const { group, items, done } = await startCanvasGeneration(services, p.id, { kind: "code", refs: [], prompt: "格子", count: 1, aspect: "16:9", seconds: 6, anchors: [] } as never);
    await until(() => runner.list(p.id).some((t) => t.ref === groupRef(group) && t.status === "running"));
    expect(stopGroup(services, p.id, group)).toBe(true);
    await done;
    expect(runner.list(p.id).find((t) => t.ref === groupRef(group))).toMatchObject({ status: "cancelled", canRetry: true });
    expect((await canvasOf(services, p.id)).items[items[0]!]).toMatchObject({ error: "已停止" });
  });
});

describe("打开画布时的兜底", () => {
  it("还在转圈却没有任务的卡（迁到运行器以前留下的）：写「上次没做完，可以重试」", async () => {
    const { services } = boot({});
    const p = await services.store.create("旧卡");
    await services.store.edit(p.id, [{ type: "editCanvas", put: [card("old", { kind: "code", pending: "g_old", group: "g_old", text: undefined })], groups: [{ id: "g_old", kind: "code", n: 1, prompt: "旧的", count: 1, from: [], anchors: [], at: AT }] }], { author: "user", label: "画布" });
    expect(await recoverCanvas(services, p.id)).toBe(1);
    expect((await canvasOf(services, p.id)).items.old).toMatchObject({ error: INTERRUPTED });
    expect(await recoverCanvas(services, p.id)).toBe(0);
  });

  it("任务做完了却写不回卡（项目正忙）：打日志、任务以出错结束；打开画布时把原因写上去", async () => {
    const { services, runner } = boot({ writeText: async () => { throw new Error("AI 没回"); } });
    const p = await services.store.create("写不回");
    const edit = services.store.edit.bind(services.store);
    let refuse = 1;
    const spy = vi.spyOn(services.store, "edit").mockImplementation(async (id, ops, meta) => {
      if (JSON.stringify(ops).includes("AI 没回") && refuse > 0) { refuse--; throw new Error("项目正忙"); }
      return edit(id, ops, meta);
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { group, items, done } = await startCanvasGeneration(services, p.id, { kind: "text", refs: [], prompt: "写", count: 1, aspect: "16:9", seconds: 6, anchors: [] } as never);
      await done;
      expect(logged.mock.calls.some((c) => String(c[0]).includes("没能写上「AI 没回」"))).toBe(true);
      expect(runner.list(p.id).find((t) => t.ref === groupRef(group))).toMatchObject({ status: "error" });
      expect((await canvasOf(services, p.id)).items[items[0]!]?.pending).toBe(group);
      expect(await recoverCanvas(services, p.id)).toBe(1);
      expect((await canvasOf(services, p.id)).items[items[0]!]).toMatchObject({ error: "项目正忙" });
    } finally {
      spy.mockRestore();
      logged.mockRestore();
    }
  });
});
