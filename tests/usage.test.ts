import { describe, expect, it } from "vitest";
import { PRODUCT } from "../src/core/product.ts";
import { codexTokens, summarize, type UsageEntry } from "../src/server/usage.ts";

const at = "2026-11-03T02:00:00.000Z";

describe("usage ledger: voiceovers read with a platform voice (配音中心)", () => {
  it("adds up their credits apart from the yuan, and leaves a yuan-only ledger as it was", () => {
    const yuanOnly: UsageEntry[] = [{ at, kind: "voice", source: "minimax", yuan: 0.12 }];
    expect(summarize(yuanOnly).voice).toEqual({ count: 1, yuan: 0.12 });

    const mixed: UsageEntry[] = [
      ...yuanOnly,
      { at, kind: "voice", source: PRODUCT.platform.nameZh, credits: 1.25, voiceName: "小雅" },
      { at, kind: "voice", source: PRODUCT.platform.nameZh, credits: 2.26, voiceName: "小雅" },
    ];
    expect(summarize(mixed).voice).toEqual({ count: 3, yuan: 0.12, credits: 3.51 });
    // voice credits are not cloud generation
    expect(summarize(mixed).generate).toEqual({ count: 0, credits: 0, yuan: 0 });
  });
});

describe("usage ledger: what a video cost, by service", () => {
  it("lists every paid service and model, biggest first, counting a repeated result once", () => {
    const s = summarize([
      { at, kind: "agent", source: "claude", model: "claude-opus-5-5", input: 900, output: 100 },
      { at, kind: "voice", source: "minimax", yuan: 0.12 },
      { at, kind: "generate", source: PRODUCT.platform.nameZh, model: "wan2.2-s2v", what: "talking", credits: 19.6, seconds: 2.8, ref: "talk:a" },
      { at, kind: "generate", source: PRODUCT.platform.nameZh, model: "wan2.2-s2v", what: "talking", credits: 19.6, seconds: 2.8, ref: "talk:a" },
      { at, kind: "generate", source: PRODUCT.platform.nameZh, model: "wan2.2-s2v", what: "talking", credits: 7, seconds: 1, ref: "talk:b" },
      { at, kind: "generate", source: PRODUCT.platform.nameZh, model: "veo-3.1-lite", credits: 10, ref: "asset:x" },
    ]);
    expect(s.spend).toEqual([
      { what: "talking", model: "wan2.2-s2v", count: 2, seconds: 3.8, credits: 26.6, yuan: 0 },
      { what: "generate", model: "veo-3.1-lite", count: 1, seconds: 0, credits: 10, yuan: 0 },
      { what: "voice", model: "minimax", count: 1, seconds: 0, credits: 0, yuan: 0.12 },
    ]);
  });
});

describe("usage ledger: API 费用 of the local agents", () => {
  const codex = (model: string | undefined, input: number, cached: number, output: number): UsageEntry => ({ at, kind: "agent", source: "codex", model, input, cached, output });

  it("prices Codex's tokens by model, cached input at its own rate", () => {
    // 200k fresh at $2 + 800k cached at $0.10 + 10k out at $10, per million
    expect(summarize([codex("gpt-6.1-sol", 1_000_000, 800_000, 10_000)]).agent.usd).toBe(0.58);
  });

  it("adds Codex's price to the dollars Claude reported", () => {
    const claude: UsageEntry = { at, kind: "agent", source: "claude", model: "claude-opus-5-5", input: 900, output: 100, usd: 1.5 };
    const s = summarize([claude, codex("gpt-6-astra", 1_000_000, 0, 0)]);
    expect(s.agent.usd).toBe(11.5);
    expect(s.agent.unpriced).toBeUndefined();
  });

  it("says how many turns have no price, instead of counting them as free", () => {
    const s = summarize([codex("some-new-model", 1000, 0, 10), codex(undefined, 1000, 0, 10), { at, kind: "agent", source: "claude", input: 10, output: 1 }]);
    expect(s.agent.usd).toBe(0);
    expect(s.agent.unpriced).toBe(3);
  });

  it("counts Codex's reasoning once: its output_tokens already include it", () => {
    // a real turn: total_tokens = input_tokens + output_tokens
    expect(codexTokens({ input_tokens: 38974, cached_input_tokens: 38784, output_tokens: 567, reasoning_output_tokens: 66, total_tokens: 39541 })).toEqual({ input: 38974, cached: 38784, output: 567 });
  });
});
