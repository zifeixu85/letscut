// Opens the test window, records only that window for 10 s at 60 fps, stops through stdin, prints the result.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const [electron, rec, win] = process.argv.slice(2);
const w = spawn(electron, [win], { stdio: "ignore", env: { ...process.env, ELECTRON_RUN_AS_NODE: "" } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let id = null;
for (let i = 0; i < 30 && !id; i++) {
  await sleep(500);
  const src = JSON.parse(execFileSync(rec, ["sources"]).toString());
  id = src.windows.find((x) => x.title === "Screen recording self-test")?.id ?? null;
}
if (!id) { console.log("window not found"); w.kill(); process.exit(1); }
const out = mkdtempSync(join(tmpdir(), "rec-selftest-"));
const r = spawn(rec, ["record", "--out", out, "--window", String(id), "--fps", "60", "--max-seconds", "30"], { stdio: ["pipe", "pipe", "inherit"] });
let buf = ""; const events = [];
r.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l) events.push(JSON.parse(l)); } });
await sleep(10500);
r.stdin.write(JSON.stringify({ cmd: "stop" }) + "\n");
await new Promise((res) => r.on("close", res));
w.kill();
const stopped = events.find((e) => e.event === "stopped");
console.log(JSON.stringify({ started: events.find((e) => e.event === "started"), errors: events.filter((e) => e.event === "error"), tracks: stopped?.meta?.tracks, ended: stopped?.reason, out }));
