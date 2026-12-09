import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PRODUCT } from "../src/core/product.ts";
import { costOf, spendName, unsureOf } from "../src/core/usage-cost.ts";
import "../src/server/project-cost.ts";
import { callTool, TOOLS, type ToolContext } from "../src/server/tools.ts";
import { recordUsage, toolCost } from "../src/server/usage.ts";

describe("a video's cost", () => {
  it("is an API 费用 and 积分, with what was billed in 元 counted as 积分 at 1 元 = 10", () => {
    expect(costOf([{ credits: 60, yuan: 0 }, { credits: 0, yuan: 0.12 }, { credits: 0.3, yuan: 0 }], 7.35)).toEqual({ apiUsd: 7.35, credits: 61.5, yuan: 0.12 });
    expect(costOf([])).toEqual({ apiUsd: 0, credits: 0, yuan: 0 });
    // a voiceover can cost less than a fen: it is not rounded away
    expect(costOf([{ credits: 0, yuan: 0.004 }])).toEqual({ apiUsd: 0, credits: 0.04, yuan: 0.004 });
  });

  it("keeps what may have been charged in its own units", () => {
    expect(unsureOf([{ unsure: { count: 1, credits: 0.3, yuan: 0 } }, { unsure: { count: 2, credits: 0, yuan: 0.12 } }, {}])).toEqual({ count: 3, credits: 0.3, yuan: 0.12 });
    expect(unsureOf([{}])).toBeNull();
  });

  it("names a service with its model; an older entry has only the model", () => {
    expect(spendName({ what: "talking", model: "omni-human" })).toBe("数字人 omni-human");
    expect(spendName({ what: "voice", model: "minimax" })).toBe("配音 minimax");
    expect(spendName({ what: "generate", model: "wan3.0" })).toBe("wan3.0");
  });
});

describe("get_project_cost", () => {
  let dir = "";
  const ctx = () => ({
    author: "ai",
    services: {
      store: {
        projectDir: () => dir,
        get: async (id: string) => {
          if (id !== "prj_1") throw new Error("项目不存在");
          return { id, name: "新品发布" };
        },
      },
    },
  }) as unknown as ToolContext;

  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "aicut-cost-")); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it("answers what this video cost: 积分 and tokens, by service and model, with no API 费用 unless own keys paid", async () => {
    await recordUsage(dir, { kind: "generate", source: PRODUCT.platform.nameZh, model: "kling-o3", what: "video", seconds: 5, credits: 60, ref: "asset:ast_1" });
    await recordUsage(dir, { kind: "generate", source: PRODUCT.platform.nameZh, model: "kling-o3", what: "video", seconds: 5, credits: 60, ref: "asset:ast_1" });
    await recordUsage(dir, { kind: "generate", source: PRODUCT.platform.nameZh, model: "wan3.0", credits: 8, ref: "asset:ast_2" });
    await recordUsage(dir, { kind: "voice", source: "minimax", yuan: 0.12, ref: "asset:ast_3" });
    await recordUsage(dir, { kind: "agent", source: "claude", model: "claude-opus-5-5", input: 70_000, cached: 60_000, output: 2_000, usd: 0.28, label: "对话" });
    const r = await callTool("get_project_cost", { projectId: "prj_1" }, ctx()) as Record<string, unknown>;
    expect(r).toMatchObject({ project: "新品发布", apiUsd: 0, credits: 69.2, billedYuan: 0.12 });
    expect(r).not.toHaveProperty("totalYuan");
    expect(r).not.toHaveProperty("unpricedTurns");
    expect(r.spend).toEqual([
      { service: "视频 kling-o3", count: 1, seconds: 5, credits: 60, yuan: 0 },
      { service: "wan3.0", count: 1, credits: 8, yuan: 0 },
      { service: "配音 minimax", count: 1, credits: 1.2, yuan: 0.12 },
    ]);
    expect(r.tokens).toEqual({
      total: 72_000, input: 70_000, cached: 60_000, output: 2_000, turns: 1,
      models: [{ model: "claude-opus-5-5", turns: 1, tokens: 72_000 }],
    });
    expect(r).not.toHaveProperty("maybeCharged");
    // reading the cost is not itself counted as a paid generation
    expect(toolCost("get_project_cost", JSON.stringify(r))).toBeNull();
  });

  it("never turns the local agents' tokens into money", async () => {
    await recordUsage(dir, { kind: "agent", source: "codex", model: "gpt-6-astra", input: 29_000, cached: 12_000, output: 500 });
    await recordUsage(dir, { kind: "agent", source: "codex", input: 1_000, cached: 0, output: 10 });
    const r = await callTool("get_project_cost", { projectId: "prj_1" }, ctx()) as Record<string, unknown>;
    expect(r).toMatchObject({ apiUsd: 0, tokens: { total: 30_510, turns: 2 } });
    expect(r).not.toHaveProperty("unpricedTurns");
  });

  it("reports an API 费用 only for what the user's own keys paid", async () => {
    await recordUsage(dir, { kind: "agent", source: "claude", model: "claude-opus-5-5", input: 1_000, cached: 0, output: 10, usd: 0.28 });
    await recordUsage(dir, { kind: "generate", source: "evolink", model: "kling-o3", what: "video", usd: 0.42, paidBy: "keys", ref: "asset:k1" });
    await expect(callTool("get_project_cost", { projectId: "prj_1" }, ctx())).resolves.toMatchObject({ apiUsd: 0.42, credits: 0 });
  });

  it("tells the AI to give the figures apart and that tokens are not money", () => {
    const { description } = TOOLS.find((t) => t.name === "get_project_cost")!;
    expect(description).toContain("不要相加，也不要换算成元");
    expect(description).toContain("自己的 Key 真正付给在线服务");
    expect(description).toContain("不是钱");
  });

  it("says how much of it may have been charged", async () => {
    await recordUsage(dir, { kind: "generate", source: PRODUCT.platform.nameZh, model: "omni-human", what: "talking", credits: 40, ref: "talk:a", label: "照片说话 1，可能已扣费（没等到平台的结果）" });
    await recordUsage(dir, { kind: "voice", source: PRODUCT.platform.nameZh, model: "eleven-v4", credits: 0.3, ref: "dub:a", label: "开场（可能已扣费）" });
    await recordUsage(dir, { kind: "generate", source: PRODUCT.platform.nameZh, model: "kling-o3", what: "video", credits: 60, ref: "asset:a" });
    const r = await callTool("get_project_cost", { projectId: "prj_1" }, ctx()) as Record<string, unknown>;
    expect(r).toMatchObject({ apiUsd: 0, credits: 100.3, maybeCharged: { count: 2, credits: 40.3, yuan: 0 } });
  });

  it("says nothing was spent on a video with an empty ledger, and refuses an unknown one", async () => {
    await expect(callTool("get_project_cost", { projectId: "prj_1" }, ctx())).resolves.toMatchObject({ since: null, apiUsd: 0, credits: 0, spend: [] });
    await expect(callTool("get_project_cost", { projectId: "prj_nope" }, ctx())).rejects.toThrow("项目不存在");
  });
});
