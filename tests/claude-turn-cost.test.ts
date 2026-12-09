import { vi } from "vitest";
// keep the app's data folder in a temp dir (set before any module reads it): these tests write settings
const env = vi.hoisted(() => {
  const before = process.env.AICUT_HOME;
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-turn-cost-test-${process.pid}`;
  return { before };
});
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AgentHub, type ChatEvent } from "../src/server/agent.ts";
import { writeSettings } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { claudeTurnUsd, readUsage, recordUsage, summarize, usageSummary, type UsageEntry } from "../src/server/usage.ts";

/** A line as it was written before the ledger kept turns apart: usd is Claude's running total for the conversation. */
const oldChat = (usd: number, at = "2026-11-03T02:44:49.857Z"): string =>
  `${JSON.stringify({ at, kind: "agent", source: "claude", model: "claude-opus-5-5", input: 1000, cached: 900, output: 10, usd, label: "对话", turnId: `turn_${usd}` })}\n`;
const turnOf = (usd: number) => `turn_${usd}`;
const usdOf = (entries: readonly UsageEntry[]) => entries.filter((e) => e.usd !== undefined).map((e) => e.usd);

describe("what a Claude conversation cost (Claude reports a running total, not a turn)", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "aicut-turn-cost-")); });

  it("reads an older ledger turn by turn, and leaves the file as it was", async () => {
    // the six 对话 turns of 这条样片 (prj_g8aABvPKni) and the one 标重点词 call before them
    const small = `${JSON.stringify({ at: "2026-11-03T02:24:12.517Z", kind: "agent", source: "claude", input: 30569, cached: 0, output: 2042, usd: 0.285384, label: "标重点词" })}\n`;
    const text = small + [1.7597656, 2.0066696000000004, 2.289684, 5.143693600000001, 6.2663022, 7.188647599999999].map((n) => oldChat(n)).join("");
    await writeFile(join(dir, "usage.jsonl"), text);
    const entries = await readUsage(dir);
    const chat = entries.filter((e) => e.label === "对话");
    expect(chat.reduce((n, e) => n + e.usd!, 0)).toBeCloseTo(7.1886476, 6);
    expect(chat[1]!.usd).toBeCloseTo(0.246904, 6);
    expect(entries[0]!.usd).toBe(0.285384);
    expect((await usageSummary(dir)).agent.usd).toBeCloseTo(7.474, 3);
    expect(await readFile(join(dir, "usage.jsonl"), "utf8")).toBe(text);
  });

  it("takes a lower total for a conversation that started over", async () => {
    await writeFile(join(dir, "usage.jsonl"), [1, 3, 0.5, 2].map((n) => oldChat(n)).join(""));
    expect(usdOf(await readUsage(dir))).toEqual([1, 2, 0.5, 1.5]);
  });

  it("keeps a single-call Claude job, a Codex turn and a new entry at what they say", async () => {
    await recordUsage(dir, { kind: "agent", source: "claude", input: 10, output: 1, usd: 2, label: "字幕翻译" });
    await recordUsage(dir, { kind: "agent", source: "claude", input: 10, output: 1, usd: 1, label: "字幕翻译" });
    await recordUsage(dir, { kind: "agent", source: "codex", input: 10, output: 1, usd: 5, label: "对话" });
    await recordUsage(dir, { kind: "agent", source: "codex", input: 10, output: 1, usd: 7, label: "对话" });
    await recordUsage(dir, { kind: "agent", source: "claude", input: 10, output: 1, usd: 0.4, runningUsd: 9, label: "对话" });
    await recordUsage(dir, { kind: "agent", source: "claude", input: 10, output: 1, usd: 0.1, runningUsd: 9.1, label: "对话" });
    expect(usdOf(await readUsage(dir))).toEqual([2, 1, 5, 7, 0.4, 0.1]);
  });

  describe("the amount of a new turn", () => {
    /** A finished turn of session `session`, in the folder `dir`, with no ledger to fall back on unless given. */
    const turn = (total: number, session: string, resumed: boolean, more: { turnIds?: string[]; ledgers?: string[] } = {}) =>
      claudeTurnUsd({ total, session, resumed: resumed ? session : undefined, agentDir: dir, turnIds: [], ledgers: [], ...more });

    it("is all of the total in a new conversation, whatever came before it", async () => {
      await writeFile(join(dir, "usage.jsonl"), oldChat(5));
      expect(await turn(0.3, "ses_a", false, { turnIds: [turnOf(5)], ledgers: [dir] })).toBe(0.3);
    });

    it("is what the total grew by since this session's last turn, with other sessions in between", async () => {
      await turn(1, "ses_a", false);
      await turn(4, "ses_b", false);
      expect(await turn(1.5, "ses_a", true)).toBe(0.5);
      expect(await turn(4.25, "ses_b", true)).toBe(0.25);
      expect(await turn(1.75, "ses_a", true)).toBe(0.25);
    });

    it("picks up from the ledger when a conversation from before goes on, then from the folder", async () => {
      await writeFile(join(dir, "usage.jsonl"), [1, 3].map((n) => oldChat(n)).join(""));
      const earlier = { turnIds: [turnOf(1), turnOf(3)], ledgers: [dir] };
      expect(await turn(3.5, "ses_a", true, earlier)).toBe(0.5);
      expect(await turn(3.75, "ses_a", true, earlier)).toBe(0.25);
    });

    it("goes by the conversation's own turns, not the last line of the ledger", async () => {
      await writeFile(join(dir, "usage.jsonl"), [1, 3, 5, 0.5, 2].map((n) => oldChat(n)).join(""));
      // the archived conversation of 1, 3, 5 re-opened
      expect(await turn(5.4, "ses_a", true, { turnIds: [turnOf(1), turnOf(3), turnOf(5)], ledgers: [dir] })).toBe(0.4);
    });

    it("counts all of it when the conversation's first turn was stopped before it reached the ledger", async () => {
      await writeFile(join(dir, "usage.jsonl"), oldChat(1));
      expect(await turn(3, "ses_a", true, { ledgers: [dir] })).toBe(3);
    });

    it("survives a damaged note in the folder", async () => {
      await writeFile(join(dir, ".claude-totals.json"), "{ cut sho");
      await recordUsage(dir, { kind: "agent", source: "claude", usd: 2, runningUsd: 2, label: "对话", turnId: "turn_a" });
      expect(await turn(2.5, "ses_a", true, { turnIds: ["turn_a"], ledgers: [dir] })).toBe(0.5);
    });

    it("is the whole total when it fell, so a turn is never negative", async () => {
      await turn(3, "ses_a", false);
      expect(await turn(0.2, "ses_a", true)).toBe(0.2);
    });

    it("carries no floating-point dust", async () => {
      await turn(0.1, "ses_a", false);
      expect(await turn(0.3, "ses_a", true)).toBe(0.2);
    });
  });
});

// every turn starts a process: slow on a busy machine
describe("what the conversation writes to the ledger", { timeout: 30_000 }, () => {
  let dir: string;
  let totalFile: string;
  let store: ProjectStore;
  let hub: AgentHub;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "aicut-turn-cost-cli-"));
    await mkdir(process.env.AICUT_HOME!, { recursive: true });
    totalFile = join(dir, "total");
    // stands in for Claude Code: reports the conversation's running total, as the real one does over --resume
    const claude = join(dir, "claude.sh");
    await writeFile(claude, `#!/bin/sh
printf '{"type":"system","subtype":"init","session_id":"ses_a"}\\n'
printf '{"type":"result","session_id":"ses_a","result":"好","total_cost_usd":%s,"usage":{"input_tokens":5,"cache_read_input_tokens":95,"output_tokens":7},"modelUsage":{"claude-opus-5-5":{}}}\\n' "$(cat '${totalFile}')"
`);
    const codex = join(dir, "codex.sh");
    await writeFile(codex, `#!/bin/sh
printf '{"type":"thread.started","thread_id":"thr_a"}\\n'
printf '{"type":"turn.completed","total_cost_usd":9,"usage":{"input_tokens":100,"cached_input_tokens":90,"output_tokens":7}}\\n'
`);
    await chmod(claude, 0o755);
    await chmod(codex, 0o755);
    await writeSettings({ claudePath: claude, codexPath: codex, codexModel: "model-for-test" });
    store = new ProjectStore(join(dir, "projects"));
    hub = new AgentHub(store);
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
    await rm(process.env.AICUT_HOME!, { recursive: true, force: true });
    if (env.before === undefined) delete process.env.AICUT_HOME; else process.env.AICUT_HOME = env.before;
  });

  /** One turn with the stub CLI, up to its entry in the ledger (written just after the turn ends). */
  const turn = async (projectId: string, agent: "claude" | "codex", total: number) => {
    await writeFile(totalFile, String(total));
    const had = (await readUsage(store.projectDir(projectId))).length;
    const ended = new Promise<void>((done) => {
      const on = (e: ChatEvent) => { if (e.type === "chat-state" && e.projectId === projectId && !e.running) { hub.off("event", on); done(); } };
      hub.on("event", on);
    });
    await hub.send(projectId, { text: "剪一下" }, agent);
    await ended;
    await vi.waitFor(async () => { expect((await readUsage(store.projectDir(projectId))).length).toBe(had + 1); });
    return (await readUsage(store.projectDir(projectId))).at(-1)!;
  };

  it("writes each Claude turn's own amount, next to the total it came from", async () => {
    const p = await store.create("每轮金额");
    expect(await turn(p.id, "claude", 1.5)).toMatchObject({ usd: 1.5, runningUsd: 1.5, label: "对话", input: 100, output: 7 });
    expect(await turn(p.id, "claude", 2)).toMatchObject({ usd: 0.5, runningUsd: 2 });
    expect((await usageSummary(store.projectDir(p.id))).agent).toMatchObject({ turns: 2, usd: 2, input: 200 });
    const raw = (await readFile(join(store.projectDir(p.id), "usage.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as UsageEntry);
    expect(raw.map((e) => e.usd)).toEqual([1.5, 0.5]);
  });

  it("carries on from an older ledger without counting the conversation again", async () => {
    const p = await store.create("更新前开始的对话");
    const folder = store.projectDir(p.id);
    await writeFile(join(folder, "usage.jsonl"), [1, 3].map((n) => oldChat(n)).join(""));
    await writeFile(join(folder, "chat.json"), JSON.stringify({ messages: [1, 3].map((n) => ({ id: `msg_${n}`, role: "user", text: "剪", at: "t", turnId: turnOf(n) })), sessions: { claude: "ses_a" } }));
    expect(await turn(p.id, "claude", 3.25)).toMatchObject({ usd: 0.25, runningUsd: 3.25 });
    expect((await usageSummary(folder)).agent.usd).toBe(3.25);
  });

  /** A conversation already handed on from `from`: it runs in that project's agent folder. */
  const handedOver = async (from: string, to: string) => {
    const agentDir = join(store.projectDir(from), "agent");
    await mkdir(agentDir, { recursive: true });
    await writeFile(join(store.projectDir(to), "chat.json"), JSON.stringify({ messages: [], sessions: { claude: "ses_a" }, agentDir }));
  };

  it("keeps counting from the last turn however many projects a conversation went through", async () => {
    const [a, b, c] = await Promise.all(["第一个", "第二个", "第三个"].map((n) => store.create(n)));
    expect(await turn(a!.id, "claude", 1)).toMatchObject({ usd: 1 });
    await handedOver(a!.id, b!.id);
    expect(await turn(b!.id, "claude", 4)).toMatchObject({ usd: 3 });
    await handedOver(a!.id, c!.id);
    expect(await turn(c!.id, "claude", 4.5)).toMatchObject({ usd: 0.5 });
    // the first project still has the session too, and can go on with it
    expect(await turn(a!.id, "claude", 4.75)).toMatchObject({ usd: 0.25 });
    expect(await turn(b!.id, "claude", 5)).toMatchObject({ usd: 0.25 });
  });

  it("finds the older entries of a conversation handed over before the folder kept a total", async () => {
    const from = await store.create("原项目");
    const to = await store.create("新项目");
    await writeFile(join(store.projectDir(from.id), "usage.jsonl"), oldChat(4));
    await handedOver(from.id, to.id);
    const chat = join(store.projectDir(to.id), "chat.json");
    await writeFile(chat, JSON.stringify({ ...JSON.parse(await readFile(chat, "utf8")) as object, messages: [{ id: "msg_1", role: "user", text: "剪", at: "t", turnId: turnOf(4) }] }));
    expect(await turn(to.id, "claude", 4.5)).toMatchObject({ usd: 0.5, runningUsd: 4.5 });
  });

  it("writes no dollars for a Codex turn", async () => {
    const p = await store.create("Codex");
    const e = await turn(p.id, "codex", 9);
    expect(e).toMatchObject({ source: "codex", input: 100, cached: 90, output: 7, label: "对话" });
    expect(e).not.toHaveProperty("usd");
    expect(e).not.toHaveProperty("runningUsd");
  });
});
