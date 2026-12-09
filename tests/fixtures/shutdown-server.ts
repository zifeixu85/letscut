// A stand-in server for tests/process-shutdown.test.ts: the real shutdown sequence (src/server/base/shutdown.ts), a
// few processes started the way the server starts them, and every pid written to OUT for the test to check (and to
// clean up if something goes wrong). MODE: "tree" (a process that starts another, like an agent and its tool; and a
// plain one through run()), "stubborn" (ignores SIGTERM), "finishing" (a task past noStopFromHere that needs 1 s),
// "record" (a tree, kept on disk in RUN the way index.ts does it; the test then kills this server with SIGKILL).
import { writeFileSync } from "node:fs";
import { keepProcessRecord } from "../../src/server/base/leftovers.ts";
import { stopOnSignals } from "../../src/server/base/shutdown.ts";
import { TaskRunner } from "../../src/server/base/tasks/runner.ts";
import { run, spawnTracked, startedProcesses } from "../../src/server/process.ts";

const OUT = process.env.OUT!;
const MODE = process.env.MODE ?? "tree";
const GRACE = Number(process.env.GRACE ?? 2000);
const runner = new TaskRunner();
stopOnSignals({ close: () => {}, tasks: runner }, GRACE);

const pids: Record<string, number | number[] | string> = { server: process.pid };
const say = () => writeFileSync(OUT, JSON.stringify(pids));

if (MODE === "record") keepProcessRecord(process.env.RUN!);
if (MODE === "tree" || MODE === "stubborn" || MODE === "record") {
  void run("/bin/sleep", ["60"], { nice: true }).catch(() => {});
  const script = MODE === "stubborn" ? 'trap "" TERM; sleep 60 & echo $!; wait' : "sleep 60 & echo $!; wait";
  const parent = spawnTracked("/bin/sh", ["-c", script], { stdio: ["ignore", "pipe", "ignore"] });
  parent.stdout.setEncoding("utf8").on("data", (d: string) => { pids.grandchild = Number(d.trim()); say(); });
  pids.parent = parent.pid!;
}
if (MODE === "finishing") {
  runner.define<undefined, void>("copy", {
    run: async (ctx) => {
      ctx.noStopFromHere();
      pids.copying = "yes";
      say();
      await new Promise((r) => setTimeout(r, 1000));
      writeFileSync(`${OUT}.copied`, "whole");
    },
  });
  runner.start("copy", { topic: "t", label: "拷到导出文件夹", input: undefined });
}
setTimeout(() => {
  pids.kids = startedProcesses().map((p) => p.pid);
  say();
}, 300);
setInterval(() => {}, 60_000);
