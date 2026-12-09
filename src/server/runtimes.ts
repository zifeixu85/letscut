import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { BUNDLED } from "./config.ts";
import { devAiBinary } from "./dev-ai.ts";
import { run, type RunOptions, type RunResult } from "./process.ts";
import { systemTool } from "./base/system32.ts";
import { readSettings } from "./services.ts";
import { AGENT_NAME, LOGIN_COMMAND, loginRefused } from "./agent-failure.ts";
import { serverLang, wordsIn } from "./base/words.ts";

export type AgentId = "codex" | "claude";

export interface RuntimeStatus {
  id: AgentId;
  name: string;
  path?: string;
  version?: string;
  installed: boolean;
  loggedIn: boolean;
  detail?: string;
}

const IS_WINDOWS = process.platform === "win32";

/** Candidate install locations, including nvm/Homebrew which a Finder-launched app's PATH usually lacks. */
function candidates(bin: string): string[] {
  if (IS_WINDOWS) return windowsCandidates(bin);
  const home = homedir();
  const out = [`/opt/homebrew/bin/${bin}`, `/usr/local/bin/${bin}`, join(home, ".local/bin", bin), join(home, ".claude/local", bin), join(home, ".bun/bin", bin), join(home, ".volta/bin", bin)];
  const nvm = join(home, ".nvm/versions/node");
  if (existsSync(nvm)) for (const v of readdirSync(nvm).sort().reverse()) out.push(join(nvm, v, "bin", bin));
  if (bin === "codex") out.push("/Applications/Codex.app/Contents/Resources/codex");
  return out;
}

/** Windows: the native installers' place (`~\.local\bin\<name>.exe`), then npm's global shims. */
function windowsCandidates(bin: string): string[] {
  const home = homedir();
  const appData = process.env.APPDATA ?? join(home, "AppData", "Roaming");
  const local = process.env.LOCALAPPDATA ?? join(home, "AppData", "Local");
  return [join(home, ".local", "bin", `${bin}.exe`), join(appData, "npm", `${bin}.cmd`), join(local, "Programs", bin, `${bin}.exe`)];
}

/** Windows: where.exe over the user's PATH; a real .exe first, an npm .cmd shim next. */
async function whereOnWindows(bin: string): Promise<string | undefined> {
  // where.exe missing or too slow: taken as not found here, and the usual install places are tried next
  const r = await run(systemTool("where"), [bin], { check: false, signal: AbortSignal.timeout(5000) }).catch(() => null);
  const found = (r?.stdout ?? "").split(/\r?\n/).map((s) => s.trim()).filter((p) => p && existsSync(p));
  return found.find((p) => /\.exe$/i.test(p)) ?? found.find((p) => /\.(cmd|bat)$/i.test(p));
}

async function loginShellWhich(bin: string): Promise<string | undefined> {
  if (IS_WINDOWS) return whereOnWindows(bin);
  const r = await run(process.env.SHELL ?? "/bin/zsh", ["-lc", `whence -p ${bin} 2>/dev/null || command -v ${bin}`], { check: false, signal: AbortSignal.timeout(5000) }).catch(() => null);
  const p = r?.stdout.trim().split("\n").pop();
  return p && p.startsWith("/") && existsSync(p) ? p : undefined;
}

/**
 * `AICUT_AGENT_LOOKUP=none` (tests/arch-setup-all.ts, every test file): the user's own Codex / Claude Code are never looked
 * for, not in the login shell (it reads the user's shell profile) and not where they are usually installed (a
 * quick test started `zsh` twice under load, the lookup a path took that the test had not stubbed; found, the real AI
 * would have run). Only a path set in the settings, or the dev stand-in, is used; a lookup is reported as a warning
 * with where it came from, and the test file fails on it. A packaged app ignores the switch.
 */
const noLookup = (): boolean => process.env.AICUT_AGENT_LOOKUP === "none" && !BUNDLED;

export async function resolveBinary(id: AgentId): Promise<string | undefined> {
  // a dev data folder (.aicut-dev/) runs the stand-in unless real AI was switched on there (src/server/dev-ai.ts)
  const fake = devAiBinary();
  if (fake) return fake;
  const s = await readSettings();
  const configured = id === "codex" ? s.codexPath : s.claudePath;
  if (configured && existsSync(configured)) return configured;
  if (noLookup()) {
    const from = (new Error().stack ?? "").split("\n").slice(2).filter((l) => l.includes("/src/") || l.includes("/tests/")).slice(0, 6).map((l) => l.trim()).join("\n");
    process.emitWarning(`测试里去找了本机 ${id}（没指定路径），没让它找：\n${from}`, { code: "AICUT_AGENT_LOOKUP" });
    return undefined;
  }
  return (await loginShellWhich(id)) ?? candidates(id).find((p) => existsSync(p));
}

/** PATH that includes the binary's own dir (node-based CLIs need `node` next to them). */
export function agentEnv(binPath: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  if (IS_WINDOWS) return windowsAgentEnv(binPath, extra);
  const dir = binPath.slice(0, binPath.lastIndexOf("/"));
  const path = [dir, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin", process.env.PATH ?? ""].join(":");
  // the platform key is for this server only: the AI's processes never inherit it
  const { AICUT_PLATFORM_KEY: _key, ...env } = process.env;
  return { ...env, PATH: path, ...extra };
}

/** Windows: the binary's folder first on the one PATH there is (its name may be spelled `Path`); no platform key. */
function windowsAgentEnv(binPath: string, extra: Record<string, string>): NodeJS.ProcessEnv {
  const { AICUT_PLATFORM_KEY: _key, ...env } = process.env;
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "Path";
  const { [key]: path, ...rest } = env;
  return { ...rest, [key]: [dirname(binPath), path ?? ""].join(delimiter), ...extra };
}

/**
 * How to start a CLI that was found. On Windows npm installs `.cmd` shims, which a program started without a shell
 * cannot run (EINVAL), and a shell would rewrite the prompt's quotes and newlines; so the script the shim calls is run
 * with this app's own Node instead. A shim whose script cannot be found is refused, never run through a shell.
 * Anywhere else, and for a real .exe, the path itself.
 */
export function launchable(binPath: string, platform: NodeJS.Platform = process.platform, read: (path: string) => string = (p) => readFileSync(p, "utf8")): { cmd: string; pre: string[]; env: Record<string, string> } {
  if (platform !== "win32" || !/\.(cmd|bat)$/i.test(binPath)) return { cmd: binPath, pre: [], env: {} };
  const script = shimTarget(binPath, read(binPath));
  if (!script) throw new Error(`认不出 ${binPath} 要运行的脚本，不经命令行外壳直接启动它会改坏提示词：请在设置里改填它的 .exe 或 .js`);
  return { cmd: process.execPath, pre: [script], env: BUNDLED ? { ELECTRON_RUN_AS_NODE: "1" } : {} };
}

/** the script an npm shim runs: the quoted `%~dp0\…\x.js` (or `%dp0%\…`) in it, next to the shim */
export function shimTarget(shimPath: string, text: string): string | undefined {
  const m = /"%~?dp0%?\\([^"]+\.(?:c|m)?js)"/i.exec(text);
  return m ? join(dirname(shimPath), ...m[1]!.split(/[\\/]/)) : undefined;
}

/** run() for a found CLI (its --version, its login status): through launchable on Windows, the path itself elsewhere */
export function runAgentCli(binPath: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  const l = launchable(binPath);
  return run(l.cmd, [...l.pre, ...args], { ...opts, env: { ...(opts.env ?? process.env), ...l.env } });
}

/**
 * run() a found CLI for one answer (src/server/structured.ts): exactly that on a Mac; on Windows through launchable,
 * with the prompt on stdin (windowsAgentArgs; these calls have no appended instructions).
 */
export function runAgentTurn(agent: AgentId, binPath: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  if (process.platform !== "win32") return run(binPath, args, opts);
  const l = launchable(binPath);
  const w = windowsAgentArgs(agent, args, { exe: l.cmd, pre: l.pre });
  return run(l.cmd, [...l.pre, ...w.args], { ...opts, input: w.input, env: { ...(opts.env ?? process.env), ...l.env } });
}

/** the most characters a Windows command line holds (CreateProcess) */
export const WINDOWS_ARGV_MAX = 32_767;

/**
 * How long a command line is once Windows gets it: each part as is, or (with a space, a tab, a quote, or empty) in
 * quotes with its quotes escaped and the backslashes before them doubled, as Node writes it; parts joined by spaces.
 */
export function commandLineLength(exe: string, args: string[]): number {
  const quoted = (a: string) => {
    if (a && !/[\s"]/.test(a)) return a.length;
    let n = 2;
    let slashes = 0;
    for (const ch of a) {
      if (ch === "\\") { slashes++; n++; continue; }
      if (ch === '"') n += slashes + 2; else n++;
      slashes = 0;
    }
    return n + slashes;
  };
  return [exe, ...args].reduce((n, a) => n + quoted(a), 0) + args.length;
}

/**
 * Windows: a command line holds 32767 characters, and a turn's prompt with Claude's ~24 000 characters of instructions
 * can be longer. So there the prompt goes on stdin (Codex reads it when the prompt is `-`; Claude's -p reads it when no
 * prompt follows): it is the user's turn either way. Claude's instructions go into a file it reads as the system prompt
 * (--append-system-prompt-file), so they keep the weight of a system prompt; Codex's are its AGENTS.md already. Still
 * too long after that: refused with the length, never cut. Returns the arguments, what to write to stdin, and the files
 * to write first.
 */
export function windowsAgentArgs(agent: AgentId, args: string[], o: { exe: string; pre?: string[]; instructionsFile?: string }): { args: string[]; input: string; files: Array<{ path: string; text: string }> } {
  let out: string[];
  let input: string;
  const files: Array<{ path: string; text: string }> = [];
  if (agent === "codex") {
    out = [...args.slice(0, -1), "-"];
    input = args.at(-1) ?? "";
  } else {
    const p = args.indexOf("-p");
    input = p >= 0 ? args[p + 1] ?? "" : "";
    out = p >= 0 ? [...args.slice(0, p + 1), ...args.slice(p + 2)] : [...args];
    const at = out.indexOf("--append-system-prompt");
    if (at >= 0 && o.instructionsFile) {
      files.push({ path: o.instructionsFile, text: out[at + 1] ?? "" });
      out = [...out.slice(0, at), "--append-system-prompt-file", o.instructionsFile, ...out.slice(at + 2)];
    }
  }
  const length = commandLineLength(o.exe, [...(o.pre ?? []), ...out]);
  if (length > WINDOWS_ARGV_MAX) throw new Error(`这一轮的命令行有 ${length} 个字符，Windows 最多 ${WINDOWS_ARGV_MAX}`);
  return { args: out, input, files };
}

export async function probeRuntime(id: AgentId): Promise<RuntimeStatus> {
  const name = AGENT_NAME[id];
  const path = await resolveBinary(id);
  if (!path) return { id, name, installed: false, loggedIn: false, detail: wordsIn(serverLang(), "models.missing", { id }) };
  // Windows: no Codex chat until its sandbox is confirmed there (agent-sandbox.ts codexChatOffered)
  if (id === "codex" && process.platform === "win32") return { id, name, path, installed: true, loggedIn: false, detail: wordsIn(serverLang(), "models.notOnWindows") };
  const env = agentEnv(path);
  const v = await runAgentCli(path, ["--version"], { env, check: false, signal: AbortSignal.timeout(10_000) }).catch(() => null);
  const version = v?.stdout.trim().split("\n")[0];
  if (!v || v.code !== 0) return { id, name, path, installed: false, loggedIn: false, detail: wordsIn(serverLang(), "models.broken") };
  const auth = id === "codex"
    ? await runAgentCli(path, ["login", "status"], { env, check: false, signal: AbortSignal.timeout(10_000) }).catch(() => null)
    : await runAgentCli(path, ["auth", "status"], { env, check: false, signal: AbortSignal.timeout(10_000) }).catch(() => null);
  const text = `${auth?.stdout ?? ""}${auth?.stderr ?? ""}`;
  const loggedIn = id === "codex" ? auth?.code === 0 && /logged in/i.test(text) : auth?.code === 0 && /"loggedIn"\s*:\s*true|logged in/i.test(text);
  // a stored login that the last turn found dead still reads 「logged in」 here (src/server/agent-failure.ts)
  if (loggedIn && loginRefused(id)) return { id, name, path, version, installed: true, loggedIn: false, detail: wordsIn(serverLang(), "models.refused", { command: LOGIN_COMMAND[id] }) };
  return { id, name, path, version, installed: true, loggedIn, detail: loggedIn ? undefined : wordsIn(serverLang(), "models.loggedOut", { command: LOGIN_COMMAND[id] }) };
}
