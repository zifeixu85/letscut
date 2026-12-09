import { vi } from "vitest";
// the app's data folder and a home of its own (Codex's model cache is read from it), set before any module reads them
const env = vi.hoisted(() => {
  const before = { home: process.env.HOME, aicut: process.env.AICUT_HOME };
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-agent-models-test-${process.pid}`;
  process.env.AICUT_HOME = `${root}/data`;
  process.env.HOME = `${root}/home`;
  return { before, root };
});
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { modelName, nameIn, optionLabel } from "../src/core/agent-models.ts";
import { AgentHub, listModels, type ChatEvent } from "../src/server/agent.ts";
import { claudeFallback, codexModels, forgetClaudeVersion, noteClaudeTurn } from "../src/server/agent-models.ts";
import { writeSettings } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { readUsage } from "../src/server/usage.ts";

afterAll(async () => {
  await rm(env.root, { recursive: true, force: true });
  if (env.before.home === undefined) delete process.env.HOME; else process.env.HOME = env.before.home;
  if (env.before.aicut === undefined) delete process.env.AICUT_HOME; else process.env.AICUT_HOME = env.before.aicut;
});

describe("model names (names only, no judgments)", () => {
  it("reads a Claude id the list does not name", () => {
    expect(["claude-fable-5-2", "claude-opus-4-6", "claude-sonnet-5", "claude-haiku-4-5-20251001", "claude-opus-4-6[1m]", "opus", "opus[1m]", "fable", "gpt-6.1-sol"].map(modelName))
      .toEqual(["Fable 5.2", "Opus 4.6", "Sonnet 5", "Haiku 4.5", "Opus 4.6 (1M)", "Opus", "Opus (1M)", "Fable", "gpt-6.1-sol"]);
  });

  it("writes an alias with the version it ran as, and nothing it has not seen", () => {
    expect(optionLabel({ id: "fable", name: "Fable", alias: true, now: "claude-fable-5-1" })).toBe("Fable · 现在是 Fable 5.1");
    expect(optionLabel({ id: "fable", name: "Fable", alias: true })).toBe("Fable");
    expect(nameIn([{ id: "gpt-6.1-sol", name: "GPT-6.1 Sol" }], "gpt-6.1-sol")).toBe("GPT-6.1 Sol");
    expect(nameIn([], "claude-fable-5-3")).toBe("Fable 5.3");
  });

  it("offers Claude's aliases, the known ids with Fable 5.2, and any id seen in a turn", () => {
    const list = claudeFallback({ fable: "claude-fable-5-1" }, ["claude-fable-5-2", "claude-opus-6"]);
    expect(list.map((o) => [o.id, o.name, o.now ?? ""])).toEqual([
      ["opus", "Opus", ""], ["sonnet", "Sonnet", ""], ["haiku", "Haiku", ""], ["fable", "Fable", "claude-fable-5-1"],
      ["claude-opus-5-5", "Opus 5.5", ""], ["claude-sonnet-5-5", "Sonnet 5.5", ""], ["claude-haiku-5-5", "Haiku 5.5", ""],
      ["claude-fable-5-2", "Fable 5.2", ""], ["claude-fable-5-1", "Fable 5.1", ""], ["claude-opus-6", "Opus 6", ""],
    ]);
  });
});

describe("Codex: its own list, else the one read last time", () => {
  it("reads ~/.codex/models_cache.json without its descriptions, and keeps it for when it is gone", async () => {
    const cache = join(process.env.HOME!, ".codex", "models_cache.json");
    await mkdir(join(process.env.HOME!, ".codex"), { recursive: true });
    await writeFile(cache, JSON.stringify({ models: [
      { slug: "gpt-6.1-sol", display_name: "GPT-6.1 Sol", description: "Best for hard work" },
      { slug: "gpt-6-luna", description: "Fast" },
      { slug: "old", visibility: "hide" },
    ] }));
    const live = await codexModels.models();
    expect(live.models).toEqual([{ id: "gpt-6.1-sol", name: "GPT-6.1 Sol" }, { id: "gpt-6-luna", name: "gpt-6-luna" }]);
    await rm(cache);
    expect((await codexModels.models()).models).toEqual(live.models);
  });
});

describe("Claude: what an alias really runs as, read from the turn", { timeout: 30_000 }, () => {
  const dir = join(env.root, "cli");
  const versionFile = join(dir, "version");
  const argsFile = join(dir, "args");
  let store: ProjectStore;
  let hub: AgentHub;

  beforeAll(async () => {
    await mkdir(dir, { recursive: true });
    await mkdir(process.env.AICUT_HOME!, { recursive: true });
    await writeFile(versionFile, "2.1.316 (Claude Code)");
    // stands in for Claude Code: --version says its version; a turn says in its init message which model it runs (an
    // alias resolved), and lists a small helper model first in modelUsage, as the real one can
    const claude = join(dir, "claude.sh");
    await writeFile(claude, `#!/bin/sh
if [ "$1" = "--version" ]; then cat '${versionFile}'; exit 0; fi
echo "$@" > '${argsFile}'
model=claude-opus-5-5
prev=""
for a in "$@"; do
  if [ "$prev" = "--model" ]; then case "$a" in fable) model=claude-fable-5-1;; *) model="$a";; esac; fi
  prev="$a"
done
printf '{"type":"system","subtype":"init","session_id":"ses_m","model":"%s","claude_code_version":"%s"}\\n' "$model" "$(cut -d' ' -f1 '${versionFile}')"
sleep 0.3
printf '{"type":"result","session_id":"ses_m","result":"好","total_cost_usd":0.5,"usage":{"input_tokens":5,"output_tokens":1},"modelUsage":{"claude-haiku-5-5":{},"%s":{}}}\\n' "$model"
`);
    await chmod(claude, 0o755);
    await writeSettings({ claudePath: claude, agent: "claude" });
    store = new ProjectStore(join(env.root, "projects"));
    hub = new AgentHub(store);
  });

  /** One turn asked for `model` ("" for the default): the model shown while it runs, and its ledger entry. */
  const turn = async (projectId: string, model: string) => {
    const shown: string[] = [];
    const ended = new Promise<void>((done) => {
      const on = (e: ChatEvent) => {
        if (e.type === "chat" && e.projectId === projectId && e.message.role === "assistant" && e.message.pending && e.message.model) shown.push(e.message.model);
        if (e.type === "chat-state" && e.projectId === projectId && !e.running) { hub.off("event", on); done(); }
      };
      hub.on("event", on);
    });
    await hub.send(projectId, { text: "剪一下" }, "claude", model || undefined);
    await ended;
    await vi.waitFor(async () => { expect((await readUsage(store.projectDir(projectId))).length).toBeGreaterThan(0); });
    return { shown, entry: (await readUsage(store.projectDir(projectId))).at(-1)! };
  };

  it("shows the model as the turn starts, keeps the turn's own model in the ledger, and remembers the alias", async () => {
    const p = await store.create("模型");
    const r = await turn(p.id, "fable");
    expect(await readFile(argsFile, "utf8")).toContain("--model fable");
    expect(r.shown[0]).toBe("claude-fable-5-1");
    expect(r.entry.model).toBe("claude-fable-5-1");
    const list = await listModels();
    expect(list.claude.find((o) => o.id === "fable")).toEqual({ id: "fable", name: "Fable", alias: true, now: "claude-fable-5-1" });
    expect(list.claude.map((o) => o.id)).toContain("claude-fable-5-2");
    // the default turn: what it ran as is said beside 「默认」
    await turn(p.id, "");
    expect((await listModels()).claudeDefaultNow).toBe("claude-opus-5-5");
  });

  it("runs a full id the list had not known, and offers it afterwards", async () => {
    const p = await store.create("新型号");
    const r = await turn(p.id, "claude-fable-5-3");
    expect(r.shown[0]).toBe("claude-fable-5-3");
    expect((await listModels()).claude.find((o) => o.id === "claude-fable-5-3")).toEqual({ id: "claude-fable-5-3", name: "Fable 5.3" });
  });

  it("forgets where the aliases pointed when Claude Code's version changes, and keeps the ids it saw", async () => {
    await writeFile(versionFile, "2.1.322 (Claude Code)");
    forgetClaudeVersion();
    const list = await listModels();
    expect(list.claude.find((o) => o.id === "fable")).toEqual({ id: "fable", name: "Fable", alias: true });
    expect(list.claudeDefaultNow).toBeUndefined();
    expect(list.claude.map((o) => o.id)).toContain("claude-fable-5-3");
    // a turn on the new version reads them again
    await noteClaudeTurn("fable", "claude-fable-5-2", "2.1.322");
    expect((await listModels()).claude.find((o) => o.id === "fable")?.now).toBe("claude-fable-5-2");
  });
});
