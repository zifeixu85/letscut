import { ChildProcess } from "node:child_process";
import { basename } from "node:path";
import { afterAll } from "vitest";

/**
 * The quick test group (vite.config.ts, project "unit") starts no child process: ffmpeg, Electron, Blender, a stub
 * agent script — anything that starts a process waits for the CPU under load and timed out at 5 s (three
 * tests that start ffmpeg were still in this group). Every process passes through ChildProcess.prototype.spawn
 * (spawn, execFile, exec, fork), so it is counted there; a test file that starts one fails here, saying where it belongs.
 */
const started: string[] = [];
/** where each was started from (the app's and the tests' own frames), so the message names the caller */
const callers = new Map<string, string>();
// not in Node's types, but every ChildProcess is started through it
const proto = ChildProcess.prototype as unknown as { spawn(this: ChildProcess, options: { file?: string }): unknown };
const original = proto.spawn;
proto.spawn = function spawnCounted(options) {
  const name = basename(String(options?.file ?? "?"));
  started.push(name);
  if (!callers.has(name)) callers.set(name, (new Error().stack ?? "").split("\n").slice(2).filter((l) => (l.includes("/src/") || l.includes("/tests/")) && !l.includes("arch-setup")).slice(0, 6).map((l) => l.trim()).join("\n"));
  return original.call(this, options);
};

afterAll(() => {
  if (!started.length) return;
  const counted = [...new Set(started)].map((b) => `${b} ×${started.filter((x) => x === b).length}`).join("、");
  const from = [...callers].map(([name, at]) => `${name}：\n${at || "（调用处不在 src、tests 里）"}`).join("\n\n");
  throw new Error(`这个测试文件起了子进程（${counted}）：把它加进 vite.config.ts 的 HEAVY_TESTS（起进程的测试在重型组里一个一个跑）\n${from}`);
});
