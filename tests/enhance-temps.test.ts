import { vi } from "vitest";
vi.hoisted(() => {
  process.env.AICUT_HOME = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/aicut-enhance-temps-${process.pid}`;
});

import { existsSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DATA_ROOT } from "../src/server/config.ts";
import { dropStaleTemps, ENHANCED_DIR, OLD_TEMP_MS, tempIn } from "../src/server/enhance/steps.ts";

/**
 * 增强留下的临时文件：只在应用自己的 cache/enhanced 下面清，名字严格匹配；
 * 带进程号的按「进程已不在」清，这个进程自己的不碰；没有进程号的旧名字超过 6 小时才清；别的文件、别的目录不碰。
 */

afterAll(() => rmSync(DATA_ROOT, { recursive: true, force: true }));
const DEAD = 999999;

describe("增强的临时文件", () => {
  it("新的临时名带进程号", () => {
    expect(basename(tempIn(ENHANCED_DIR, ".mp4", "part"))).toMatch(new RegExp(`^\\.part-${process.pid}-[\\w-]{6}\\.mp4$`));
    expect(basename(tempIn(ENHANCED_DIR, ".png"))).toMatch(new RegExp(`^\\.${process.pid}-[\\w-]{6}\\.png$`));
  });

  it("只清进程已不在的、超过 6 小时的旧名字；自己的、新的旧名字、别的文件都留着", async () => {
    const dir = join(ENHANCED_DIR, "k1");
    mkdirSync(dir, { recursive: true });
    const files = {
      deadPart: `.part-${DEAD}-abc123.mp4`, deadStep: `.${DEAD}-abc123.mp4`,
      minePart: `.part-${process.pid}-abc123.mp4`, mineStep: `.${process.pid}-abc123.png`,
      oldFresh: ".part-abc123.mp4", oldStale: ".part-def456.webm", oldStaleStep: ".ghi789.mp4",
      result: "enhanced.mp4", chain: "chain.json", seven: ".part-abcdefg.mp4", other: ".DS_Store",
    };
    for (const f of Object.values(files)) writeFileSync(join(dir, f), "x");
    const hoursAgo = (Date.now() - OLD_TEMP_MS - 3600_000) / 1000;
    for (const f of [files.oldStale, files.oldStaleStep]) utimesSync(join(dir, f), hoursAgo, hoursAgo);
    const dropped = await dropStaleTemps(dir);
    expect(dropped.sort()).toEqual([files.deadPart, files.deadStep, files.oldStale, files.oldStaleStep].sort());
    expect(readdirSync(dir).sort()).toEqual([files.minePart, files.mineStep, files.oldFresh, files.result, files.chain, files.seven, files.other].sort());
  });

  it("cache/enhanced 外面的目录一个都不看", async () => {
    const elsewhere = join(DATA_ROOT, "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(join(elsewhere, `.part-${DEAD}-abc123.mp4`), "x");
    expect(await dropStaleTemps(elsewhere)).toEqual([]);
    expect(await dropStaleTemps(`${ENHANCED_DIR}-other`)).toEqual([]);
    expect(existsSync(join(elsewhere, `.part-${DEAD}-abc123.mp4`))).toBe(true);
  });
});
