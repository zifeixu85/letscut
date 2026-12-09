import { PRODUCT } from "../src/core/product.ts";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { DEV_AI_FILE, PaidOffInDev, aiMode, paidMode, paidOnCommand, refusePaidInDev, standInKey, standInSeconds, standInWav } from "../src/server/dev-ai.ts";

/**
 * 开发目录里花钱的配音和生成默认不真做：dev-ai.json 的 `paid` 一项，没写时跟 `mode` 走。
 * 安装版和不在 .aicut-dev 下的目录永远是真的，不管目录里放了什么文件。
 */

const box = mkdtempSync(join(tmpdir(), "aicut-dev-paid-"));
afterAll(() => rmSync(box, { recursive: true, force: true }));
let n = 0;
const devDir = (switchFile?: unknown): string => {
  const dir = join(box, ".aicut-dev", `home-${++n}`);
  mkdirSync(dir, { recursive: true });
  if (switchFile !== undefined) writeFileSync(join(dir, DEV_AI_FILE), typeof switchFile === "string" ? switchFile : JSON.stringify(switchFile));
  return dir;
};
const script = join(import.meta.dirname, "../scripts/dev-ai.mjs");
const devAi = (...args: string[]) => promisify(execFile)(process.execPath, [script, ...args]);

describe("花钱的配音和生成：开关", () => {
  it("开发目录默认是替身；文件读不了也是替身", () => {
    expect(paidMode(devDir(), false)).toBe("fake");
    expect(paidMode(devDir("{ not json"), false)).toBe("fake");
  });

  it("paid 没写时跟 mode 走；写了就按它", () => {
    expect(paidMode(devDir({ mode: "real" }), false)).toBe("real");
    expect(paidMode(devDir({ mode: "fake" }), false)).toBe("fake");
    expect(paidMode(devDir({ mode: "fake", paid: "real" }), false)).toBe("real");
    expect(paidMode(devDir({ mode: "real", paid: "fake" }), false)).toBe("fake");
  });

  it("安装版的数据目录和打包的应用永远是真的，不管文件怎么写", () => {
    const installed = join(box, "Movies", PRODUCT.storage.dataDir);
    mkdirSync(installed, { recursive: true });
    writeFileSync(join(installed, DEV_AI_FILE), JSON.stringify({ mode: "fake", paid: "fake" }));
    expect(paidMode(installed, false)).toBe("real");
    expect(paidMode(devDir({ paid: "fake" }), true)).toBe("real");
  });

  it("替身模式下拒绝花钱的事，说明里有完整的命令；真的时不拦；和窗口门禁无关", () => {
    const dir = devDir();
    const before = process.env.AICUT_WINDOW_GATE;
    process.env.AICUT_WINDOW_GATE = "off";
    try {
      expect(() => refusePaidInDev("复刻声音", dir, false)).toThrow(PaidOffInDev);
      expect(() => refusePaidInDev("复刻声音", dir, false)).toThrow(`node scripts/dev-ai.mjs real ${dir} paid`);
      expect(() => refusePaidInDev("复刻声音", dir, false)).toThrow(/会真的花钱/);
    } finally {
      if (before === undefined) delete process.env.AICUT_WINDOW_GATE; else process.env.AICUT_WINDOW_GATE = before;
    }
    expect(() => refusePaidInDev("复刻声音", devDir({ paid: "real" }), false)).not.toThrow();
    expect(paidOnCommand(dir)).toBe(`node scripts/dev-ai.mjs real ${dir} paid`);
  });
});

describe("替身音频", () => {
  it("时长按字数估：中文约 4.5 字一秒，至少 1 秒", () => {
    expect(standInSeconds("一二三四五六七八九")).toBe(2);
    expect(standInSeconds("hi")).toBe(1);
    expect(standInSeconds("one two three four five six seven eight nine ten eleven twelve thirteen")).toBe(5);
  });

  it("是一段合法的 WAV（很轻的提示音，不是纯静音：配音中心会切掉首尾静音），长度对", () => {
    const wav = standInWav(1.5);
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.toString("ascii", 8, 12)).toBe("WAVE");
    const rate = wav.readUInt32LE(24);
    const bytes = wav.readUInt32LE(40);
    expect(bytes / 2 / rate).toBeCloseTo(1.5, 3);
    const peak = Math.max(...Array.from({ length: 2000 }, (_, i) => Math.abs(wav.readInt16LE(44 + i * 2))));
    expect(peak).toBeGreaterThan(300); // above the hub's −45 dB silence cut
    expect(peak).toBeLessThan(2000); // quiet
  });

  it("花钱的声音在替身模式下换一个缓存名，免得切到真的以后还拿替身当成品", () => {
    expect(standInKey(true, devDir(), false)).toBe("-standin");
    expect(standInKey(false, devDir(), false)).toBe("");
    expect(standInKey(true, devDir({ paid: "real" }), false)).toBe("");
  });
});

describe("scripts/dev-ai.mjs", { timeout: 20_000 }, () => {
  it("可以只切花钱那一项，AI 那一项不动；再切回", async () => {
    const dir = devDir();
    const on = await devAi("real", dir, "paid");
    expect(on.stdout).toContain(`node scripts/dev-ai.mjs fake ${dir} paid`);
    expect(aiMode(dir, false)).toBe("fake");
    expect(paidMode(dir, false)).toBe("real");
    expect((await devAi("status", dir)).stdout).toContain("假 AI；花钱的配音和生成：真的");
    await devAi("fake", dir, "paid");
    expect(paidMode(dir, false)).toBe("fake");
    expect(existsSync(join(dir, DEV_AI_FILE))).toBe(false);
  });

  it("只开 AI 时，花钱那一项保持原样（没写过就还是替身）", async () => {
    const dir = devDir();
    await devAi("real", dir, "ai");
    expect(aiMode(dir, false)).toBe("real");
    expect(paidMode(dir, false)).toBe("fake");
    const kept = devDir({ mode: "fake", paid: "real", why: "客户交付" });
    await devAi("real", kept, "ai");
    expect(paidMode(kept, false)).toBe("real");
    expect(JSON.parse(readFileSync(join(kept, DEV_AI_FILE), "utf8")).why).toBe("客户交付");
  });

  it("不带第三个参数时两项一起切（和以前一样）", async () => {
    const dir = devDir();
    await devAi("real", dir);
    expect([aiMode(dir, false), paidMode(dir, false)]).toEqual(["real", "real"]);
    await devAi("fake", dir);
    expect([aiMode(dir, false), paidMode(dir, false)]).toEqual(["fake", "fake"]);
  });

  it("不认 .aicut-dev 以外的目录，也不认别的第三个参数", async () => {
    await expect(devAi("real", join(box, "Movies", PRODUCT.storage.dataDir), "paid")).rejects.toMatchObject({ code: 2 });
    await expect(devAi("real", devDir(), "voice")).rejects.toMatchObject({ code: 2 });
  });
});
