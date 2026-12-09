import { vi } from "vitest";
// keep the app's data folder in a temp dir (set before any module reads it): these tests write settings
const env = vi.hoisted(() => {
  const before = process.env.AICUT_HOME;
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-effort-test-${process.pid}`;
  return { before };
});
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { claudeEffortArgs, codexEffortArgs, DEFAULT_EFFORT, effortOf, REASONING_EFFORTS } from "../src/core/agent-effort.ts";
import { AgentHub, type ChatEvent, type ChatMessage } from "../src/server/agent.ts";
import { AppSettings, readSettings, writeSettings } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { runStructured } from "../src/server/structured.ts";
import { readUsage, summarize } from "../src/server/usage.ts";

// every turn starts a process: several to a test, slow on a busy machine
describe("how hard the in-app AI thinks (默认高，并且可以修改)", { timeout: 30_000 }, () => {
  let dir: string;
  let log: string;
  let cli: string;
  let store: ProjectStore;
  let hub: AgentHub;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "aicut-effort-"));
    await mkdir(process.env.AICUT_HOME!, { recursive: true });
    log = join(dir, "args.log");
    // stands in for both CLIs: writes down how it was started (prompts have line breaks, so separators of its own),
    // answers a one-shot call in the file after -o, and reports a million tokens
    cli = join(dir, "cli.sh");
    await writeFile(cli, `#!/bin/sh\nprintf '%s\\037' "$@" >> '${log}'\nprintf '\\036' >> '${log}'\nwhile [ $# -gt 0 ]; do [ "$1" = -o ] && printf '{"ok":true}' > "$2"; shift; done\nprintf '{"type":"item.started","item":{"id":"c1","type":"command_execution","command":"python dl.py"}}\\n{"type":"item.completed","item":{"id":"c1","type":"command_execution","command":"python dl.py","status":"failed"}}\\n'\nprintf '{"type":"turn.completed","usage":{"input_tokens":1000000,"cached_input_tokens":0,"output_tokens":0}}\\n'\n`);
    await chmod(cli, 0o755);
    await writeSettings({ codexPath: cli, claudePath: cli, codexModel: "model-for-test" });
    store = new ProjectStore(join(dir, "projects"));
    hub = new AgentHub(store);
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
    await rm(process.env.AICUT_HOME!, { recursive: true, force: true });
    if (env.before === undefined) delete process.env.AICUT_HOME; else process.env.AICUT_HOME = env.before;
  });

  /** One turn with the stub CLI: the arguments it was started with and the reply as saved. */
  const turn = async (agent: "codex" | "claude", flow?: "auto") => {
    await rm(log, { force: true });
    const p = await store.create("推理强度");
    const ended = new Promise<void>((done) => {
      const on = (e: ChatEvent) => { if (e.type === "chat-state" && e.projectId === p.id && !e.running) { hub.off("event", on); done(); } };
      hub.on("event", on);
    });
    await hub.send(p.id, { text: "剪一下", ...(flow ? { flow } : {}) }, agent);
    await ended;
    const args = (await readFile(log, "utf8")).split("\x1e")[0]!.split("\x1f");
    const chat = JSON.parse(await readFile(join(store.projectDir(p.id), "chat.json"), "utf8")) as { messages: ChatMessage[] };
    return { args, reply: chat.messages.find((m) => m.role === "assistant")! };
  };
  it("shows a Codex command as a step with its command and start time, however it exited", async () => {
    const { reply } = await turn("codex");
    expect(reply.tools).toMatchObject([{ name: "运行命令", status: "done", summary: "python dl.py" }]);
    expect(Date.parse(reply.tools![0]!.at!)).toBeGreaterThan(0);
  });

  it("a one-shot call with no model set runs, and is priced as, the model in the user's Codex config", async () => {
    const home = process.env.HOME;
    await mkdir(join(dir, ".codex"), { recursive: true });
    await writeFile(join(dir, ".codex", "config.toml"), 'model = "gpt-6.1-sol"\n');
    await writeSettings({ agent: "codex", codexPath: cli, codexModel: "" });
    await rm(log, { force: true });
    process.env.HOME = dir;
    try {
      await runStructured("看一下", z.object({ ok: z.boolean() }), { usage: { projectDir: dir, label: "字幕建议" } });
    } finally {
      process.env.HOME = home;
      await writeSettings({ codexModel: "model-for-test" });
    }
    const args = (await readFile(log, "utf8")).split("\x1e")[0]!.split("\x1f");
    // --ignore-user-config: without -m the call would run Codex's own default, not the model written in the ledger
    expect(args[args.indexOf("-m") + 1]).toBe("gpt-6.1-sol");
    const ledger = await readUsage(dir);
    expect(ledger).toMatchObject([{ kind: "agent", source: "codex", model: "gpt-6.1-sol", label: "字幕建议" }]);
    expect(summarize(ledger).agent).toMatchObject({ usd: 2 });
    expect(summarize(ledger).agent).not.toHaveProperty("unpriced");
  });

  const codexEffort = (args: string[]) => args.filter((a) => a.startsWith("model_reasoning_effort="));
  const claudeEffort = (args: string[]) => args[args.indexOf("--effort") + 1];

  it("thinks hard by default, in both modes and with both runtimes", async () => {
    expect((await readSettings()).reasoningEffort).toBeUndefined();
    expect(codexEffort((await turn("codex")).args)).toEqual(['model_reasoning_effort="high"']);
    expect(codexEffort((await turn("codex", "auto")).args)).toEqual(['model_reasoning_effort="high"']);
    expect(claudeEffort((await turn("claude")).args)).toBe("high");
  });

  it("follows the setting, for the next turn on", async () => {
    await writeSettings({ reasoningEffort: "low" });
    expect(codexEffort((await turn("codex", "auto")).args)).toEqual(['model_reasoning_effort="low"']);
    expect(claudeEffort((await turn("claude")).args)).toBe("low");
    // Codex calls the top level xhigh
    await writeSettings({ reasoningEffort: "max" });
    expect(codexEffort((await turn("codex")).args)).toEqual(['model_reasoning_effort="xhigh"']);
    expect(claudeEffort((await turn("claude")).args)).toBe("max");
  });

  it("writes down the model and effort each turn ran with", async () => {
    await writeSettings({ reasoningEffort: "medium" });
    expect((await turn("codex")).reply).toMatchObject({ agent: "codex", model: "model-for-test", effort: "medium" });
  });

  it("takes only the four levels, and reads anything else as the default", () => {
    expect(REASONING_EFFORTS.map((e) => AppSettings.parse({ reasoningEffort: e }).reasoningEffort)).toEqual(["low", "medium", "high", "max"]);
    expect(() => AppSettings.parse({ reasoningEffort: "extreme" })).toThrow();
    expect(effortOf(undefined)).toBe(DEFAULT_EFFORT);
    expect(effortOf("extreme")).toBe("high");
    expect(codexEffortArgs("max")).toEqual(["-c", 'model_reasoning_effort="xhigh"']);
    expect(claudeEffortArgs("medium")).toEqual(["--effort", "medium"]);
  });
});
