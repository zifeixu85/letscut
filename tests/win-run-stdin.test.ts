import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * A prompt handed on stdin (Windows: the batch text tasks, src/server/runtimes.ts runAgentTurn) to a CLI that ends
 * before reading it: writing to the closed pipe is EPIPE, which with nothing listening brings the whole server down.
 * There the program's own exit is the answer. (A stand-in program: nothing is started.)
 */

vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  const { EventEmitter } = await import("node:events");
  const { PassThrough, Writable } = await import("node:stream");
  const spawn = () => {
    // a pipe whose reader is gone: every write fails the way Node reports it
    const stdin = new Writable({ write: (_c, _e, cb) => cb(Object.assign(new Error("write EPIPE"), { code: "EPIPE", errno: -32, syscall: "write" })) });
    const child = Object.assign(new EventEmitter(), { stdin, stdout: new PassThrough(), stderr: new PassThrough(), pid: undefined, exitCode: null, signalCode: null, kill: () => true });
    setTimeout(() => { child.stdout.end(); child.stderr.end(); child.exitCode = 3 as never; child.emit("exit", 3, null); child.emit("close", 3, null); }, 20);
    return child;
  };
  return { ...real, spawn: spawn as never };
});
const { run } = await import("../src/server/process.ts");

const real = process.platform;
const as = (p: NodeJS.Platform) => Object.defineProperty(process, "platform", { value: p, configurable: true });
afterEach(() => as(real));

describe("run() with input, the program gone before reading it", () => {
  it("Windows: answers with how the program ended, the server stays up", async () => {
    as("win32");
    const r = await run("claude.exe", ["-p"], { input: "提示词".repeat(20_000), check: false });
    expect(r.code).toBe(3);
  });
});
