import { vi } from "vitest";
// a dev data folder (under .aicut-dev), set before any module reads AICUT_HOME
const env = vi.hoisted(() => {
  const before = process.env.AICUT_HOME;
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-dev-voice-guard-${process.pid}/.aicut-dev/home-test`;
  process.env.AICUT_HOME = root;
  return { before, root };
});
import { existsSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { DEV_AI_FILE, PaidOffInDev, standInWav } from "../src/server/dev-ai.ts";
import { speakLine } from "../src/server/voices/lines.ts";
import { platformVoice } from "../src/server/voices/platform.ts";
import { readWithToolkit } from "../src/server/voices/toolkit.ts";

/**
 * 开发目录里花钱的配音默认读替身：不往服务商发任何东西、不计花费、不记账；复刻直接拒绝；
 * 打开 `paid` 后照常真读。和窗口门禁无关。
 */

const calls: string[] = [];
const spends: number[] = [];
const fakePlatform = () => platformVoice({
  call: (async (method: string, path: string) => {
    calls.push(`${method} ${path}`);
    if (path === "/v1/models") return { choice: true, models: [{ id: "m", key: "m", kind: "speech", name: "M", per_ten_k: 10, languages: ["zh"] }] };
    return { audio: standInWav(1).toString("base64"), format: "wav" }; // any valid audio: what "the platform" read
  }) as never,
  countSpend: (async (_ref: string, credits: number) => { spends.push(credits); }) as never,
  limits: async () => ({ perCard: 1000, perDay: 1000, spentToday: 0 }),
});
const setPaid = async (paid?: "real") => {
  await mkdir(env.root, { recursive: true });
  if (paid) await writeFile(join(env.root, DEV_AI_FILE), JSON.stringify({ mode: "fake", paid }));
  else await rm(join(env.root, DEV_AI_FILE), { force: true });
};

beforeEach(async () => { calls.length = 0; spends.length = 0; await setPaid(); });
afterAll(async () => {
  await rm(env.root.replace(/\/\.aicut-dev\/home-test$/, ""), { recursive: true, force: true });
  if (env.before === undefined) delete process.env.AICUT_HOME; else process.env.AICUT_HOME = env.before;
});

describe("开发目录：花钱的配音读替身", { timeout: 30_000 }, () => {
  it("我的声音：不跑配音工具，写一段替身，不报花费", async () => {
    const out = join(env.root, "line.wav");
    let ran = 0;
    const r = await readWithToolkit({ text: "这是一句测试", profile: "me", service: "minimax", out }, { script: async () => { ran++; return { code: 0, stdout: "本次花费约 0.01 元", stderr: "" }; }, retries: [], waits: [] });
    expect(r).toEqual({ standIn: true });
    expect(ran).toBe(0);
    expect(existsSync(out)).toBe(true);
  });

  it("平台声音：不问价、不计花费、不发请求；窗口门禁关着也一样", async () => {
    process.env.AICUT_WINDOW_GATE = "off";
    try {
      const r = await fakePlatform().synthesize({ text: "测试一句", voiceId: "m::v1", lang: "zh-CN" });
      expect(r.standIn).toBe(true);
      expect(r.credits).toBeUndefined();
      expect(calls).toEqual([]);
      expect(spends).toEqual([]);
    } finally { delete process.env.AICUT_WINDOW_GATE; }
  });

  it("复刻直接拒绝，在问服务商之前", async () => {
    await expect(fakePlatform().clone!({ name: "x", vendor: "minimax", consent: true } as never)).rejects.toBeInstanceOf(PaidOffInDev);
    expect(calls).toEqual([]);
  });

  it("替身放在自己的缓存名下，切到真的以后不会被当成成品", async () => {
    const dir = join(env.root, "lines");
    const a = await speakLine(fakePlatform(), "m::v1", "zh-CN", "同一句话", dir);
    expect(a.file).toMatch(/-standin\.wav$/);
    await setPaid("real");
    const b = await speakLine(fakePlatform(), "m::v1", "zh-CN", "同一句话", dir);
    expect(b.file).not.toMatch(/-standin/);
    expect(calls).toContain("POST /v1/audio/speech");
    expect((await readdir(dir)).filter((f) => f.endsWith(".wav"))).toHaveLength(2);
  });
});
