import { PRODUCT } from "../src/core/product.ts";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { takeDataLock, type LockHolder } from "../src/server/base/data-lock.ts";
import { spawnTracked, startedProcesses } from "../src/server/process.ts";

/**
 * 一个数据目录只许一个服务：两个服务共用一个 AICUT_HOME，各自在内存里拿着项目，会互相覆盖。
 * 锁里记着谁拿着（进程号 + 启动时间，和 base/leftovers.ts 一样防进程号被重用）和它在哪个端口。
 */

const box = mkdtempSync(join(tmpdir(), "aicut-data-lock-"));
const kids: ReturnType<typeof spawnTracked>[] = [];
afterAll(() => {
  for (const k of kids) k.kill("SIGKILL");
  rmSync(box, { recursive: true, force: true });
});

let n = 0;
const dir = () => join(box, `d${n++}`);
const lockOf = (d: string) => join(d, "server.lock");
/** a live process as a holder, with its real start time */
function liveHolder(port = 4999): { holder: LockHolder; kill: () => void } {
  const child = spawnTracked("/bin/sleep", ["30"], { stdio: "ignore" });
  kids.push(child);
  const startedAt = startedProcesses().find((p) => p.pid === child.pid)!.startedAt;
  return { holder: { pid: child.pid!, startedAt, port }, kill: () => child.kill("SIGTERM") };
}
const hold = (d: string, h: unknown) => { rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); writeFileSync(lockOf(d), typeof h === "string" ? h : JSON.stringify(h)); };

describe("数据目录锁", { timeout: 30_000 }, () => {
  it("没人拿着：拿到，锁里是自己；放手后锁没了", async () => {
    const d = dir();
    const r = await takeDataLock(d, { port: 4800 });
    expect(r.ok).toBe(true);
    expect(JSON.parse(readFileSync(lockOf(d), "utf8"))).toMatchObject({ pid: process.pid, port: 4800 });
    if (r.ok) r.release();
    expect(existsSync(lockOf(d))).toBe(false);
  });

  it("被一个在回应的服务拿着：马上拒绝，说清楚是哪个进程、哪个端口", async () => {
    const d = dir();
    const { holder } = liveHolder(4811);
    hold(d, holder);
    const t0 = Date.now();
    const r = await takeDataLock(d, { port: 4800, answers: async () => true });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain(`正被另一个 ${PRODUCT.name} 服务使用（进程 ${holder.pid}，端口 4811）`);
    expect(Date.now() - t0, "不等").toBeLessThan(3000);
    expect(JSON.parse(readFileSync(lockOf(d), "utf8")).pid, "别人的锁没动").toBe(holder.pid);
  });

  it("拿着的服务正在关（进程还在，不回应了）：等它退出再拿（替换服务、MCP 拉起都走这条）", async () => {
    const d = dir();
    const { holder, kill } = liveHolder();
    hold(d, holder);
    setTimeout(kill, 800);
    const t0 = Date.now();
    const r = await takeDataLock(d, { port: 4800, answers: async () => false, waitMs: 10_000 });
    expect(r.ok).toBe(true);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(700);
    if (r.ok) r.release();
  });

  it("一直不退：等够时限就拒绝", async () => {
    const d = dir();
    const { holder } = liveHolder();
    hold(d, holder);
    const r = await takeDataLock(d, { port: 4800, answers: async () => false, waitMs: 600 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/不回应了/);
  });

  for (const [what, make] of [
    ["拿着的进程已经没了（崩了留下的锁）", async () => ({ pid: 999_991, startedAt: Date.now() - 60_000, port: 4719 })],
    ["进程号被别的程序重用了（启动时间对不上）", async () => ({ ...liveHolder().holder, startedAt: Date.now() - 3_600_000 })],
    ["锁文件读不出来", async () => "{\"pid\":"],
  ] as const) {
    it(`${what}：接管`, async () => {
      const d = dir();
      hold(d, await make());
      const r = await takeDataLock(d, { port: 4800, answers: async () => true });
      expect(r.ok).toBe(true);
      expect(JSON.parse(readFileSync(lockOf(d), "utf8")).pid).toBe(process.pid);
      if (r.ok) r.release();
    });
  }

  it("两个同时接管一把死锁：只有一个拿到", async () => {
    const d = dir();
    hold(d, { pid: 999_992, startedAt: Date.now() - 60_000, port: 4719 });
    // the second one stands in for another process: same pid here, so its lock is told apart by the port it wrote
    const [a, b] = await Promise.all([takeDataLock(d, { port: 4801, waitMs: 1500, answers: async () => true }), takeDataLock(d, { port: 4802, waitMs: 1500, answers: async () => true })]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
  });
});
