import { vi } from "vitest";
// a dev data folder (under .aicut-dev), set before any module reads AICUT_HOME
const env = vi.hoisted(() => {
  const before = process.env.AICUT_HOME;
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-dev-gen-guard-${process.pid}/.aicut-dev/home-test`;
  process.env.AICUT_HOME = root;
  return { before, root };
});
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEV_AI_FILE, PaidOffInDev } from "../src/server/dev-ai.ts";
import { call, countSpend, paidRequest, spentToday } from "../src/server/generate/client.ts";

/**
 * 开发目录里花钱的生成默认不真做：在记进今天的花费之前、在读密钥和联网之前就拒绝；
 * 和窗口门禁无关（AICUT_WINDOW_GATE=off 也拦）；估价和 GET 不拦；打开 `paid` 后照常。
 */

const fetched: string[] = [];
const realFetch = globalThis.fetch;
beforeEach(async () => {
  fetched.length = 0;
  globalThis.fetch = (async (url: string) => { fetched.push(String(url)); throw new Error("no network in this test"); }) as typeof fetch;
  await mkdir(env.root, { recursive: true });
  await rm(join(env.root, DEV_AI_FILE), { force: true });
});
afterEach(() => { globalThis.fetch = realFetch; delete process.env.AICUT_WINDOW_GATE; });
afterAll(async () => {
  await rm(env.root.replace(/\/\.aicut-dev\/home-test$/, ""), { recursive: true, force: true });
  if (env.before === undefined) delete process.env.AICUT_HOME; else process.env.AICUT_HOME = env.before;
});

describe("开发目录：花钱的生成不真做", () => {
  it("认得出哪些请求扣费", () => {
    for (const p of ["/v1/images/generations", "/v1/videos/generations", "/v1/music/generations", "/v1/talking/generations", "/v1/audio/speech", "/v1/audio/voices"]) expect(paidRequest("POST", p), p).toBe(true);
    for (const [m, p] of [["POST", "/v1/images/estimate"], ["POST", "/v1/talking/estimate"], ["GET", "/v1/models"], ["GET", "/v1/audio/voices?model=x"], ["GET", "/v1/images/generations/t1"], ["DELETE", "/v1/audio/voices/v1"]] as const) expect(paidRequest(m, p), `${m} ${p}`).toBe(false);
  });

  it("记花费之前就拒绝，今天的花费不变；退回照常", async () => {
    await expect(countSpend("gtk_1", 5)).rejects.toBeInstanceOf(PaidOffInDev);
    expect(await spentToday()).toBe(0);
    await expect(countSpend("gtk_1", 5, true)).resolves.toBeUndefined();
  });

  it("扣费的请求在读密钥、联网之前拒绝，窗口门禁关着也一样；说明里有完整命令", async () => {
    process.env.AICUT_WINDOW_GATE = "off";
    const err = await call("POST", "/v1/images/generations", { model: "x" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PaidOffInDev);
    expect(String((err as Error).message)).toContain(`node scripts/dev-ai.mjs real ${env.root} paid`);
    expect(fetched).toEqual([]);
  });

  it("打开 paid 以后照常记花费", async () => {
    await writeFile(join(env.root, DEV_AI_FILE), JSON.stringify({ mode: "fake", paid: "real" }));
    await countSpend("gtk_2", 5);
    expect(await spentToday()).toBe(5);
    await countSpend("gtk_2", 5, true);
  });
});
