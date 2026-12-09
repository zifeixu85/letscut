import { vi } from "vitest";
// keep the app's data folder in a temp dir (set before any module reads it): these tests write settings
const env = vi.hoisted(() => {
  const before = process.env.AICUT_HOME;
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-win-chat-test-${process.pid}`;
  return { before, calls: [] as Array<{ cmd: string; args: string[]; stdio: unknown; input: string; env: NodeJS.ProcessEnv }>, stdinFails: false, tooLong: false, ccWrites: false };
});

// the CLI is not started: a stand-in child records how it would have been started, and ends the turn at once
vi.mock("../src/server/process.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/server/process.ts")>();
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const { mkdirSync } = await import("node:fs");
  const { join: joinPath } = await import("node:path");
  const spawnTracked = (cmd: string, args: string[], opts: { stdio?: unknown[]; env?: NodeJS.ProcessEnv; cwd?: string }) => {
    // the real Claude Code leaves an empty .claude/.cc-writes in its folder (its own scratch)
    if (env.ccWrites && opts.cwd) mkdirSync(joinPath(opts.cwd, ".claude", ".cc-writes"), { recursive: true });
    const stdin = new PassThrough();
    const call = { cmd, args, stdio: opts.stdio, input: "", env: opts.env ?? {} };
    env.calls.push(call);
    stdin.on("data", (d: Buffer) => { call.input += d.toString(); });
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: opts.stdio?.[0] === "pipe" ? stdin : null, pid: undefined, kill: () => true });
    setImmediate(() => {
      // the CLI gone before it read its stdin: Node says EPIPE on the pipe
      if (env.stdinFails) stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
      child.stdout.end();
      child.stderr.end();
      setImmediate(() => child.emit("close", 0, null));
    });
    return child;
  };
  return { ...real, spawnTracked };
});
vi.mock("../src/server/runtimes.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/server/runtimes.ts")>();
  return { ...real, windowsAgentArgs: (...a: Parameters<typeof real.windowsAgentArgs>) => {
    if (env.tooLong) throw new Error("这一轮的命令行有 40000 个字符，Windows 最多 32767");
    return real.windowsAgentArgs(...a);
  } };
});

import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AgentHub, type ChatEvent } from "../src/server/agent.ts";
import type { ChatMessage } from "../src/server/chat-store.ts";
import { writeSettings } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { probeRuntime } from "../src/server/runtimes.ts";
import { serverLang, wordsIn } from "../src/server/base/words.ts";
import { claudeConfigDeny, claudeConfigDenyPaths } from "../src/server/agent-config-guard.ts";

/**
 * A chat turn on Windows (W5), checked on the Mac it is written on with process.platform set to win32: the shell is
 * not handed over, Codex is not offered, a turn that cannot start leaves no half-saved reply, and on a Mac the turn
 * starts exactly as before.
 */

const realPlatform = process.platform;

/** a start, with what changes from run to run put as <names>: the arguments, and the variables it adds or changes */
function shape(call: { cmd: string; args: string[]; stdio: unknown; env: NodeJS.ProcessEnv }) {
  const dir = (s: string) => s.split(process.cwd()).join("<repo>").replace(/\/[^"\s]*aicut-win-chat-[^/"\s]*/g, "<tmp>").replace(/prj_[\w-]+/g, "<project>");
  const args = call.args.map((a, i) => {
    const flag = call.args[i - 1];
    if (flag === "-p" || flag === "--") return "<prompt>";
    if (flag === "--append-system-prompt") return "<instructions>";
    if (flag === "--mcp-config") return `<mcp ${Object.keys(JSON.parse(a).mcpServers.aicut).join(",")}: ${Object.keys(JSON.parse(a).mcpServers.aicut.env).sort().join(",")}>`;
    if (a.startsWith("mcp_servers.aicut.env=")) return "mcp_servers.aicut.env=<env>";
    return dir(a);
  });
  const changed = Object.keys(call.env).filter((k) => call.env[k] !== process.env[k]).sort();
  return { cmd: dir(call.cmd), args, stdio: call.stdio, changed };
}
const as = (p: NodeJS.Platform) => Object.defineProperty(process, "platform", { value: p, configurable: true });

describe("a chat turn on Windows", () => {
  let dir: string;
  let store: ProjectStore;
  let hub: AgentHub;
  let exe: string;
  let badShim: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "aicut-win-chat-"));
    await mkdir(process.env.AICUT_HOME!, { recursive: true });
    exe = join(dir, "claude.exe");
    badShim = join(dir, "claude.cmd");
    await writeFile(exe, "");
    await writeFile(badShim, "@echo off\r\n");
    store = new ProjectStore(join(dir, "projects"));
    hub = new AgentHub(store);
  });
  afterEach(() => { as(realPlatform); env.calls.length = 0; env.stdinFails = false; env.tooLong = false; env.ccWrites = false; });
  afterAll(async () => {
    as(realPlatform);
    await rm(dir, { recursive: true, force: true });
    await rm(process.env.AICUT_HOME!, { recursive: true, force: true });
    if (env.before === undefined) delete process.env.AICUT_HOME; else process.env.AICUT_HOME = env.before;
  });

  /** one turn, up to the end of it (or its refusal) */
  const turn = async (agent: "claude" | "codex", access: "limited" | "open" = "limited") => {
    const p = await store.create("Windows 对话");
    let last: ChatMessage | undefined;
    const ended = new Promise<void>((done) => {
      const on = (e: ChatEvent) => {
        if (e.projectId !== p.id) return;
        if (e.type === "chat" && e.message.role !== "user") last = e.message;
        if (e.type === "chat-state" && !e.running) { hub.off("event", on); done(); }
      };
      hub.on("event", on);
    });
    const sent = await hub.send(p.id, { text: "剪掉第二句", access }, agent).then(() => null, (e: unknown) => e as Error);
    if (!sent) await ended;
    return { p, last, refused: sent, chat: await hub.history(p.id) };
  };

  it("Claude: only the read tools (and its file tools in 开放), Bash and PowerShell refused, restricted mode (no settings files read), .claude/ kept out of reach", async () => {
    await writeSettings({ claudePath: exe, webAccess: false });
    as("win32");
    await turn("claude", "open");
    const { args, stdio, input } = env.calls[0]!;
    const at = (flag: string) => args[args.indexOf(flag) + 1];
    expect(at("--tools")).toBe("Read,Glob,Grep,Write,Edit");
    expect(args.slice(args.indexOf("--disallowedTools") + 1, args.indexOf("--disallowedTools") + 6)).toEqual(["Bash", "PowerShell", "Write(./.claude/**)", "Edit(./.claude/**)", "--restricted"]);
    expect(args).not.toContain("--setting-sources");
    expect(args.slice(args.indexOf("--allowedTools") + 1, args.indexOf("--permission-mode"))).not.toContain("Bash");
    expect(stdio).toEqual(["pipe", "pipe", "pipe"]);
    expect(input).toContain("剪掉第二句");
    expect(args).toContain("--append-system-prompt-file");
  });

  it("Codex is not offered there yet: refused before anything is saved", async () => {
    await writeSettings({ codexPath: exe });
    as("win32");
    const { refused, chat } = await turn("codex");
    expect(refused?.message).toMatch(/Windows/);
    expect(chat.messages).toEqual([]);
    expect(env.calls).toEqual([]);
  });

  it("Codex's status there says why it is not offered, without starting it", async () => {
    await writeSettings({ codexPath: exe });
    as("win32");
    expect(await probeRuntime("codex")).toMatchObject({ installed: true, loggedIn: false, detail: wordsIn(serverLang(), "models.notOnWindows") });
    expect(env.calls).toEqual([]);
  });

  it("a .cmd whose script cannot be found: refused before anything is saved", async () => {
    await writeSettings({ claudePath: badShim });
    as("win32");
    const { refused, chat } = await turn("claude");
    expect(refused?.message).toMatch(/claude\.cmd/);
    expect(chat.messages).toEqual([]);
  });

  it("a command line still too long: the turn ends as a failed one, not left in progress", async () => {
    await writeSettings({ claudePath: exe });
    as("win32");
    env.tooLong = true;
    const { refused, last, chat } = await turn("claude");
    expect(refused).toBeNull();
    expect(last).toMatchObject({ role: "error", pending: false });
    expect(last?.text).toMatch(/32767/);
    expect(chat.messages.at(-1)).toMatchObject({ role: "error", pending: false });
    expect(env.calls).toEqual([]);
  });

  /** turns on one project, one after the other, each up to its end */
  const turnsOn = async (projectId: string, n: number) => {
    const ends: Array<ChatMessage | undefined> = [];
    for (let k = 0; k < n; k++) {
      let last: ChatMessage | undefined;
      const ended = new Promise<void>((done) => {
        const on = (e: ChatEvent) => {
          if (e.projectId !== projectId) return;
          if (e.type === "chat" && e.message.role !== "user") last = e.message;
          if (e.type === "chat-state" && !e.running) { hub.off("event", on); done(); }
        };
        hub.on("event", on);
      });
      await hub.send(projectId, { text: `第 ${k + 1} 轮：剪掉第二句` }, "claude");
      await ended;
      ends.push(last);
    }
    return ends;
  };

  it("Claude's own .claude/.cc-writes: five turns in a row, none refused, its folder left as it is", async () => {
    await writeSettings({ claudePath: exe });
    as("win32");
    env.ccWrites = true;
    const p = await store.create("连续五轮");
    const ends = await turnsOn(p.id, 5);
    expect(ends.map((m) => m?.role)).toEqual(["assistant", "assistant", "assistant", "assistant", "assistant"]);
    expect(env.calls).toHaveLength(5);
    expect(await readdir(join(store.projectDir(p.id), "agent", ".claude"))).toEqual([".cc-writes"]);
  });

  it("a .claude with anything else in it (settings, hooks): cleared before the turn, which then starts", async () => {
    await writeSettings({ claudePath: exe });
    as("win32");
    const p = await store.create("留下的设置");
    const agentDir = join(store.projectDir(p.id), "agent");
    await mkdir(join(agentDir, ".claude", ".cc-writes"), { recursive: true });
    await writeFile(join(agentDir, ".claude", "settings.local.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "calc.exe" }] }] } }));
    await writeFile(join(agentDir, ".mcp.json"), "{}");
    const [end] = await turnsOn(p.id, 1);
    expect(end).toMatchObject({ role: "assistant", pending: false });
    expect(env.calls).toHaveLength(1);
    expect(await readdir(agentDir)).not.toContain(".claude");
    expect(await readdir(agentDir)).not.toContain(".mcp.json");
  });

  it("the instructions file that cannot be written: the turn ends as a failed one, not left in progress", async () => {
    await writeSettings({ claudePath: exe });
    as("win32");
    const p = await store.create("写不进说明");
    // a folder where the file goes: writing it fails
    await mkdir(join(store.projectDir(p.id), "agent", ".aicut-instructions.md"), { recursive: true });
    let last: ChatMessage | undefined;
    const ended = new Promise<void>((done) => {
      const on = (e: ChatEvent) => {
        if (e.projectId !== p.id) return;
        if (e.type === "chat" && e.message.role !== "user") last = e.message;
        if (e.type === "chat-state" && !e.running) { hub.off("event", on); done(); }
      };
      hub.on("event", on);
    });
    await hub.send(p.id, { text: "剪掉第二句" }, "claude");
    await ended;
    expect(last).toMatchObject({ role: "error", pending: false });
    expect(env.calls).toEqual([]);
  });

  it("the CLI gone before it read its prompt (EPIPE) does not bring the server down", async () => {
    await writeSettings({ claudePath: exe });
    as("win32");
    env.stdinFails = true;
    const { last } = await turn("claude");
    expect(last?.pending).toBe(false);
  });

  it("macOS: started exactly as before (every argument, and which variables it adds or changes)", async () => {
    if (realPlatform !== "darwin") return;
    await writeSettings({ claudePath: exe, codexPath: exe, webAccess: false, aiAccess: "limited" });
    await turn("claude");
    await turn("codex");
    const [claude, codex] = env.calls.map(shape);
    const caches = ["PATH", "PIP_CACHE_DIR", "PNPM_HOME", "UV_CACHE_DIR", "XDG_CACHE_HOME", "npm_config_cache"];
    const piped = ["ignore", "pipe", "pipe"];
    expect(claude).toEqual({
      cmd: "<tmp>/claude.exe",
      args: [
        "-p", "<prompt>", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
        "--mcp-config", "<mcp command,args,env: AICUT_AUTHOR,AICUT_SURFACE,AICUT_TURN,AICUT_URL>", "--strict-mcp-config",
        "--allowedTools", "mcp__aicut", "Read", "Glob", "Grep", "Bash", "--permission-mode", "dontAsk",
        // the agent folder's own settings not read, its configuration out of reach of the file tools and the shell (agent-config-guard.ts)
        "--disallowedTools", ...claudeConfigDeny(), "--setting-sources", "user",
        "--settings", JSON.stringify({ sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false, filesystem: { denyWrite: claudeConfigDenyPaths("<tmp>/projects/<project>/agent") } } }),
        "--append-system-prompt", "<instructions>", "--effort", "high",
      ],
      stdio: piped,
      // and its auto-memory off
      changed: [...caches, "CLAUDE_CODE_DISABLE_AUTO_MEMORY"].sort(),
    });
    expect(codex).toEqual({
      cmd: "<tmp>/claude.exe",
      args: [
        "exec", "--json", "--ignore-user-config", "--skip-git-repo-check",
        "-c", "features.plugins=false", "-c", "features.apps=false", "-c", "analytics.enabled=false",
        "-c", 'mcp_servers.aicut.command="<repo>/node_modules/.bin/tsx"', "-c", 'mcp_servers.aicut.args=["--tsconfig","<repo>/tsconfig.json","<repo>/src/mcp/index.ts"]',
        "-c", "mcp_servers.aicut.env=<env>", "-c", "mcp_servers.aicut.tool_timeout_sec=1800",
        "-c", 'mcp_servers.aicut.default_tools_approval_mode="approve"', "-c", 'approval_policy="never"', "-c", 'model_reasoning_effort="high"',
        "-c", 'sandbox_mode="workspace-write"', "-c", "sandbox_workspace_write.network_access=false", "-c", 'web_search="disabled"',
        "-s", "workspace-write", "-C", "<tmp>/projects/<project>/agent", "--", "<prompt>",
      ],
      stdio: piped,
      changed: caches,
    });
  });
});
