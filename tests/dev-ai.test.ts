import { PRODUCT } from "../src/core/product.ts";
import { vi } from "vitest";
// a data folder under .aicut-dev/, as the sessions' dev back ends use (set before any module reads it)
const env = vi.hoisted(() => {
  const before = process.env.AICUT_HOME;
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-dev-ai-test-${process.pid}`;
  process.env.AICUT_HOME = `${root}/.aicut-dev/home-test`;
  return { before, root };
});
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { modelName } from "../src/core/agent-models.ts";
import { AgentHub, listModels, type ChatEvent } from "../src/server/agent.ts";
import { DATA_ROOT, REPO_ROOT } from "../src/server/config.ts";
import { aiMode, FAKE_AI_BIN, isDevData } from "../src/server/dev-ai.ts";
import { probeRuntime, resolveBinary } from "../src/server/runtimes.ts";
import { writeSettings } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { runStructured } from "../src/server/structured.ts";
import { readUsage } from "../src/server/usage.ts";

const run = promisify(execFile);
const devAi = (...args: string[]) => run(process.execPath, [join(REPO_ROOT, "scripts", "dev-ai.mjs"), ...args]);
const cli = join(env.root, "cli.sh");
const log = join(env.root, "args.log");

beforeAll(async () => {
  await mkdir(DATA_ROOT, { recursive: true });
  // the real Codex / Claude Code as far as these tests go: writes down each start, answers {"ok":true} with some tokens
  await writeFile(cli, `#!/bin/sh
printf 'x\\n' >> '${log}'
claude=1
while [ $# -gt 0 ]; do [ "$1" = -o ] && { printf '{"ok":true}' > "$2"; claude=0; }; shift; done
if [ $claude = 1 ]; then printf '{"type":"result","structured_output":{"ok":true},"usage":{"input_tokens":10,"output_tokens":2}}\\n'
else printf '{"type":"turn.completed","usage":{"input_tokens":10,"cached_input_tokens":0,"output_tokens":2}}\\n'; fi
`);
  await chmod(cli, 0o755);
  await writeSettings({ codexPath: cli, claudePath: cli, codexModel: "model-for-test" });
});
afterAll(async () => {
  await rm(env.root, { recursive: true, force: true });
  delete process.env.AICUT_AI_CACHE;
  if (env.before === undefined) delete process.env.AICUT_HOME; else process.env.AICUT_HOME = env.before;
});

const starts = async () => (existsSync(log) ? (await readFile(log, "utf8")).split("\n").filter(Boolean).length : 0);

const Plan = z.object({
  title: z.string(),
  shots: z.array(z.object({ kind: z.enum(["code", "generate"]), seconds: z.number().min(1) })).min(2),
  note: z.string().optional(),
});

describe("a dev data folder runs the fake AI unless real AI is switched on", { timeout: 30_000 }, () => {
  beforeEach(async () => { await devAi("fake", DATA_ROOT); await rm(log, { force: true }); });

  it("starts the stand-in, which says it is fake, whatever the settings name", async () => {
    expect(isDevData()).toBe(true);
    expect(aiMode()).toBe("fake");
    expect(await resolveBinary("codex")).toBe(FAKE_AI_BIN);
    expect(await resolveBinary("claude")).toBe(FAKE_AI_BIN);
    expect(await probeRuntime("claude")).toMatchObject({ installed: true, loggedIn: true, version: "假AI（开发目录）" });
    expect(await probeRuntime("codex")).toMatchObject({ installed: true, loggedIn: true });
  });

  it("answers a structured call in the schema's shape, marked fake, for nothing, and keeps no cache", async () => {
    for (const agent of ["codex", "claude"] as const) {
      await writeSettings({ agent });
      const r = await runStructured("写个分镜", Plan);
      expect(r.title.startsWith("（假 AI）")).toBe(true);
      expect(r.shots).toEqual([{ kind: "code", seconds: 1 }, { kind: "code", seconds: 1 }]);
    }
    expect(await starts()).toBe(0);
    expect(existsSync(join(DATA_ROOT, "ai-cache"))).toBe(false);
  });

  it("answers a chat turn with one marked line; the fake model is named, and not offered as a Claude model", async () => {
    const store = new ProjectStore(join(DATA_ROOT, "projects"));
    const hub = new AgentHub(store);
    const p = await store.create("假 AI 对话");
    for (const agent of ["codex", "claude"] as const) {
      const ended = new Promise<void>((done) => {
        const on = (e: ChatEvent) => { if (e.type === "chat-state" && e.projectId === p.id && !e.running) { hub.off("event", on); done(); } };
        hub.on("event", on);
      });
      await hub.send(p.id, { text: "剪一下" }, agent);
      await ended;
      const last = (await hub.history(p.id)).messages.at(-1)!;
      expect(last.text).toContain("（假 AI）收到");
      if (agent === "claude") expect(last.model).toBe("fake-ai");
    }
    expect(modelName("fake-ai")).toBe("假 AI");
    expect((await listModels()).claude.map((o) => o.id)).not.toContain("fake-ai");
    expect((await readUsage(store.projectDir(p.id))).every((e) => !e.input && !e.output)).toBe(true);
  });
});

describe("dev-ai.mjs switches a dev folder, at once", { timeout: 30_000 }, () => {
  it("turns real AI on loudly, and back off", async () => {
    const on = await devAi("real", DATA_ROOT);
    expect(on.stdout).toContain("真 AI 已打开");
    expect(on.stdout).toContain(`node scripts/dev-ai.mjs fake ${DATA_ROOT}`);
    expect(aiMode()).toBe("real");
    expect(await resolveBinary("codex")).toBe(cli);
    expect((await devAi("status", DATA_ROOT)).stdout).toContain("真 AI");
    await devAi("fake", DATA_ROOT);
    expect(aiMode()).toBe("fake");
    expect(await resolveBinary("codex")).toBe(FAKE_AI_BIN);
  });

  it("refuses a folder that is not under .aicut-dev, and an unknown word", async () => {
    await expect(devAi("real", join(env.root, "Movies", PRODUCT.storage.dataDir))).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining("只能切 .aicut-dev/ 下的开发数据目录") });
    await expect(devAi("on", DATA_ROOT)).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining("用法") });
  });
});

describe("the dev cache (real AI in a dev folder)", { timeout: 30_000 }, () => {
  const Ok = z.object({ ok: z.boolean() });
  let projectDir: string;
  beforeAll(async () => {
    await devAi("real", DATA_ROOT);
    projectDir = join(env.root, "ledger");
    await mkdir(projectDir, { recursive: true });
  });
  afterAll(async () => { await devAi("fake", DATA_ROOT); });
  beforeEach(async () => { await rm(log, { force: true }); delete process.env.AICUT_AI_CACHE; await writeSettings({ agent: "codex" }); });

  it("answers the same call again from the cache, in the ledger as 缓存 with no tokens", async () => {
    const usage = { projectDir, label: "选模板" };
    expect(await runStructured("同一个问题", Ok, { usage })).toEqual({ ok: true });
    expect(await runStructured("同一个问题", Ok, { usage })).toEqual({ ok: true });
    expect(await starts()).toBe(1);
    const ledger = (await readUsage(projectDir)).slice(-2);
    expect(ledger.map((e) => [e.label, e.input, e.output])).toEqual([["选模板", 10, 2], ["缓存：选模板", 0, 0]]);
  });

  it("asks again when anything asked differs: the words, a picture, the agent", async () => {
    await runStructured("看这张", Ok, { images: [Buffer.from("画面 1")] });
    await runStructured("看这张", Ok, { images: [Buffer.from("画面 1")] });
    await runStructured("看这张", Ok, { images: [Buffer.from("画面 2")] });
    await runStructured("看这张了", Ok, { images: [Buffer.from("画面 2")] });
    await writeSettings({ agent: "claude" });
    await runStructured("看这张了", Ok, { images: [Buffer.from("画面 2")] });
    expect(await starts()).toBe(4);
  });

  it("asks again for a fresh answer, and keeps no cache with AICUT_AI_CACHE=0", async () => {
    await runStructured("新鲜的", Ok);
    await runStructured("新鲜的", Ok, { fresh: true });
    process.env.AICUT_AI_CACHE = "0";
    await runStructured("不缓存的", Ok);
    await runStructured("不缓存的", Ok);
    expect(await starts()).toBe(4);
  });

  it("is not read once the folder is back on fake AI", async () => {
    // the real answer is {ok: true}; the fake one fills a boolean with false
    expect(await runStructured("切回假的", Ok)).toEqual({ ok: true });
    await devAi("fake", DATA_ROOT);
    expect(await runStructured("切回假的", Ok)).toEqual({ ok: false });
    await devAi("real", DATA_ROOT);
  });
});
