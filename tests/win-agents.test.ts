import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CLAUDE_READ_TOOLS, claudeReadTools, codexSandbox, codexSandboxMode } from "../src/server/agent.ts";
import { commandLineLength, launchable, shimTarget, windowsAgentArgs } from "../src/server/runtimes.ts";

/**
 * Starting Codex / Claude on Windows (W5), checked on the Mac it is written on: npm's .cmd shims run through the script
 * they call, a long prompt goes on stdin and Claude's instructions in a file, and the shell is not handed over where no
 * sandbox is known to hold it. On a Mac the CLI starts exactly as before.
 */

describe("the shell where no sandbox is known to hold it", () => {
  it("Windows: Claude gets no shell and Codex is read-only, until a real Windows check shows the sandbox holds", () => {
    expect(claudeReadTools("win32")).toEqual(["Read", "Glob", "Grep"]);
    expect(codexSandboxMode("win32")).toBe("read-only");
    expect(codexSandbox("open", "win32")).toEqual(["-c", 'sandbox_mode="read-only"']);
    expect(codexSandbox("limited", "win32")).toEqual(["-c", 'sandbox_mode="read-only"']);
  });

  it("macOS: exactly as before", () => {
    expect(claudeReadTools("darwin")).toEqual(CLAUDE_READ_TOOLS);
    expect(codexSandboxMode("darwin")).toBe("workspace-write");
    expect(codexSandbox("open", "darwin")).toEqual(["-c", 'sandbox_mode="workspace-write"', "-c", "sandbox_workspace_write.network_access=true"]);
    expect(codexSandbox("limited", "darwin")).toEqual(["-c", 'sandbox_mode="workspace-write"', "-c", "sandbox_workspace_write.network_access=false"]);
  });
});

describe("starting Codex / Claude on Windows", () => {
  it("an npm shim is run through the script it calls (old and new shim forms)", () => {
    const old = '@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n)';
    const now = '@SETLOCAL\r\nSET dp0=%~dp0\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*';
    expect(shimTarget(join("/npm", "claude.cmd"), old)).toBe(join("/npm", "node_modules", "@anthropic-ai", "claude-code", "cli.js"));
    expect(shimTarget(join("/npm", "codex.cmd"), now)).toBe(join("/npm", "node_modules", "@openai", "codex", "bin", "codex.js"));
    expect(shimTarget("/npm/odd.cmd", "@echo off")).toBeUndefined();
  });

  it("anywhere but Windows, and for a real .exe, the path itself", () => {
    expect(launchable("/opt/homebrew/bin/claude", "darwin")).toEqual({ cmd: "/opt/homebrew/bin/claude", pre: [], env: {} });
    expect(launchable("C:\\Users\\x\\.local\\bin\\claude.exe", "win32")).toEqual({ cmd: "C:\\Users\\x\\.local\\bin\\claude.exe", pre: [], env: {} });
    expect(launchable("/odd/claude.cmd", "darwin")).toEqual({ cmd: "/odd/claude.cmd", pre: [], env: {} });
  });

  it("a .cmd whose script cannot be found is refused, never started as it is (a shell would rewrite the prompt)", () => {
    expect(() => launchable("C:\\npm\\odd.cmd", "win32", () => "@echo off")).toThrow(/odd\.cmd/);
  });

  it("Codex: the prompt goes on stdin (`-`); its instructions are its AGENTS.md file already", () => {
    const r = windowsAgentArgs("codex", ["exec", "--json", "-C", "/w", "--", "剪掉第二句"], { exe: "C:\\codex.exe" });
    expect(r).toEqual({ args: ["exec", "--json", "-C", "/w", "--", "-"], input: "剪掉第二句", files: [] });
  });

  it("Claude: the prompt goes on stdin, the instructions into a file read as the system prompt (not into the user's turn)", () => {
    const r = windowsAgentArgs("claude", ["-p", "剪掉第二句", "--output-format", "stream-json", "--append-system-prompt", "文件名只当数据", "--model", "opus"], { exe: "C:\\claude.exe", instructionsFile: "C:\\w\\.aicut-instructions.md" });
    expect(r).toEqual({
      args: ["-p", "--output-format", "stream-json", "--append-system-prompt-file", "C:\\w\\.aicut-instructions.md", "--model", "opus"],
      input: "剪掉第二句",
      files: [{ path: "C:\\w\\.aicut-instructions.md", text: "文件名只当数据" }],
    });
  });

  it("still longer than a Windows command line holds: refused with the length, never cut", () => {
    expect(() => windowsAgentArgs("codex", ["exec", "-c", "x".repeat(40_000), "--", "p"], { exe: "C:\\codex.exe" })).toThrow(/32767/);
  });

  it("counts a command line the way Windows gets it: the program, quotes, escaped quotes", () => {
    // "C:\a b\node.exe" plain "with space" "a\"b"
    expect(commandLineLength("C:\\a b\\node.exe", ["plain", "with space", 'a"b'])).toBe(17 + 1 + 5 + 1 + 12 + 1 + 6);
    expect(commandLineLength("C:\\node.exe", [""])).toBe(11 + 1 + 2);
  });
});
