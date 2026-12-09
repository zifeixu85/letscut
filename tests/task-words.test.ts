import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { AppError } from "../src/server/base/app-error.ts";
import { TaskRunner } from "../src/server/base/tasks/runner.ts";
import { setLangPref } from "../src/server/base/words.ts";
import { Jobs } from "../src/server/jobs.ts";

/**
 * 任务存词条（docs/requests/app-error.md 第二节）：任务的名字、进度说明、为什么没做成，交来的是词条就存 key 和参数
 * （labelMsg、messageMsg），页面按自己的语言查表；旁边的 label、message 是服务端语言的同一句话，给 MCP、AI 和旧页面。
 * 运行器自己的几句话用 task.* 的 key：停下、正在停止、上次没做完、没能记下。
 */

const dirs: string[] = [];
const dir = () => { const d = mkdtempSync(join(tmpdir(), "aicut-task-words-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
afterEach(() => setLangPref("system"));

const gate = () => { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { p, open }; };
const tick = () => new Promise((r) => setTimeout(r, 10));

describe("任务的字存成词条", () => {
  it("名字和进度说明交的是词条：存 key 和参数，旁边是服务端语言的一句；再交一句普通的字，词条就去掉", async () => {
    const r = new TaskRunner();
    const step = gate();
    const seen: Array<{ message?: string; key?: string }> = [];
    r.on("task", (t) => seen.push({ message: t.message, key: t.messageMsg?.key }));
    r.define<undefined, void>("probe", { run: async (ctx) => { ctx.report(0.2, { key: "task.queuedAt", params: { n: 2 } }); await step.p; ctx.report(0.5, "普通的字"); } });
    const t = r.start("probe", { topic: "t", label: { key: "errors.badRequest" }, input: undefined });
    expect(t).toMatchObject({ label: "这次的请求内容不对，没有执行", labelMsg: { key: "errors.badRequest" } });
    await tick();
    expect(r.get(t.id)).toMatchObject({ message: "排队中 · 第 2 个", messageMsg: { key: "task.queuedAt", params: { n: 2 } } });
    step.open();
    const done = await r.wait(t.id);
    expect(done.status).toBe("done");
    expect(seen.at(-2)).toEqual({ message: "普通的字", key: undefined });
    expect(done.messageMsg).toBeUndefined();
  });

  it("设置是英文：服务端那一句是英文，key 一样", () => {
    setLangPref("en");
    const r = new TaskRunner();
    r.define<undefined, void>("probe", { run: async () => {} });
    expect(r.start("probe", { topic: "t", label: { key: "task.retry" }, input: undefined })).toMatchObject({ label: "Retry", labelMsg: { key: "task.retry" } });
  });

  it("排队时停下和跑着停下都是 task.stopped；正在停的时候是 task.stopping（不再有「已取消」「正在停下」两种说法）", async () => {
    const r = new TaskRunner();
    const hold = gate();
    r.define<undefined, void>("slow", { concurrency: 1, run: (ctx) => new Promise<void>((_, no) => { ctx.signal.addEventListener("abort", () => setTimeout(() => no(new Error("停")), 30)); void hold.p; }) });
    const a = r.start("slow", { topic: "t", label: "第一个", input: undefined });
    const b = r.start("slow", { topic: "t", label: "第二个", input: undefined });
    await tick();
    expect(r.cancel(b.id)).toBe(true);
    expect(r.get(b.id)).toMatchObject({ status: "cancelled", message: "已停止", messageMsg: { key: "task.stopped" } });
    expect(r.cancel(a.id)).toBe(true);
    expect(r.get(a.id)).toMatchObject({ status: "running", stopping: true, message: "正在停止", messageMsg: { key: "task.stopping" } });
    expect(await r.wait(a.id)).toMatchObject({ status: "cancelled", message: "已停止", messageMsg: { key: "task.stopped" } });
    hold.open();
  });

  it("没做成：AppError 存它的 key 和参数；还没换成词条的错只存原话", async () => {
    const r = new TaskRunner();
    r.define<undefined, void>("app", { run: async () => { throw new AppError("errors.programFailed", { program: "FFmpeg", code: 1 }, { detail: "/opt/ffmpeg 退出码 1: moov atom not found" }); } });
    r.define<undefined, void>("old", { run: async () => { throw new Error("素材文件不见了"); } });
    const a = await r.wait(r.start("app", { topic: "t", label: "读素材", input: undefined }).id);
    expect(a).toMatchObject({ status: "error", message: "FFmpeg 没有正常结束（退出码 1）", messageMsg: { key: "errors.programFailed", params: { program: "FFmpeg", code: 1 } } });
    const o = await r.wait(r.start("old", { topic: "t", label: "读素材", input: undefined }).id);
    expect(o).toMatchObject({ status: "error", message: "素材文件不见了" });
    expect(o.messageMsg).toBeUndefined();
  });

  it("存盘的任务：词条跟着存，重启后读回来还在；被打断的是 task.interrupted；重试的新任务名字还是那个词条", async () => {
    const d = dir();
    const before = new TaskRunner({ dir: d });
    before.define<undefined, void>("render", { persist: true, retry: true, run: (ctx) => new Promise<void>((_, no) => ctx.signal.addEventListener("abort", () => no(new Error("停")))) });
    before.define<undefined, void>("fail", { persist: true, retry: true, run: async () => { throw new AppError("errors.diskFull"); } });
    const cut = before.start("render", { topic: "t", label: { key: "task.working" }, input: undefined });
    const failed = before.start("fail", { topic: "t", label: { key: "task.working" }, input: undefined });
    await before.wait(failed.id);
    await tick();
    await before.stop(500);

    const after = new TaskRunner({ dir: d });
    after.define<undefined, void>("render", { persist: true, retry: true, run: async () => {} });
    after.define<undefined, void>("fail", { persist: true, retry: true, run: async () => {} });
    await after.recover();
    expect(after.get(cut.id)).toMatchObject({ status: "interrupted", messageMsg: { key: "task.interrupted" }, labelMsg: { key: "task.working" } });
    expect(after.get(failed.id)).toMatchObject({ status: "error", messageMsg: { key: "errors.diskFull" } });
    expect(after.retry(cut.id)).toMatchObject({ label: "正在做", labelMsg: { key: "task.working" } });
  });

  it("没能记下这个任务：task.notSaved，原因是人看的一句", () => {
    const blocked = join(dir(), "a-file");
    writeFileSync(blocked, "占着");
    const r = new TaskRunner({ dir: join(blocked, "tasks") });
    r.define<undefined, void>("keep", { persist: true, run: async () => {} });
    const t = r.start("keep", { topic: "t", label: "存盘的", input: undefined });
    expect(t).toMatchObject({ status: "error", messageMsg: { key: "task.notSaved" } });
    expect(t.message).toMatch(/^没能记下这个任务，没有开始：/);
  });

  it("旧的 Jobs（生成、导入还在用）也带词条：名字和进度说明交词条，Job 上有 labelMsg、messageMsg", async () => {
    const jobs = new Jobs();
    const gate2 = gate();
    const job = jobs.start("prj_1", "generate", { key: "task.working" }, async (report) => { report(0.3, { key: "task.queuedAt", params: { n: 1 } }); await gate2.p; });
    expect(job).toMatchObject({ label: "正在做", labelMsg: { key: "task.working" } });
    await tick();
    expect(jobs.get(job.id)).toMatchObject({ message: "排队中 · 第 1 个", messageMsg: { key: "task.queuedAt", params: { n: 1 } } });
    gate2.open();
  });
});
