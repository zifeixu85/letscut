import { describe, expect, it } from "vitest";
import { limiter, retryableSpeakError } from "../src/server/voice.ts";

describe("voiceover in the user's own voice", () => {
  it("retries the service's own errors, not refusals", () => {
    expect(retryableSpeakError("✗ MiniMax 合成失败：HTTP 500 InternalError The request processing has failed due to some unknown error.")).toBe(true);
    expect(retryableSpeakError("✗ MiniMax 合成失败：HTTP 502 Bad Gateway")).toBe(true);
    expect(retryableSpeakError("TypeError: fetch failed (ECONNRESET)")).toBe(true);
    expect(retryableSpeakError("✗ MiniMax 合成失败：HTTP 401 invalid api key")).toBe(false);
    expect(retryableSpeakError("✗ 余额不足，请充值")).toBe(false);
    expect(retryableSpeakError("✗ 预估花费 3.2 元，超过单次上限 2 元")).toBe(false);
  });

  it("reads at most two lines at once and keeps every result", async () => {
    const slot = limiter(2);
    let active = 0;
    let most = 0;
    const line = (i: number) => slot(async () => {
      active++;
      most = Math.max(most, active);
      await new Promise((wait) => setTimeout(wait, 5 + (i % 3) * 3));
      active--;
      return i;
    });
    const done = await Promise.all([0, 1, 2, 3, 4, 5, 6].map(line));
    expect(done).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(most).toBe(2);
    expect(active).toBe(0);
  });

  it("a failed line frees its slot for the next", async () => {
    const slot = limiter(1);
    await expect(slot(async () => { throw new Error("HTTP 500"); })).rejects.toThrow("HTTP 500");
    await expect(slot(async () => "next")).resolves.toBe("next");
  });
});
