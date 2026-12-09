import { vi } from "vitest";
vi.hoisted(() => { process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-voice-from-cache-test-${process.pid}`; });

import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DATA_ROOT } from "../src/server/config.ts";
import { NeedsCard } from "../src/server/generate/kinds.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { fromCache } from "../src/server/voice.ts";

/**
 * 配音确认卡：「读过」的判断和「不出卡直接读」是同一个来源。没出卡就读的「读过的句子」只从报价时那个缓存文件取，
 * 文件不在就回到出卡，绝不落到真实合成。
 */

const dir = join(DATA_ROOT, "cache-lines");
beforeAll(async () => { await mkdir(dir, { recursive: true }); });
afterAll(async () => { await rm(DATA_ROOT, { recursive: true, force: true }); });

describe("a line read before is read only from its cached file", () => {
  it("the file is gone: NeedsCard, nothing is read", async () => {
    await expect(fromCache(join(dir, "gone.wav"), "clone:lin", "我的声音")).rejects.toBeInstanceOf(NeedsCard);
  });

  it("the file is there: exactly that file and its length, at no cost", async () => {
    const file = join(dir, "read-before.wav");
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "1.5", file]);
    const s = await fromCache(file, "clone:lin", "我的声音");
    expect(s).toMatchObject({ file, voice: "clone:lin", voiceName: "我的声音" });
    expect(s.seconds).toBeCloseTo(1.5, 1);
    expect(s.costYuan).toBeUndefined();
    expect(s.credits).toBeUndefined();
  });
});
