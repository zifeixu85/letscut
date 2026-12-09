import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { TaskRunner } from "../src/server/base/tasks/runner.ts";
import { INTERRUPTED_TEXT, type TaskView } from "../src/server/base/tasks/types.ts";

/** src/server/base/tasks：统一的后台任务运行器 */

const box = mkdtempSync(join(tmpdir(), "aicut-tasks-"));
afterAll(() => rmSync(box, { recursive: true, force: true }));
let n = 0;
const dir = () => join(box, `d${++n}`);
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
/** a promise to settle by hand */
const gate = () => { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { p, open }; };

describe("任务运行器", () => {
  it("跑一个任务：进度、结果、事件里 rev 一直往上；做完以后的进度不算", async () => {
    const r = new TaskRunner();
    const seen: TaskView[] = [];
    r.on("task", (v: TaskView) => seen.push(v));
    let late!: (p: number) => void;
    const t = r.run({ kind: "export", topic: "prj_1", label: "导出" }, async (ctx) => { ctx.report(0.5, "一半"); late = (p) => ctx.report(p, "晚到的"); return 42; });
    const done = await r.wait(t.id);
    expect(done).toMatchObject({ status: "done", progress: 1, result: 42, canCancel: false });
    late(0.1);
    expect(r.get(t.id)!.message).toBe("一半");
    expect(seen.map((v) => v.rev)).toEqual([...seen.map((v) => v.rev)].sort((a, b) => a - b));
    expect(seen.some((v) => v.progress === 0.5 && v.message === "一半")).toBe(true);
    expect(r.list("prj_1")).toHaveLength(1);
    expect(r.busy()).toBe(false);
  });

  it("出错写进 message；没有百分比时 progress 是 null", async () => {
    const r = new TaskRunner();
    const t = r.run({ kind: "x", topic: "p", label: "x" }, async (ctx) => { ctx.report(null, "在想"); throw new Error("坏了"); });
    expect(await r.wait(t.id)).toMatchObject({ status: "error", message: "坏了" });
  });

  it("取消：排队中的直接取消；运行中的先「正在停下」，run 收到 abort 结束后算取消", async () => {
    const r = new TaskRunner();
    r.define("lane.job", { lane: () => "one", run: (ctx) => new Promise((_, rej) => ctx.signal.addEventListener("abort", () => rej(new Error("aborted")))) });
    const a = r.start("lane.job", { topic: "p", label: "a", input: 1 });
    const b = r.start("lane.job", { topic: "p", label: "b", input: 2 });
    await tick();
    expect(r.get(b.id)).toMatchObject({ status: "queued", queuePosition: 1 });
    expect(r.cancel(b.id)).toBe(true);
    expect(r.get(b.id)!.status).toBe("cancelled");
    expect(r.cancel(a.id)).toBe(true);
    expect(r.get(a.id)!.stopping).toBe(true);
    expect(await r.wait(a.id)).toMatchObject({ status: "cancelled", message: "已停止" });
    expect(r.get(a.id)!.stopping).toBeUndefined();
    expect(r.cancel(a.id)).toBe(false);
  });

  it("cancellable: false：排队时还能取消（什么都没发出去），开始以后不能停", async () => {
    const r = new TaskRunner();
    const g = gate();
    let saw: AbortSignal | undefined;
    r.define("talk", { cancellable: false, lane: () => "one", run: async (ctx) => { saw = ctx.signal; await g.p; return "ok"; } });
    const a = r.start("talk", { topic: "p", label: "a", input: 1 });
    const b = r.start("talk", { topic: "p", label: "b", input: 2 });
    await tick();
    expect(r.get(a.id)).toMatchObject({ status: "running", canCancel: false });
    expect(r.get(b.id)).toMatchObject({ status: "queued", canCancel: true });
    expect(r.cancel(a.id)).toBe(false);
    expect(saw!.aborted).toBe(false);
    expect(r.cancel(b.id)).toBe(true);
    g.open();
    expect(await r.wait(a.id)).toMatchObject({ status: "done", result: "ok" });
  });

  it("同一条道一次一个，按先后；同一种最多 concurrency 个", async () => {
    const r = new TaskRunner();
    const order: string[] = [];
    const gates = new Map<string, ReturnType<typeof gate>>();
    const job = async (ctx: { input: unknown }) => { const k = String(ctx.input); order.push(`${k}+`); const g = gate(); gates.set(k, g); await g.p; order.push(`${k}-`); };
    r.define("laned", { lane: (i: unknown) => String(i).slice(0, 1), run: job });
    r.define("two", { concurrency: 2, run: job });
    const ids = ["a1", "a2", "b1"].map((i) => r.start("laned", { topic: "p", label: i, input: i }).id);
    const two = ["x1", "x2", "x3"].map((i) => r.start("two", { topic: "p", label: i, input: i }).id);
    await tick();
    expect(order.sort()).toEqual(["a1+", "b1+", "x1+", "x2+"]);
    expect(r.get(ids[1]!)!.queuePosition).toBe(1);
    expect(r.get(two[2]!)!.queuePosition).toBe(1);
    gates.get("a1")!.open(); gates.get("x1")!.open();
    await tick(20);
    expect(order).toContain("a2+");
    expect(order).toContain("x3+");
    for (const g of gates.values()) g.open();
    await tick(20);
    for (const g of gates.values()) g.open();
    await Promise.all([...ids, ...two].map((id) => r.wait(id)));
  });

  it("同一件事再要一次：返回正在做的那个", async () => {
    const r = new TaskRunner();
    const g = gate();
    r.define("transcribe", { dedupe: (i: { sid: string }) => i.sid, run: () => g.p });
    const a = r.start("transcribe", { topic: "clips:s1", label: "识别", input: { sid: "s1" } });
    const b = r.start("transcribe", { topic: "clips:s1", label: "识别", input: { sid: "s1" } });
    expect(b.id).toBe(a.id);
    g.open();
    await r.wait(a.id);
    expect(r.start("transcribe", { topic: "clips:s1", label: "识别", input: { sid: "s1" } }).id).not.toBe(a.id);
  });

  it("重试：用原来的输入开一个新任务；不许重试的、做完的不行", async () => {
    const r = new TaskRunner();
    let tries = 0;
    r.define("flaky", { retry: true, run: async (ctx) => { tries++; if (tries === 1) throw new Error("第一次失败"); return ctx.input; } });
    r.define("once", { run: async () => { throw new Error("x"); } });
    const a = r.start("flaky", { topic: "p", label: "f", input: { k: 7 } });
    expect(await r.wait(a.id)).toMatchObject({ status: "error", canRetry: true });
    const b = r.retry(a.id);
    expect(await r.wait(b.id)).toMatchObject({ status: "done", result: { k: 7 } });
    expect(() => r.retry(b.id)).toThrow(/做完/);
    const c = r.start("once", { topic: "p", label: "o", input: 0 });
    await r.wait(c.id);
    expect(() => r.retry(c.id)).toThrow(/不能重试/);
  });

  it("种类不许重名", () => {
    const r = new TaskRunner();
    r.define("k", { run: async () => 1 });
    expect(() => r.define("k", { run: async () => 2 })).toThrow(/重名/);
  });
});

describe("重启以后", () => {
  /** the first run of the app: tasks left running (they never end) or waiting behind one in the same lane */
  const crashWith = async (d: string, tasks: Array<{ kind: string; lane: string }>) => {
    const before = new TaskRunner({ dir: d });
    for (const k of new Set(tasks.map((t) => t.kind))) before.define(k, { persist: true, lane: (i: { lane: string }) => i.lane, retry: true, run: () => new Promise(() => {}) });
    const ids = tasks.map((t) => before.start(t.kind, { topic: "clips:s1", label: t.kind, input: t }).id);
    await tick(80); // the disk writes
    return ids;
  };

  it("interrupt：运行中的标「上次没做完」可重试；排队中的接着排上", async () => {
    const d = dir();
    const [a, b] = await crashWith(d, [{ kind: "k.a", lane: "one" }, { kind: "k.a", lane: "one" }]);
    const after = new TaskRunner({ dir: d });
    const ran: unknown[] = [];
    after.define("k.a", { persist: true, onRestart: "interrupt", lane: () => "one", retry: true, run: async (ctx) => { ran.push(ctx.input); return "ok"; } });
    expect(await after.recover()).toBe(1);
    expect(after.get(a!)).toMatchObject({ status: "interrupted", message: INTERRUPTED_TEXT, canRetry: true });
    expect(await after.wait(b!)).toMatchObject({ status: "done", result: "ok" });
    expect(ran).toEqual([{ kind: "k.a", lane: "one" }]);
  });

  it("resume：用原输入、原 id 再跑；drop：从盘上删掉；没定义的种类原样留在盘上", async () => {
    const d = dir();
    const [r1, d1, u1] = await crashWith(d, [{ kind: "k.resume", lane: "r" }, { kind: "k.drop", lane: "d" }, { kind: "k.unknown", lane: "u" }]);
    const after = new TaskRunner({ dir: d });
    after.define("k.resume", { persist: true, onRestart: "resume", run: async (ctx) => ctx.input });
    after.define("k.drop", { persist: true, onRestart: "drop", run: async () => 0 });
    await after.recover();
    expect(await after.wait(r1!)).toMatchObject({ status: "done", result: { kind: "k.resume", lane: "r" } });
    expect(after.get(d1!)).toBeUndefined();
    expect(after.get(u1!)).toBeUndefined();
    await tick(80);
    const again = new TaskRunner({ dir: d });
    again.define("k.unknown", { persist: true, onRestart: "interrupt", run: async () => 0 });
    await again.recover();
    expect(again.get(u1!)).toMatchObject({ status: "interrupted" });
  });

  it("rev 重启后也不回退：页面重启前收到的「在做」会被恢复后的「上次没做完」盖过（S5 在混剪台实测的）", async () => {
    const { resetRevs } = await import("../src/server/base/rev.ts");
    const d = dir();
    const before = new TaskRunner({ dir: d });
    const pushed: TaskView[] = [];
    before.on("task", (v: TaskView) => pushed.push(v));
    let report!: (p: number) => void;
    before.define("k.render", { persist: true, onRestart: "interrupt", retry: true, run: (ctx) => { report = (p) => ctx.report(p, "渲染中"); return new Promise(() => {}); } });
    const t = before.start("k.render", { topic: "remix:s1", label: "出片", input: {} });
    await tick(30);
    for (let i = 1; i <= 20; i++) report(i / 20); // fast progress: only the first gets written to disk (at most every 1.5 s)
    await tick(80);
    const lastPushed = pushed.at(-1)!;
    const onDisk = JSON.parse(readFileSync(join(d, readdirSync(d).find((f) => f.endsWith(".json"))!), "utf8")).tasks[0].view as TaskView;
    expect(onDisk.rev).toBeLessThan(lastPushed.rev); // the cause, as found: the disk is behind what the page saw

    resetRevs(); // a new process
    const after = new TaskRunner({ dir: d });
    const heard: TaskView[] = [];
    after.on("task", (v: TaskView) => heard.push(v));
    after.define("k.render", { persist: true, onRestart: "interrupt", retry: true, run: async () => 0 });
    await after.recover();
    const now = heard.find((v) => v.id === t.id)!;
    expect(now.status).toBe("interrupted");
    expect(now.rev).toBeGreaterThan(lastPushed.rev); // the page keeps the newer: this one
  });

  it("重启后重新跑的任务（resume）rev 也不从 0 开始", async () => {
    const { resetRevs } = await import("../src/server/base/rev.ts");
    const d = dir();
    const before = new TaskRunner({ dir: d });
    const pushed: TaskView[] = [];
    before.on("task", (v: TaskView) => pushed.push(v));
    before.define("k.again", { persist: true, run: () => new Promise(() => {}) });
    before.start("k.again", { topic: "p", label: "x", input: {} });
    await tick(80);
    resetRevs();
    const after = new TaskRunner({ dir: d });
    const heard: TaskView[] = [];
    after.on("task", (v: TaskView) => heard.push(v));
    after.define("k.again", { persist: true, onRestart: "resume", run: async () => 1 });
    await after.recover();
    expect(Math.min(...heard.map((v) => v.rev))).toBeGreaterThan(pushed.at(-1)!.rev);
  });

  it("存盘的任务在 start 返回时已经落盘、开跑时盘上已有它；发起后立刻退出，重启后认得出", async () => {
    const { resetRevs } = await import("../src/server/base/rev.ts");
    const d = dir();
    const before = new TaskRunner({ dir: d });
    let onDiskWhenRun: boolean | undefined;
    const onDisk = (id: string) => readdirSync(d).filter((f) => f.endsWith(".json")).some((f) => readFileSync(join(d, f), "utf8").includes(id));
    before.define("k.paid", {
      persist: true, paid: true, onRestart: "interrupt", retry: true,
      // the moment work (and any spending) begins, the task must already be on disk
      run: (ctx) => { onDiskWhenRun = onDisk(ctx.id); return new Promise(() => {}); },
    });
    const t = before.start("k.paid", { topic: "prj_x", label: "照片说话", input: { projectId: "prj_x" } });
    expect(t.status).toBe("running"); // starts at once, as before
    expect(onDiskWhenRun).toBe(true);
    expect(onDisk(t.id)).toBe(true); // nothing awaited: the process may end right here

    resetRevs(); // a new process reads the disk
    const after = new TaskRunner({ dir: d });
    let ranAgain = false;
    after.define("k.paid", { persist: true, paid: true, onRestart: "interrupt", retry: true, run: async () => { ranAgain = true; } });
    await after.recover();
    expect(after.get(t.id)).toMatchObject({ status: "interrupted", canRetry: true });
    expect(ranAgain).toBe(false);
  });

  it("排队时就退出：花钱的重启后不自己跑，标「上次没做完」（不花钱的排队任务接着跑，见上面 interrupt 那条）", async () => {
    const { resetRevs } = await import("../src/server/base/rev.ts");
    const d = dir();
    const before = new TaskRunner({ dir: d });
    for (const k of ["q.paid", "q.free"]) before.define(k, { persist: true, paid: k === "q.paid", lane: () => "one", run: () => new Promise(() => {}) });
    before.start("q.free", { topic: "p", label: "占着道", input: {} });
    const paid = before.start("q.paid", { topic: "p", label: "花钱的", input: {} });
    expect(paid.status).toBe("queued");
    resetRevs();
    const after = new TaskRunner({ dir: d });
    const ran: string[] = [];
    after.define("q.paid", { persist: true, paid: true, lane: () => "x", run: async () => { ran.push("paid"); } });
    after.define("q.free", { persist: true, lane: () => "y", run: async () => { ran.push("free"); } });
    await after.recover();
    await tick(20);
    expect(after.get(paid.id)).toMatchObject({ status: "interrupted" });
    expect(ran).toEqual([]); // the running one is interrupted (the default), the paid one waits for a person
  });

  it("记不下来就不开跑：任务以出错结束，说明原因", () => {
    const d = dir();
    writeFileSync(d, "not a folder"); // the tasks folder cannot be made
    const r = new TaskRunner({ dir: d });
    let ran = false;
    r.define("k.x", { persist: true, run: async () => { ran = true; } });
    const t = r.start("k.x", { topic: "p", label: "x", input: {} });
    expect(t.status).toBe("error");
    expect(t.message).toMatch(/没能记下这个任务，没有开始/);
    expect(ran).toBe(false);
  });

  it("不存盘的任务照旧马上开跑（Jobs 的那些）", () => {
    const r = new TaskRunner({ dir: dir() });
    let started = false;
    const t = r.run({ kind: "render", topic: "p", label: "导出" }, async () => { started = true; });
    expect(started).toBe(true);
    expect(r.get(t.id)!.status).not.toBe("queued");
  });

  it("没有 persist 的任务不落盘", async () => {
    const d = dir();
    const r = new TaskRunner({ dir: d });
    await r.wait(r.run({ kind: "x", topic: "p", label: "x" }, async () => 1).id);
    await tick(30);
    expect(readdirSync(join(d, "..")).includes(d.split("/").pop()!) ? readdirSync(d) : []).toEqual([]);
  });
});

describe("重启以后：排队的不自己跑、重试换输入、一开始就带着各部分", () => {
  it("keepQueue: false：排队中被打断的标「上次没做完」，不自己跑；parts 从一开始就记在盘上", async () => {
    const d = dir();
    const a = new TaskRunner({ dir: d });
    const hold = gate();
    const ran: string[] = [];
    const def = { persist: true, keepQueue: false, retry: true, lane: () => "one", run: async (ctx: { input: { n: string } }) => { ran.push(ctx.input.n); await hold.p; } };
    a.define("k", def);
    a.start("k", { topic: "t", label: "第一个", input: { n: "1" } });
    const waiting = a.start("k", { topic: "t", label: "第二个", input: { n: "2" }, parts: [{ id: "x", label: "x", status: "queued", progress: null }] });
    await tick();
    expect(a.get(waiting.id)?.status).toBe("queued");
    const b = new TaskRunner({ dir: d });
    b.define("k", def);
    expect(await b.recover()).toBe(0);
    expect(b.get(waiting.id)).toMatchObject({ status: "interrupted", message: INTERRUPTED_TEXT, parts: [{ id: "x", status: "queued" }] });
    await tick(20);
    expect(ran).toEqual(["1"]);
    hold.open();
  });

  it("retryInput：重试用改过的输入（比如只做上次没做完的部分）", async () => {
    const r = new TaskRunner();
    const got: string[][] = [];
    r.define<{ ids: string[] }, void>("k", {
      retry: true,
      retryInput: (i, last) => ({ ids: i.ids.filter((id) => last.parts?.find((p) => p.id === id)?.status !== "done") }),
      run: async (ctx) => {
        got.push(ctx.input.ids);
        ctx.update({ parts: ctx.input.ids.map((id, k) => ({ id, label: id, status: k === 0 ? "done" : "error", progress: null })) });
        if (ctx.input.ids.length > 1) throw new Error("第二个没做成");
      },
    });
    const first = r.start("k", { topic: "t", label: "两个", input: { ids: ["a", "b"] } });
    expect((await r.wait(first.id)).status).toBe("error");
    const again = r.retry(first.id);
    expect((await r.wait(again.id)).status).toBe("done");
    expect(got).toEqual([["a", "b"], ["b"]]);
  });
});

describe("从这里开始不能停（noStopFromHere）", () => {
  const kind = (r: TaskRunner, before: { p: Promise<void> }, after: { p: Promise<void> }, wrote: string[]) =>
    r.define<undefined, void>("k", { persist: true, run: async (ctx) => { await before.p; ctx.noStopFromHere(); wrote.push(ctx.id); await after.p; } });

  it("之前能停；之后 cancel 说不行、页面上的停止没了、不会显示「正在停下」，做完记成 done；盘上也记着", async () => {
    const d = dir();
    const r = new TaskRunner({ dir: d });
    const before = gate();
    const after = gate();
    const wrote: string[] = [];
    kind(r, before, after, wrote);
    const t = r.start("k", { topic: "t", label: "写进项目", input: undefined });
    await tick();
    expect(r.get(t.id)?.canCancel).toBe(true);
    before.open();
    await tick();
    expect(wrote).toEqual([t.id]);
    expect(r.get(t.id)?.canCancel).toBe(false);
    expect(r.cancel(t.id)).toBe(false);
    expect(r.get(t.id)?.stopping).toBeUndefined();
    const onDisk = readdirSync(d).map((f) => readFileSync(join(d, f), "utf8")).join("");
    expect(onDisk).toContain('"canCancel":false');
    after.open();
    expect((await r.wait(t.id)).status).toBe("done");
  });

  it("停在那一点之前：任务停下，不往下写", async () => {
    const r = new TaskRunner();
    const before = gate();
    const after = gate();
    const wrote: string[] = [];
    kind(r, before, after, wrote);
    const t = r.start("k", { topic: "t", label: "写进项目", input: undefined });
    await tick();
    expect(r.cancel(t.id)).toBe(true);
    before.open();
    expect((await r.wait(t.id)).status).toBe("cancelled");
    expect(wrote).toEqual([]);
    after.open();
  });

  it("别的种类不受影响：没调用它的照样能停", async () => {
    const r = new TaskRunner();
    const hold = gate();
    r.define<undefined, void>("other", { run: async (ctx) => { await new Promise<void>((_, no) => ctx.signal.addEventListener("abort", () => no(new Error("停")))); await hold.p; } });
    const t = r.start("other", { topic: "t", label: "别的", input: undefined });
    await tick();
    expect(r.cancel(t.id)).toBe(true);
    expect((await r.wait(t.id)).status).toBe("cancelled");
    hold.open();
  });
});

describe("服务端停下（stop）", () => {
  it("能停的马上停，盘上不记成「已停止」，下次启动是「上次没做完」；过了不能停那一点、宽限内做完的记成做完", async () => {
    const d = dir();
    const a = new TaskRunner({ dir: d });
    const copied = gate();
    a.define<undefined, void>("render", { persist: true, run: (ctx) => new Promise<void>((_, no) => ctx.signal.addEventListener("abort", () => no(new Error("停")))) });
    a.define<undefined, void>("copy", { persist: true, run: async (ctx) => { ctx.noStopFromHere(); await copied.p; } });
    const render = a.start("render", { topic: "t", label: "导出", input: undefined });
    const copy = a.start("copy", { topic: "t", label: "拷出去", input: undefined });
    await tick();
    setTimeout(() => copied.open(), 50);
    await a.stop(2000);
    expect(a.get(copy.id)?.status).toBe("done");
    const b = new TaskRunner({ dir: d });
    b.define("render", { persist: true, run: async () => {} });
    b.define("copy", { persist: true, run: async () => {} });
    await b.recover();
    expect(b.get(render.id)).toMatchObject({ status: "interrupted", message: INTERRUPTED_TEXT });
    expect(b.get(copy.id)?.status).toBe("done");
  });

  it("不能停的活超过宽限时间：stop 不再等，盘上仍是没做完", async () => {
    const d = dir();
    const a = new TaskRunner({ dir: d });
    const never = gate();
    a.define<undefined, void>("copy", { persist: true, run: async (ctx) => { ctx.noStopFromHere(); await never.p; } });
    const copy = a.start("copy", { topic: "t", label: "拷出去", input: undefined });
    await tick();
    const t0 = Date.now();
    await a.stop(150);
    expect(Date.now() - t0).toBeLessThan(1000);
    const b = new TaskRunner({ dir: d });
    b.define("copy", { persist: true, run: async () => {} });
    await b.recover();
    expect(b.get(copy.id)?.status).toBe("interrupted");
    never.open();
  });
});

describe("做完以后清理", () => {
  it("过了保留时间从内存清掉；晚到的 wait 拿到「做完太久已清理，不是丢了」", async () => {
    const r = new TaskRunner({ keepMs: 20 });
    const t = r.run({ kind: "export", topic: "p", label: "导出" }, async () => "file.mp4");
    await r.wait(t.id);
    await tick(60);
    expect(r.get(t.id)).toBeUndefined();
    expect(r.tombstone(t.id)).toMatchObject({ status: "done", label: "导出" });
    const late = await r.wait(t.id);
    expect(late.status).toBe("done");
    expect(late.message).toMatch(/不是丢了.*不用重新开始/);
    await expect(r.wait("job_nope")).rejects.toThrow("任务不存在");
  });

  it("同一个 topic 做完的只留最近几个", async () => {
    const r = new TaskRunner({ keepPerTopic: 2 });
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) { const t = r.run({ kind: "k", topic: "p", label: `t${i}` }, async () => i); ids.push(t.id); await r.wait(t.id); await tick(2); }
    expect(r.list("p").map((v) => v.label)).toEqual(["t2", "t3"]);
    expect(r.tombstone(ids[0]!)).toBeDefined();
  });
});

describe("Jobs（运行器上的一层，接口不变）", () => {
  it("start / settle / list 照旧；work 拿得到取消信号；cancel 后是「已停止」的出错", async () => {
    const { Jobs } = await import("../src/server/jobs.ts");
    const jobs = new Jobs();
    const heard: string[] = [];
    jobs.on("job", (j: { status: string }) => heard.push(j.status));
    const a = jobs.start("prj_1", "render", "导出", async (report) => { report(0.5, "一半"); return "out.mp4"; });
    expect(a.status).toBe("running");
    expect(await jobs.settle(a.id, 1000)).toMatchObject({ status: "done", result: "out.mp4", projectId: "prj_1" });
    expect(heard[0]).toBe("running");
    expect(heard.at(-1)).toBe("done");
    const b = jobs.start("prj_1", "render", "长的", (_report, signal) => new Promise((_, rej) => signal.addEventListener("abort", () => rej(new Error("x")))));
    expect(jobs.cancel(b.id)).toBe(true);
    expect(await jobs.wait(b.id)).toMatchObject({ status: "error", message: "已停止" });
    expect(jobs.list("prj_1").map((j) => j.label)).toEqual(["导出", "长的"]);
  });

  it("做完太久清掉以后，get 和 wait_job 拿到「已结束、不是丢了」，不会让 AI 重新发起", async () => {
    const { Jobs } = await import("../src/server/jobs.ts");
    const jobs = new Jobs(new TaskRunner({ keepMs: 10 }));
    const a = jobs.start("prj_1", "transcribe", "识别", async () => "ok");
    await jobs.wait(a.id);
    await tick(40);
    expect(jobs.list("prj_1")).toEqual([]);
    const late = jobs.get(a.id);
    expect(late).toMatchObject({ status: "done" });
    expect(late!.message).toMatch(/不是丢了/);
    expect(await jobs.settle(a.id, 100)).toMatchObject({ status: "done" });
    expect(jobs.get("job_never")).toBeUndefined();
  });
});

describe("定义任务种类不依赖调用方先准备好运行器", () => {
  it("tasksOf：有运行器就用它；替身 services 没有时给它一个自己的，同一个对象一直是同一个", async () => {
    const { tasksOf } = await import("../src/server/base/tasks/kinds.ts");
    const { Jobs } = await import("../src/server/jobs.ts");
    const jobs = new Jobs();
    expect(tasksOf({ jobs })).toBe(jobs.runner);
    const stand = { store: {} };
    expect(tasksOf(stand)).toBe(tasksOf(stand));
    expect(tasksOf({ jobs: {} as never })).toBeInstanceOf(TaskRunner);
  });

  it("defineKinds：同一个运行器只定义一次（再注册一遍路由也不报重名），新的运行器各自定义", async () => {
    const { defineKinds } = await import("../src/server/base/tasks/kinds.ts");
    let setups = 0;
    const setup = (r: TaskRunner) => { setups++; r.define("demo.kind", { run: async () => "ok" }); };
    const services = { store: {} };
    const r1 = defineKinds(services, "demo", setup);
    expect(defineKinds(services, "demo", setup)).toBe(r1);
    expect(setups).toBe(1);
    expect(await r1.wait(r1.start("demo.kind", { topic: "p", label: "x", input: 0 }).id)).toMatchObject({ status: "done", result: "ok" });
    defineKinds({ store: {} }, "demo", setup);
    expect(setups).toBe(2);
  });
});
