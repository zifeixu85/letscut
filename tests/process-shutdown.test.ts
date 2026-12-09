import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { run, spawnTracked, startedProcesses } from "../src/server/process.ts";

/**
 * 服务端停下时，它起的进程和这些进程再起的进程都结束：只结束自己起的（记在表里、按进程组），不按名字。
 * 起一个替身服务端（tests/fixtures/shutdown-server.ts，用的是真的收尾流程），只给它一个发 SIGTERM——就像按 PID
 * 停后台、或桌面壳退出时那样。测试起的每个进程都在 afterAll 里按 PID 兜底清掉，没过也不留孤儿。
 */

const box = mkdtempSync(join(tmpdir(), "aicut-shutdown-"));
const TSX = join(process.cwd(), "node_modules/.bin/tsx");
const FIXTURE = join(process.cwd(), "tests/fixtures/shutdown-server.ts");
const everyPid = new Set<number>();
const wrappers: ChildProcess[] = [];

afterAll(() => {
  // whatever happened: nothing this file started stays on the machine
  for (const pid of everyPid) { try { process.kill(-pid, "SIGKILL"); } catch { /* no such group: ended */ } try { process.kill(pid, "SIGKILL"); } catch { /* ended */ } }
  for (const w of wrappers) w.kill("SIGKILL");
  rmSync(box, { recursive: true, force: true });
});

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (ok: () => boolean, ms: number): Promise<number> => {
  const t0 = Date.now();
  while (!ok()) { if (Date.now() - t0 > ms) throw new Error(`${ms} ms 里没等到`); await new Promise((r) => setTimeout(r, 50)); }
  return Date.now() - t0;
};

/** start the stand-in server; resolves with the pids it wrote once all of them are known */
async function standIn(mode: string, grace: number, need: string[]): Promise<{ out: string; pids: Record<string, unknown> }> {
  const out = join(box, `${mode}-${Date.now()}.json`);
  const w = spawn(TSX, [FIXTURE], { env: { ...process.env, OUT: out, MODE: mode, GRACE: String(grace) }, stdio: "ignore" });
  wrappers.push(w);
  let pids: Record<string, unknown> = {};
  await until(() => {
    if (!existsSync(out)) return false;
    try { pids = JSON.parse(readFileSync(out, "utf8")) as Record<string, unknown>; } catch { return false; }
    for (const v of Object.values(pids)) for (const p of [v].flat()) if (typeof p === "number") everyPid.add(p);
    return need.every((k) => k in pids);
  }, 20_000);
  return { out, pids };
}

describe("服务端停下时结束自己起的进程", () => {
  it("起的进程自成一组（组号就是它自己）；正常做完的从表里消失，不受影响", async () => {
    const child = spawnTracked("/bin/sleep", ["2"], { stdio: "ignore" });
    everyPid.add(child.pid!);
    expect(execFileSync("/bin/ps", ["-o", "pgid=", "-p", String(child.pid)], { encoding: "utf8" }).trim()).toBe(String(child.pid));
    expect(startedProcesses().map((p) => p.pid)).toContain(child.pid);
    const r = await run("/bin/echo", ["做完了"]);
    expect(r.stdout.trim()).toBe("做完了");
    child.kill("SIGTERM");
    await until(() => !startedProcesses().some((p) => p.pid === child.pid), 3000);
  });

  it("只给服务端发 SIGTERM：它起的进程、和那些进程再起的进程（像 AI 和它跑的工具）都结束，服务端也退出", async () => {
    const { pids } = await standIn("tree", 2000, ["kids", "grandchild", "parent"]);
    const server = pids.server as number;
    const all = [...(pids.kids as number[]), pids.grandchild as number];
    expect(all.length).toBeGreaterThanOrEqual(3);
    for (const p of all) expect(alive(p), `进程 ${p} 一开始在跑`).toBe(true);
    process.kill(server, "SIGTERM");
    await until(() => !alive(server) && all.every((p) => !alive(p)), 6000);
  });

  it("不理 SIGTERM 的进程：等过收尾时间后被 SIGKILL", async () => {
    const { pids } = await standIn("stubborn", 1000, ["kids", "grandchild", "parent"]);
    const all = [...(pids.kids as number[]), pids.grandchild as number];
    process.kill(pids.server as number, "SIGTERM");
    const took = await until(() => all.every((p) => !alive(p)), 6000);
    expect(took).toBeGreaterThanOrEqual(900);
  });

  it("已经过了「从这里开始不能停」的活（往导出文件夹拷）：收尾时让它在宽限时间里做完", async () => {
    const { out, pids } = await standIn("finishing", 3000, ["copying"]);
    process.kill(pids.server as number, "SIGTERM");
    await until(() => !alive(pids.server as number), 8000);
    expect(readFileSync(`${out}.copied`, "utf8")).toBe("whole");
  });
});
