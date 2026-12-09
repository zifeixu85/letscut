import { vi } from "vitest";
// keep the app's data folder in a temp dir (set before any module reads it): these tests write settings
const env = vi.hoisted(() => {
  const before = process.env.AICUT_HOME;
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-login-failure-test-${process.pid}`;
  return { before, script: { lines: [] as unknown[], stderr: "", code: 0 as number | null } };
});

// the CLI is not started: a stand-in child prints what the real one prints, so this stays in the quick group
vi.mock("../src/server/process.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/server/process.ts")>();
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const spawnTracked = () => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), pid: undefined, kill: () => true });
    const { lines, stderr, code } = env.script;
    setImmediate(() => {
      for (const l of lines) child.stdout.write(`${typeof l === "string" ? l : JSON.stringify(l)}\n`);
      if (stderr) child.stderr.write(stderr);
      child.stdout.end();
      child.stderr.end();
      setImmediate(() => child.emit("close", code, null));
    });
    return child;
  };
  // the status checks: the CLI's own status says it is signed in (as Claude Code's does while its refresh token is dead)
  const run = async (_cmd: string, args: string[]) => {
    if (args[0] === "--version") return { stdout: "2.1.325 (Claude Code)\n", stderr: "", code: 0 };
    if (args[0] === "auth") return { stdout: JSON.stringify({ loggedIn: true }), stderr: "", code: 0 };
    if (args[0] === "login") return { stdout: "Logged in using ChatGPT\n", stderr: "", code: 0 };
    throw new Error(`not a status check: ${args.join(" ")}`);
  };
  return { ...real, spawnTracked, run };
});

import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentHub, type ChatEvent } from "../src/server/agent.ts";
import { forgetRefusedLogins } from "../src/server/agent-failure.ts";
import { probeRuntime } from "../src/server/runtimes.ts";
import { setLangPref, wordsIn } from "../src/server/base/words.ts";
import type { ChatMessage } from "../src/server/chat-store.ts";
import { writeSettings } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";

const EXPIRED = "Failed to authenticate: OAuth session expired and could not be refreshed";

/** What Claude Code prints with `-p --output-format stream-json` when its login is no longer good. */
const claudeLoginExpired = () => ({
  lines: [
    { type: "system", subtype: "init", session_id: "ses_x", model: "claude-opus-5-5" },
    { type: "assistant", session_id: "ses_x", error: "authentication_failed", message: { role: "assistant", content: [{ type: "text", text: EXPIRED }] } },
    { type: "result", subtype: "success", is_error: true, session_id: "ses_x", result: EXPIRED, usage: { input_tokens: 0, output_tokens: 0 } },
  ],
  stderr: "",
  code: 1,
});

describe("a turn the local AI refused because its login is no longer good", () => {
  let dir: string;
  let store: ProjectStore;
  let hub: AgentHub;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "aicut-login-failure-"));
    await mkdir(process.env.AICUT_HOME!, { recursive: true });
    // the path only has to exist: nothing is started
    await writeSettings({ claudePath: process.execPath, codexPath: process.execPath, codexModel: "model-for-test" });
    store = new ProjectStore(join(dir, "projects"));
    hub = new AgentHub(store);
  });

  afterAll(async () => {
    setLangPref(undefined);
    await rm(dir, { recursive: true, force: true });
    await rm(process.env.AICUT_HOME!, { recursive: true, force: true });
    if (env.before === undefined) delete process.env.AICUT_HOME; else process.env.AICUT_HOME = env.before;
  });

  /** One turn with the stand-in output, up to its last message. */
  const turn = async (agent: "claude" | "codex", script: typeof env.script): Promise<ChatMessage> => {
    env.script = script;
    const p = await store.create("登录过期");
    let last: ChatMessage | undefined;
    const ended = new Promise<void>((done) => {
      const on = (e: ChatEvent) => {
        if (e.projectId !== p.id) return;
        if (e.type === "chat" && e.message.role !== "user") last = e.message;
        if (e.type === "chat-state" && !e.running) { hub.off("event", on); done(); }
      };
      hub.on("event", on);
    });
    await hub.send(p.id, { text: "剪一下" }, agent);
    await ended;
    return last!;
  };

  it("Claude Code: says it in words and how to log in again, not the CLI's English sentence", async () => {
    const m = await turn("claude", claudeLoginExpired());
    expect(m.role).toBe("error");
    expect(m.text).not.toContain("Failed to authenticate");
    expect(m.text).toBe(wordsIn("zh", "models.loginFailed", { name: "Claude Code", command: "claude auth login" }));
  });

  it("Codex: its failed turn (an event on stdout, nothing on stderr) is a login failure too", async () => {
    const m = await turn("codex", {
      lines: [
        { type: "thread.started", thread_id: "thr_x" },
        { type: "turn.started" },
        { type: "error", message: "Your access token could not be refreshed because your refresh token has expired. Please log out and sign in again." },
        { type: "turn.failed", error: { message: "Your access token could not be refreshed because your refresh token has expired. Please log out and sign in again." } },
      ],
      stderr: "",
      code: 1,
    });
    expect(m.role).toBe("error");
    expect(m.text).toBe(wordsIn("zh", "models.loginFailed", { name: "Codex", command: "codex login" }));
  });

  it("follows the app's language", async () => {
    setLangPref("en");
    try {
      const m = await turn("claude", claudeLoginExpired());
      expect(m.text).toBe(wordsIn("en", "models.loginFailed", { name: "Claude Code", command: "claude auth login" }));
      expect(m.text).not.toMatch(/\p{Script=Han}/u);
    } finally {
      setLangPref(undefined);
    }
  });

  it("another error Claude Code reports is a failed turn with its reason, not an AI reply", async () => {
    const m = await turn("claude", {
      lines: [
        { type: "system", subtype: "init", session_id: "ses_y", model: "claude-opus-5-5" },
        { type: "result", subtype: "success", is_error: true, session_id: "ses_y", result: "API Error: 500 Internal server error" },
      ],
      stderr: "",
      code: 1,
    });
    expect(m.role).toBe("error");
    expect(m.text).toContain("Claude Code");
    expect(m.text).toContain("API Error: 500 Internal server error");
  });

  it("a usage limit says so in words", async () => {
    const m = await turn("claude", {
      lines: [
        { type: "system", subtype: "init", session_id: "ses_z", model: "claude-opus-5-5" },
        { type: "assistant", session_id: "ses_z", error: "rate_limit", message: { role: "assistant", content: [{ type: "text", text: "Claude AI usage limit reached" }] } },
        { type: "result", subtype: "success", is_error: true, session_id: "ses_z", result: "Claude AI usage limit reached" },
      ],
      stderr: "",
      code: 1,
    });
    expect(m.role).toBe("error");
    expect(m.text).toBe(wordsIn("zh", "models.limitFailed", { name: "Claude Code" }));
  });

  it("a reply that only talks about logging in stays the AI's reply", async () => {
    const m = await turn("claude", {
      lines: [
        { type: "system", subtype: "init", session_id: "ses_w", model: "claude-opus-5-5" },
        { type: "result", subtype: "success", is_error: false, session_id: "ses_w", result: "登录页的那段已经剪掉了（login 画面）" },
      ],
      stderr: "",
      code: 0,
    });
    expect(m.role).toBe("assistant");
    expect(m.text).toBe("登录页的那段已经剪掉了（login 画面）");
  });
  it("a turn that failed for another reason is not said to be a login, whatever its stderr logs mention", async () => {
    const m = await turn("codex", {
      lines: [
        { type: "thread.started", thread_id: "thr_n" },
        { type: "turn.failed", error: { message: "stream disconnected before completion: error sending request" } },
      ],
      stderr: "2026-11-16T05:12:01.123Z INFO codex_core::auth: loaded ChatGPT login\nWARN aicut tool: platform api key missing\n",
      code: 1,
    });
    expect(m.role).toBe("error");
    expect(m.text).toContain("stream disconnected before completion");
    expect(m.text).not.toContain("codex login");
  });

  describe("the status after a turn refused for its login, while the CLI's own status still says signed in", () => {
    const ok = { lines: [{ type: "system", subtype: "init", session_id: "ses_ok" }, { type: "result", is_error: false, session_id: "ses_ok", result: "好" }], stderr: "", code: 0 };

    it("says not signed in, and why, until a turn of that AI goes through", async () => {
      forgetRefusedLogins();
      expect((await probeRuntime("claude")).loggedIn).toBe(true);
      await turn("claude", claudeLoginExpired());
      const after = await probeRuntime("claude");
      expect(after.loggedIn).toBe(false);
      expect(after.detail).toBe(wordsIn("zh", "models.refused", { command: "claude auth login" }));
      // the other AI is not touched
      expect((await probeRuntime("codex")).loggedIn).toBe(true);
      // the page's checks (focus, polling) ask again and again: that does not wipe it
      expect((await probeRuntime("claude")).loggedIn).toBe(false);
      expect((await turn("claude", ok)).role).toBe("assistant");
      expect((await probeRuntime("claude")).loggedIn).toBe(true);
    });

    it("「重新检测」 forgets it, so the user can try again", async () => {
      forgetRefusedLogins();
      await turn("codex", {
        lines: [{ type: "turn.failed", error: { message: "Your access token could not be refreshed because your refresh token has expired." } }],
        stderr: "",
        code: 1,
      });
      expect((await probeRuntime("codex")).loggedIn).toBe(false);
      forgetRefusedLogins();
      expect((await probeRuntime("codex")).loggedIn).toBe(true);
    });

    it("a turn that failed for another reason does not mark it", async () => {
      forgetRefusedLogins();
      await turn("claude", { lines: [{ type: "result", is_error: true, result: "API Error: 529 Overloaded" }], stderr: "auth: token loaded", code: 1 });
      expect((await probeRuntime("claude")).loggedIn).toBe(true);
    });
  });
});
