import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { defineKeptKinds, keptKind } from "../src/server/base/tasks/kept.ts";
import { TaskRunner } from "../src/server/base/tasks/runner.ts";

/**
 * 模块声明的存盘任务（base/tasks/kept.ts）：跑到一半服务端停了，重启后是「上次没做完」、不自己再跑，点重试用原来的输入再跑；
 * 排着队没轮到的也一样。以前这些走 jobs.start，不存盘，重启后什么都不说。
 */

const dirs: string[] = [];
const dir = () => { const d = mkdtempSync(join(tmpdir(), "aicut-kept-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const ran: Array<{ label: string; n: number }> = [];
const hold = { open: false };
const SLOW = keptKind<{ label: string; n: number }>({
  key: "test.kept",
  kind: "test-kept",
  concurrency: 1,
  run: async (_services, ctx) => {
    ran.push(ctx.input);
    // the work: until it is let go, or stopped
    while (!hold.open) {
      if (ctx.signal.aborted) throw new Error("停了");
      await new Promise((r) => setTimeout(r, 10));
    }
    return { made: ctx.input.n };
  },
});

const servicesOn = (d: string) => ({ jobs: { runner: new TaskRunner({ dir: d }) } });
const tick = () => new Promise((r) => setTimeout(r, 30));

describe("存盘的任务（keptKind）", () => {
  it("跑到一半停服务端：重启后上次没做完、不自己跑；排队的也一样；重试用原来的输入跑完", async () => {
    const d = dir();
    hold.open = false;
    const before = servicesOn(d);
    const a = SLOW.start(before, { topic: "prj_1", label: "生成配乐：片头", input: { label: "片头", n: 1 } });
    const b = SLOW.start(before, { topic: "prj_1", label: "生成配乐：片尾", input: { label: "片尾", n: 2 } });
    await tick();
    expect(before.jobs.runner.get(a.id)?.status).toBe("running");
    expect(before.jobs.runner.get(b.id)?.status).toBe("queued");
    await before.jobs.runner.stop(200);

    const after = servicesOn(d);
    defineKeptKinds(after);
    ran.length = 0;
    await after.jobs.runner.recover();
    await tick();
    for (const id of [a.id, b.id]) expect(after.jobs.runner.get(id)).toMatchObject({ status: "interrupted", canRetry: true, messageMsg: { key: "task.interrupted" } });
    expect(ran, "没有自己再跑").toEqual([]);

    hold.open = true;
    const again = after.jobs.runner.retry(a.id);
    expect(await after.jobs.runner.wait(again.id, 5000)).toMatchObject({ status: "done", result: { made: 1 } });
    expect(ran).toEqual([{ label: "片头", n: 1 }]);
  });

  it("没有先定义也能开始（start 自己定义），同一个运行器定义两次不出错", async () => {
    hold.open = true;
    const s = servicesOn(dir());
    defineKeptKinds(s);
    const t = SLOW.start(s, { topic: "prj_2", label: "x", input: { label: "x", n: 3 } });
    expect(await s.jobs.runner.wait(t.id, 5000)).toMatchObject({ status: "done" });
  });
});
