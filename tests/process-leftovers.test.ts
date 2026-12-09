import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { psStart, reapLeftovers, runsCommand } from "../src/server/base/leftovers.ts";
import { spawnTracked, startedProcesses } from "../src/server/process.ts";

/**
 * 步骤 D：服务端崩了、被 SIGKILL，它起的进程还在跑；下次启动时结束它们。「进程还在、启动时间对得上、
 * 可执行文件也对得上」（再加上它还带着自己那一组）都满足才结束它的组；记录读不出来、格式不对就整份不管；宁可漏杀也不能错杀。
 * 测试起的每个进程都在 afterAll 里按 PID 兜底清掉。
 */

const box = mkdtempSync(join(tmpdir(), "aicut-leftovers-"));
const TSX = join(process.cwd(), "node_modules/.bin/tsx");
const FIXTURE = join(process.cwd(), "tests/fixtures/shutdown-server.ts");
const everyPid = new Set<number>();
const kids: ChildProcess[] = [];

afterAll(() => {
  for (const pid of everyPid) { try { process.kill(-pid, "SIGKILL"); } catch { /* no such group */ } try { process.kill(pid, "SIGKILL"); } catch { /* ended */ } }
  for (const k of kids) k.kill("SIGKILL");
  rmSync(box, { recursive: true, force: true });
});

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (ok: () => boolean, ms: number): Promise<void> => {
  const t0 = Date.now();
  while (!ok()) { if (Date.now() - t0 > ms) throw new Error(`${ms} ms 里没等到`); await new Promise((r) => setTimeout(r, 50)); }
};

/** a process started here, as the server starts them (its own group), with the time it was written down */
function sleeper(): { pid: number; startedAt: number } {
  const child = spawnTracked("/bin/sleep", ["60"], { stdio: "ignore" });
  kids.push(child);
  everyPid.add(child.pid!);
  return { pid: child.pid!, startedAt: startedProcesses().find((p) => p.pid === child.pid)!.startedAt };
}

/** a pid nothing runs under now */
async function deadPid(): Promise<number> {
  const child = spawn("/usr/bin/true", [], { stdio: "ignore" });
  await new Promise((r) => child.once("exit", r));
  return child.pid!;
}

describe("核对用的两样", () => {
  it("ps 的启动时间按本地时间读；不是那个样子的不算", () => {
    expect(psStart("Fri Nov 13 18:41:36 2026")).toBe(new Date(2026, 10, 13, 18, 41, 36).getTime());
    expect(psStart(" Mon Feb  2 09:05:07 2026 ")).toBe(new Date(2026, 1, 2, 9, 5, 7).getTime());
    expect(psStart("13 Nov 18:41")).toBeNaN();
  });

  it("程序对得上：命令行就是它、以它开头、或由解释器跑它（脚本）；名字只是包含它的不算", () => {
    expect(runsCommand("/opt/homebrew/bin/ffmpeg -i a.mov out.mp4", "/opt/homebrew/bin/ffmpeg")).toBe(true);
    expect(runsCommand("node /Users/x/.nvm/bin/codex exec --json", "/Users/x/.nvm/bin/codex")).toBe(true);
    expect(runsCommand("/Applications/Sample Editor.app/Contents/MacOS/Sample Editor --render job.json", "/Applications/Sample Editor.app/Contents/MacOS/Sample Editor")).toBe(true);
    expect(runsCommand("/opt/homebrew/bin/ffmpeg-helper -x", "/opt/homebrew/bin/ffmpeg")).toBe(false);
    expect(runsCommand("/usr/bin/yes", "/bin/sleep")).toBe(false);
  });
});

describe("启动时结束上次留下的进程", { timeout: 40_000 }, () => {
  it("服务端被 SIGKILL：它起的进程（经 nice 起的、和进程再起的）下次启动时都结束，记录删掉", async () => {
    const run = join(box, "run-crash");
    const out = join(box, "crash.json");
    const w = spawn(TSX, [FIXTURE], { env: { ...process.env, OUT: out, MODE: "record", RUN: run }, stdio: "ignore" });
    kids.push(w);
    let pids: Record<string, unknown> = {};
    await until(() => {
      try { pids = JSON.parse(readFileSync(out, "utf8")) as Record<string, unknown>; } catch { return false; }
      for (const v of Object.values(pids)) for (const p of [v].flat()) if (typeof p === "number") everyPid.add(p);
      return "kids" in pids && "grandchild" in pids;
    }, 20_000);
    const server = pids.server as number;
    const file = join(run, `processes-${server}.json`);
    await until(() => { try { return (JSON.parse(readFileSync(file, "utf8")) as { processes: unknown[] }).processes.length >= 2; } catch { return false; } }, 5000);
    const left = [...(pids.kids as number[]), pids.grandchild as number];

    process.kill(server, "SIGKILL");
    await until(() => !alive(server), 5000);
    await new Promise((r) => setTimeout(r, 300));
    for (const p of left) expect(alive(p), `服务端没了，进程 ${p} 还在跑（这就是要清的）`).toBe(true);
    const record = JSON.parse(readFileSync(file, "utf8")) as { processes: Array<{ cmd: string }> };
    expect(record.processes.map((p) => p.cmd).sort(), "经 nice 起的记的是真正跑的程序").toEqual(["/bin/sh", "/bin/sleep"]);

    const reaped = await reapLeftovers(run, 2000);
    expect(reaped.map((r) => r.cmd).sort()).toEqual(["/bin/sh", "/bin/sleep"]);
    await until(() => left.every((p) => !alive(p)), 3000);
    expect(readdirSync(run), "记录删掉了").toEqual([]);
  });

  it("对不上的一个都不动：时间不对、程序不对、不带自己那一组、服务端还在、记录读不出来、版本不认识；对得上的那个照样结束", async () => {
    const run = join(box, "run-checks");
    mkdirSync(run, { recursive: true });
    const gone = await deadPid();
    const wrongTime = sleeper();
    const wrongProgram = sleeper();
    const right = sleeper();
    // a sleep started by a shell: in the shell's group, not leading one of its own
    const sh = spawnTracked("/bin/sh", ["-c", "sleep 60 & echo $!; wait"], { stdio: ["ignore", "pipe", "ignore"] });
    kids.push(sh);
    everyPid.add(sh.pid!);
    const inner = await new Promise<number>((r) => sh.stdout!.setEncoding("utf8").once("data", (d: string) => r(Number(d.trim()))));
    everyPid.add(inner);
    const entry = (p: { pid: number; startedAt: number }, cmd = "/bin/sleep") => ({ pid: p.pid, cmd, startedAt: p.startedAt });
    const write = (server: { pid: number; startedAt: number }, processes: unknown[], version = 1) =>
      writeFileSync(join(run, `processes-${server.pid}.json`), JSON.stringify({ schemaVersion: version, server: entry(server, "/usr/local/bin/node"), processes }));

    write({ pid: gone, startedAt: Date.now() }, [
      entry({ pid: wrongTime.pid, startedAt: wrongTime.startedAt - 3_600_000 }),
      entry(wrongProgram, "/usr/bin/yes"),
      { pid: inner, cmd: "sleep", startedAt: Date.now() },
      entry(right),
    ]);
    // a server still running (the right pid, started then): its processes are its own
    const runningServer = sleeper();
    const itsOwn = sleeper();
    write(runningServer, [entry(itsOwn)]);
    // cannot be read, and a version this code does not know: nothing in them is acted on
    const inBroken = sleeper();
    writeFileSync(join(run, "processes-999991.json"), `{"schemaVersion":1,"server":{"pid":1},"processes":[${JSON.stringify(entry(inBroken))}`);
    const inNewer = sleeper();
    write({ pid: 999992, startedAt: Date.now() }, [entry(inNewer)], 2);

    const reaped = await reapLeftovers(run, 2000);
    expect(reaped.map((r) => r.pid)).toEqual([right.pid]);
    await until(() => !alive(right.pid), 3000);
    for (const [what, pid] of [["时间不对", wrongTime.pid], ["程序不对", wrongProgram.pid], ["不带自己那一组", inner], ["服务端还在", itsOwn.pid], ["记录读不出来", inBroken.pid], ["版本不认识", inNewer.pid]] as const) {
      expect(alive(pid), `${what}：不该结束`).toBe(true);
    }
    expect(existsSync(join(run, `processes-${runningServer.pid}.json`)), "还在跑的服务端的记录留着").toBe(true);
    expect(existsSync(join(run, `processes-${gone}.json`))).toBe(false);
  });
});
