import { PRODUCT } from "../src/core/product.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/**
 * 真的服务端入口（src/server/index.ts）：同一个数据目录起第二个服务，它说清楚是谁占着、退出；第一个不受影响。
 * 装机替换（给旧的 SIGTERM 马上开新的）照旧能起来：新的等旧的放手。两个服务说的话都进了数据目录的 logs/server.log。
 */

const home = mkdtempSync(join(tmpdir(), "aicut-data-lock-server-"));
const TSX = join(process.cwd(), "node_modules/.bin/tsx");
const servers: ChildProcess[] = [];
afterAll(() => {
  for (const s of servers) if (s.exitCode === null) s.kill("SIGKILL");
  rmSync(home, { recursive: true, force: true });
});

const freePort = () => new Promise<number>((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => r(p)); }); });
const health = async (port: number): Promise<{ pid: number } | null> => {
  try { return (await (await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) })).json()) as { pid: number }; } catch { return null; }
};
const until = async <T>(get: () => Promise<T | null> | T | null, ms: number, what: string): Promise<T> => {
  const t0 = Date.now();
  for (;;) { const v = await get(); if (v) return v; if (Date.now() - t0 > ms) throw new Error(`${ms} ms 里没等到：${what}`); await new Promise((r) => setTimeout(r, 200)); }
};
function start(port: number): { child: ChildProcess; err: () => string; exited: Promise<number | null> } {
  const child = spawn(TSX, ["src/server/index.ts"], { env: { ...process.env, AICUT_HOME: home, AICUT_PORT: String(port) }, stdio: ["ignore", "ignore", "pipe"] });
  servers.push(child);
  let err = "";
  child.stderr!.setEncoding("utf8").on("data", (d: string) => { err += d; });
  return { child, err: () => err, exited: new Promise((r) => child.once("exit", (code) => r(code))) };
}

describe("一个数据目录只许一个服务（真入口）", { timeout: 90_000 }, () => {
  it("第二个服务说清楚是谁占着、退出；第一个照常；给第一个 SIGTERM 后马上起的新服务能起来", async () => {
    const [p1, p2, p3] = [await freePort(), await freePort(), await freePort()];
    const first = start(p1);
    const a = await until(() => health(p1), 40_000, "第一个服务起来");

    const second = start(p2);
    const code = await Promise.race([second.exited, new Promise<"timeout">((r) => setTimeout(() => r("timeout"), 40_000))]);
    expect(code).toBe(3);
    expect(second.err()).toContain(`正被另一个 ${PRODUCT.name} 服务使用（进程 ${a.pid}，端口 ${p1}）`);
    expect(await health(p1), "第一个还在").toMatchObject({ pid: a.pid });

    // the install flow: SIGTERM the old one, start the new one right away
    first.child.kill("SIGTERM");
    const third = start(p3);
    const c = await until(() => health(p3), 60_000, "替换上来的服务起来");
    expect(c.pid).not.toBe(a.pid);
    expect(await first.exited).toBe(0);
    third.child.kill("SIGTERM");
    await third.exited;

    // what both servers said is in the data folder's log; the refused one did not write into it
    const log = readFileSync(join(home, "logs", "server.log"), "utf8");
    expect(log).toContain(`服务启动：进程 ${a.pid}，端口 ${p1}`);
    expect(log).toContain(`服务启动：进程 ${c.pid}，端口 ${p3}`);
    expect(log).not.toContain(`端口 ${p2}`);
  });
});
