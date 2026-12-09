import { describe, expect, it } from "vitest";
import { defaultLimits, limitFrom, ProcessPool } from "../src/server/base/pool.ts";
import { run } from "../src/server/process.ts";

/** src/server/base/pool.ts：全应用共用的进程上限 */
describe("进程资源池", () => {
  const tick = () => new Promise((r) => setTimeout(r, 5));

  it("同时最多跑 limit 个，其余排队，先来先跑", async () => {
    const pool = new ProcessPool("ffmpeg", 2);
    let now = 0;
    let peak = 0;
    const order: number[] = [];
    const releases: Array<() => void> = [];
    const job = (i: number) => pool.use(async () => {
      now += 1; peak = Math.max(peak, now); order.push(i);
      await new Promise<void>((r) => releases.push(r));
      now -= 1;
    });
    const all = [0, 1, 2, 3].map(job);
    await tick();
    expect(pool.stats()).toMatchObject({ running: 2, waiting: 2 });
    while (releases.length) { releases.shift()!(); await tick(); }
    await Promise.all(all);
    expect(peak).toBe(2);
    expect(order).toEqual([0, 1, 2, 3]);
    expect(pool.stats()).toMatchObject({ running: 0, waiting: 0 });
  });

  it("出错也归还名额", async () => {
    const pool = new ProcessPool("ai", 1);
    await expect(pool.use(async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    await expect(pool.use(async () => 7)).resolves.toBe(7);
  });

  it("排队时中止就离开队伍，不占名额", async () => {
    const pool = new ProcessPool("electron", 1);
    let release!: () => void;
    const first = pool.use(() => new Promise<void>((r) => { release = r; }));
    const stop = new AbortController();
    const second = pool.use(async () => "ran", stop.signal);
    await tick();
    stop.abort();
    await expect(second).rejects.toMatchObject({ name: "AbortError" });
    expect(pool.stats().waiting).toBe(0);
    release();
    await first;
    expect(pool.stats().running).toBe(0);
  });

  it("上限可以用环境变量改，写错了直接报", () => {
    expect(limitFrom("X", 3, {})).toBe(3);
    expect(limitFrom("X", 3, { X: "5" })).toBe(5);
    expect(() => limitFrom("X", 3, { X: "0" })).toThrow(/正整数/);
    expect(() => limitFrom("X", 3, { X: "two" })).toThrow(/正整数/);
    expect(defaultLimits(1)).toEqual({ ffmpeg: 2, electron: 2, ai: 4 });
    expect(defaultLimits(32)).toMatchObject({ ffmpeg: 8, electron: 8 });
  });

  it("run(…, { pool }) 在池里跑一个真进程", async () => {
    const r = await run("/bin/echo", ["hi"], { pool: "ffmpeg" });
    expect(r.stdout.trim()).toBe("hi");
  });
});
