import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from "node:child_process";
import { basename } from "node:path";
import { AppError } from "./base/app-error.ts";
import { pools, type PoolKind } from "./base/pool.ts";
import { BUNDLED } from "./config.ts";
import { systemTool } from "./base/system32.ts";

export interface RunResult { stdout: string; stderr: string; code: number }

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  input?: string;
  /** reject when exit code != 0 (default true) */
  check?: boolean;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  /** run at low CPU priority (background renders and encodes), so the editor stays responsive */
  nice?: boolean;
  /**
   * take a slot in the app-wide process pool for its whole life (src/server/base/pool.ts): heavy encodes "ffmpeg",
   * offscreen renderers "electron", Codex / Claude "ai". Waiting for a slot ends early when `signal` aborts.
   */
  pool?: PoolKind;
  /**
   * keep stdout for the result (default true). false: the caller only reads it as it comes (onStdout: progress lines,
   * a renderer's status); nothing is kept and no limit applies
   */
  keepStdout?: boolean;
  /** most characters of stdout kept (default STDOUT_LIMIT); past it the program is stopped and run() fails */
  maxStdout?: number;
  /** Windows: the arguments go to the program as they are, not quoted by Node (explorer.exe's /select,"…") */
  verbatim?: boolean;
}

/**
 * What run() keeps of a program's stdout, at most. The biggest kept on purpose is a local AI's JSON stream (Codex
 * --json, Claude stream-json with partial messages: a few MB); a program writing pictures or sound to stdout must go
 * through spawnTracked and read it as a stream instead.
 */
export const STDOUT_LIMIT = 64 * 1024 * 1024;

/** 中止后等子进程自己退出的最长时间，过了就 SIGKILL（Electron 收到 SIGTERM 会走一段正常退出） */
export const KILL_GRACE_MS = 5_000;

function abortError(signal: AbortSignal): Error {
  // 和 Node 自己的 AbortError 同名同码：调用方按 e.name === "AbortError" 认中止
  return Object.assign(new Error("The operation was aborted", { cause: signal.reason }), { name: "AbortError", code: "ABORT_ERR" });
}

/**
 * 跑一个子进程。中止（signal）时先发 SIGTERM，等它真的退出了才 reject：调用方 finally 里会删掉子进程
 * 还在读的临时文件（任务文件、输出目录），提前删会让子进程启动到一半读不到文件。
 */
/** The Keychain tool: what the platform key and the user's own vendor keys are kept in. */
export const SECURITY_BIN = "/usr/bin/security";

/**
 * `AICUT_KEYCHAIN=none`: the Keychain reads as empty and nothing is written to it (every `security` call answers 44,
 * 「item not found」, without starting it). The tests set it for every file (tests/arch-setup-all.ts), so no test ever
 * reads or changes the user's real Keychain. A packaged app ignores it.
 */
const noKeychain = (cmd: string): boolean => cmd === SECURITY_BIN && process.env.AICUT_KEYCHAIN === "none" && !BUNDLED;

// ---------------------------------------------------------------- the processes this server started

/**
 * one started process, its own process group (pgid = its pid). `exe`: the program it runs once started: `nice` replaces
 * itself with the program it was given, so what ps shows (and base/leftovers.ts checks) is that program
 */
interface Started { pid: number; cmd: string; exe: string; startedAt: number; child: ChildProcess }
const started = new Map<number, Started>();
/** told whenever the list changes (base/leftovers.ts keeps it on disk, for the next start after a crash) */
const listeners = new Set<() => void>();
const changed = (): void => { for (const l of listeners) l(); };

/** call `fn` whenever a started process is added or ends; returns a function that stops calling it */
export function onStartedChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Start a process the way every part of the server does: in a process
 * group of its own (`detached`), so what it starts in turn (nice → ffmpeg, an Electron renderer's helpers, the tools
 * Codex or Claude run) is stopped with it; and kept in a list until it exits, so the server, when it stops, ends only
 * what it started itself (stopChildren), never anything found by name. Same options and result as spawn().
 */
export const spawnTracked = ((cmd: string, argsOrOptions?: readonly string[] | SpawnOptions, maybeOptions?: SpawnOptions): ChildProcess => {
  const args = Array.isArray(argsOrOptions) ? (argsOrOptions as readonly string[]) : [];
  const options = (Array.isArray(argsOrOptions) ? maybeOptions : (argsOrOptions as SpawnOptions | undefined)) ?? {};
  // Windows has no process groups (detached opens a console window there instead): hidden, and ended as a tree
  const child = spawn(cmd, args, { ...options, ...(process.platform === "win32" ? { windowsHide: true } : { detached: true }) });
  const pid = child.pid;
  if (pid) {
    const exe = cmd === "/usr/bin/nice" && args[0] === "-n" && args[2] ? args[2] : cmd;
    started.set(pid, { pid, cmd, exe, startedAt: Date.now(), child });
    const gone = () => { if (started.delete(pid)) changed(); };
    child.once("exit", gone);
    child.once("error", gone);
    changed();
  }
  return child;
}) as typeof spawn; // the same call forms and stream types as spawn()

/**
 * Send `signal` to a started process's whole group; false when there is none left (on Windows: true once asked).
 * `sync`: Windows waits for taskkill, only while this process exits (nothing asynchronous runs then).
 */
export function signalGroup(pid: number, signal: NodeJS.Signals, opts: { sync?: boolean } = {}): boolean {
  if (process.platform === "win32") return endTreeOnWindows(pid, opts.sync === true);
  try { process.kill(-pid, signal); return true; } catch {
    // no group (it already ended, or never led one): the process itself, if it is still there
    try { process.kill(pid, signal); return true; } catch { return false; }
  }
}

/**
 * Windows has neither process groups nor SIGTERM (a kill there ends the process at once, with no clean-up of its own):
 * taskkill ends the process and everything it started (/T), at once (/F), for SIGTERM and SIGKILL alike. It is started
 * and left to run, so the server's event loop goes on while a tree is ended; waited for only while the server exits.
 */
function endTreeOnWindows(pid: number, sync: boolean): boolean {
  const args = ["/pid", String(pid), "/T", "/F"];
  if (sync) return spawnSync(systemTool("taskkill"), args, { windowsHide: true, stdio: "ignore" }).status === 0;
  // taskkill missing or refused: the process was gone already or is not ours to end; the SIGKILL that follows asks again
  spawn(systemTool("taskkill"), args, { windowsHide: true, stdio: "ignore" }).on("error", () => {});
  return true;
}

/** the processes this server started that are still running (for stopping them, and for tests) */
export function startedProcesses(): Array<{ pid: number; cmd: string; exe: string; startedAt: number }> {
  return [...started.values()].map(({ pid, cmd, exe, startedAt }) => ({ pid, cmd, exe, startedAt }));
}

/**
 * The server is stopping: every process it started (and what they started) gets SIGTERM, then up to `graceMs` to end;
 * whatever is left gets SIGKILL. Resolves once none is left (or after the SIGKILL).
 */
export async function stopChildren(graceMs = KILL_GRACE_MS): Promise<void> {
  const left = [...started.values()];
  if (!left.length) return;
  for (const s of left) signalGroup(s.pid, "SIGTERM");
  const gone = Promise.all(left.map((s) => (s.child.exitCode !== null || s.child.signalCode !== null ? Promise.resolve() : new Promise<void>((r) => s.child.once("exit", () => r())))));
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([gone, new Promise<void>((r) => { timer = setTimeout(r, graceMs); })]);
  clearTimeout(timer);
  for (const s of started.values()) signalGroup(s.pid, "SIGKILL");
}

// the last word, whatever ends this process (an uncaught error, process.exit elsewhere): nothing it started outlives it
process.on("exit", () => {
  for (const s of started.values()) signalGroup(s.pid, "SIGKILL", { sync: true });
});

const PROGRAM_NAMES: Record<string, string> = { ffmpeg: "FFmpeg", ffprobe: "FFprobe", whisper: "Whisper", "whisper-cli": "Whisper", blender: "Blender", node: "Node" };
/** a program as people know it: its name, never where it is installed */
export function programName(cmd: string): string {
  const base = basename(cmd).replace(/\.(exe|sh|cjs|mjs|js)$/i, "");
  return PROGRAM_NAMES[base.toLowerCase()] ?? base;
}

export function run(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  if (noKeychain(cmd)) {
    const result = { stdout: "", stderr: "security: The specified item could not be found in the keychain. (AICUT_KEYCHAIN=none)", code: 44 };
    return (opts.check ?? true) ? Promise.reject(new Error(`${cmd} 退出码 44: ${result.stderr}`)) : Promise.resolve(result);
  }
  return opts.pool ? pools[opts.pool].use(() => spawnRun(cmd, args, opts), opts.signal) : spawnRun(cmd, args, opts);
}

function spawnRun(cmd: string, args: string[], opts: RunOptions): Promise<RunResult> {
  return new Promise((resolvePromise, reject) => {
    const signal = opts.signal;
    if (signal?.aborted) { reject(abortError(signal)); return; }
    const [bin, argv] = opts.nice && process.platform !== "win32" ? ["/usr/bin/nice", ["-n", "10", cmd, ...args]] : [cmd, args];
    const child = spawnTracked(bin, argv, { cwd: opts.cwd, env: opts.env ?? process.env, stdio: ["pipe", "pipe", "pipe"], ...(opts.verbatim ? { windowsVerbatimArguments: true } : {}) });
    let stdout = "";
    let stderr = "";
    let aborted = false;
    let tooMuch = false;
    const keep = opts.keepStdout ?? true;
    const limit = opts.maxStdout ?? STDOUT_LIMIT;
    let killTimer: NodeJS.Timeout | undefined;
    const onAbort = () => {
      aborted = true;
      // the whole group: what it started goes too
      if (child.pid) signalGroup(child.pid, "SIGTERM"); else child.kill("SIGTERM");
      killTimer = setTimeout(() => { if (child.pid) signalGroup(child.pid, "SIGKILL"); else child.kill("SIGKILL"); }, KILL_GRACE_MS);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const done = () => { signal?.removeEventListener("abort", onAbort); clearTimeout(killTimer); };
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
      opts.onStdout?.(d);
      if (!keep || tooMuch) return;
      stdout += d;
      // more than anyone reads as a whole: stop it rather than hold it all, or hand back a cut-off half
      if (stdout.length > limit) {
        tooMuch = true;
        stdout = "";
        if (child.pid) signalGroup(child.pid, "SIGKILL"); else child.kill("SIGKILL");
      }
    });
    child.stderr.setEncoding("utf8").on("data", (d: string) => { opts.onStderr?.(d); stderr += d; if (stderr.length > 200_000) stderr = stderr.slice(-100_000); });
    child.on("error", (e) => { done(); reject(e); });
    child.on("close", (code) => {
      done();
      if (aborted && signal) { reject(abortError(signal)); return; }
      if (tooMuch) { reject(new AppError("errors.outputTooLarge", { program: programName(cmd) }, { status: 500, detail: `${cmd} 的输出超过 ${limit} 个字符，已停止` })); return; }
      const result = { stdout, stderr, code: code ?? -1 };
      // people read the program's name and exit code; the path and what it printed stay in `message` for the log and callers
      if ((opts.check ?? true) && result.code !== 0) reject(new AppError("errors.programFailed", { program: programName(cmd), code: result.code }, { detail: `${cmd} 退出码 ${result.code}: ${stderr.slice(-800)}`, status: 500 }));
      else resolvePromise(result);
    });
    if (opts.input !== undefined) {
      // Windows: a CLI that ends before reading its prompt makes this EPIPE; how it ended ("close") is the answer
      if (process.platform === "win32") child.stdin.on("error", () => {});
      child.stdin.end(opts.input);
    } else child.stdin.end();
  });
}
