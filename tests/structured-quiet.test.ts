import { vi } from "vitest";
vi.hoisted(() => { process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-structured-quiet-${process.pid}`; });
import { readFileSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DATA_ROOT } from "../src/server/config.ts";
import { writeSettings } from "../src/server/settings.ts";
import { CLAUDE_QUIET_MS, claudeResult, QUIET_MS, runStructured, StalledError } from "../src/server/structured.ts";
import { claudeTokens, readUsage } from "../src/server/usage.ts";

// 本机 AI 一次性调用的「没动静」看门狗（写分镜时模型想完以后 19 分钟没有回答，干等到 20 分钟）
const FAKE = join(import.meta.dirname, "fixtures", "quiet-codex.mjs");
const PID = join(process.env.TMPDIR ?? "/tmp", `quiet-codex-${process.pid}.pid`);
const FAKE_CLAUDE = join(import.meta.dirname, "fixtures", "quiet-claude.mjs");
const CLAUDE_PID = join(process.env.TMPDIR ?? "/tmp", `quiet-claude-${process.pid}.pid`);
const Answer = z.object({ ok: z.boolean() });
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

beforeAll(async () => {
  await writeSettings({ agent: "codex", codexPath: FAKE });
  process.env.QUIET_CODEX_PID = PID;
});
afterAll(async () => {
  // a stand-in still running is ended here: on code without the watch (seeing these tests fail first) nothing else would
  // end it, and it would be left behind after the run
  for (const file of [PID, CLAUDE_PID]) {
    // no pid file: that stand-in never started, there is nothing to end
    const pid = Number(await readFile(file, "utf8").catch(() => ""));
    if (pid && alive(pid)) process.kill(pid, "SIGKILL");
    await rm(file, { force: true });
  }
  await rm(DATA_ROOT, { recursive: true, force: true });
});

describe("本机 AI 没有动静", () => {
  it("a Codex call that prints one event and then nothing is ended after the quiet limit, with StalledError", async () => {
    process.env.QUIET_CODEX = "stall";
    const t0 = Date.now();
    // (two seconds: the process has to start first, which takes a while on a busy Mac)
    const e = await runStructured("题", Answer, { quietMs: 2_000 }).then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(StalledError);
    expect((e as Error).name).toBe("StalledError");
    expect((e as Error).message).toBe("本机 AI 超过 2 秒没有动静");
    expect(Date.now() - t0).toBeLessThan(10_000);
    // the process is gone (ended with its group, not left running)
    const pid = Number(readFileSync(PID, "utf8"));
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 10_000 });
  });

  it("a long call that keeps printing is not ended: every event starts the quiet limit again", async () => {
    process.env.QUIET_CODEX = "steady";
    process.env.QUIET_CODEX_MS = "4500";
    // twice the quiet limit and more, one event every 100 ms
    expect(await runStructured("题", Answer, { quietMs: 2_000 })).toEqual({ ok: true });
  });

  it("the caller's own stop is a stop, not a stall", async () => {
    process.env.QUIET_CODEX = "stall";
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 200);
    const e = await runStructured("题", Answer, { quietMs: 5_000, signal: stop.signal }).then(() => null, (x: unknown) => x);
    expect(e).not.toBeInstanceOf(StalledError);
    expect((e as Error).name).toBe("AbortError");
  });

  it("five minutes at low effort (every one-shot call today), ten when it thinks harder", () => {
    expect(QUIET_MS.low).toBe(5 * 60_000);
    expect(QUIET_MS.high).toBe(10 * 60_000);
  });
});

// Claude Code 那条路也看着（两个都有人用）：stream-json 边想边写都会吐出来，安静久了一样结束
describe("本机 AI 没有动静：Claude Code", () => {
  const usage = { projectDir: join(DATA_ROOT, "projects", "prj_quiet"), label: "看门狗测试" };
  beforeAll(async () => {
    await mkdir(usage.projectDir, { recursive: true });
    await writeSettings({ agent: "claude", claudePath: FAKE_CLAUDE });
    process.env.QUIET_CLAUDE_PID = CLAUDE_PID;
  });

  it("a Claude Code call that starts a message and then prints nothing is ended after the quiet limit, with StalledError", async () => {
    process.env.QUIET_CLAUDE = "stall";
    const t0 = Date.now();
    const e = await runStructured("题", Answer, { quietMs: 2_000 }).then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(StalledError);
    expect((e as Error).message).toBe("本机 AI 超过 2 秒没有动静");
    expect(Date.now() - t0).toBeLessThan(10_000);
    const pid = Number(readFileSync(CLAUDE_PID, "utf8"));
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 10_000 });
  });

  it("a long answer that keeps streaming is not ended, and its answer, tokens and cost are read from the result line as before", async () => {
    process.env.QUIET_CLAUDE = "steady";
    process.env.QUIET_CLAUDE_MS = "4500";
    expect(await runStructured("题", Answer, { quietMs: 2_000, usage })).toEqual({ ok: true });
    // the ledger gets what --output-format json gave: tokens by claudeTokens, the dollars, the model from modelUsage
    const rows = await readUsage(usage.projectDir);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "agent", source: "claude", model: "claude-test-model", label: "看门狗测试", usd: 0.0123,
      ...claudeTokens({ input_tokens: 1200, cache_creation_input_tokens: 100, cache_read_input_tokens: 300, output_tokens: 45 }),
    });
    expect(rows[0]).toMatchObject({ input: 1600, cached: 300, output: 45 });
  });

  it("the caller's own stop is a stop, not a stall", async () => {
    process.env.QUIET_CLAUDE = "stall";
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 200);
    const e = await runStructured("题", Answer, { quietMs: 5_000, signal: stop.signal }).then(() => null, (x: unknown) => x);
    expect(e).not.toBeInstanceOf(StalledError);
    expect((e as Error).name).toBe("AbortError");
  });

  it("a run that ends without a result line says so in Chinese, not a JSON parse error", async () => {
    process.env.QUIET_CLAUDE = "noresult";
    await expect(runStructured("题", Answer, { quietMs: 2_000 })).rejects.toThrow(/^Claude Code 没给出结果/);
  });

  it("finds the result line at the end, past partial messages and a stray line", () => {
    const out = [
      JSON.stringify({ type: "system", subtype: "init" }),
      JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "{" } } }),
      "not json",
      JSON.stringify({ type: "result", is_error: false, structured_output: { ok: true }, total_cost_usd: 0.5 }),
      "",
    ].join("\n");
    expect(claudeResult(out)).toMatchObject({ structured_output: { ok: true }, total_cost_usd: 0.5 });
    expect(claudeResult(JSON.stringify({ type: "stream_event" }))).toBeNull();
  });

  it("the quiet limit for Claude Code is the measured one", () => {
    expect(CLAUDE_QUIET_MS).toBeGreaterThan(0);
  });
});
