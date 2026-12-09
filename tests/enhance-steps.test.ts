import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cachedStep } from "../src/server/enhance/steps.ts";

/**
 * 增强的中间步骤：结果（.json）先写、文件最后改名放好；两样都在才复用。
 * 以前是文件先放好、再写结果，退在中间时下次把这一步当成做完了、结果却是 null：防抖的放大比例当成 1，跟踪打码的框就偏了。
 */

const box = mkdtempSync(join(tmpdir(), "aicut-enhance-steps-"));
afterAll(() => rmSync(box, { recursive: true, force: true }));
let n = 0;
const stable = () => join(box, `stable-${++n}.mp4`);
/** a stand-in for the stabilizer: writes its frames, answers how much it zoomed */
const stabilize = (calls: string[]) => async (tmp: string) => { calls.push(tmp); await writeFile(tmp, "frames"); return { zoom: 1.12 }; };

describe("中间步骤的缓存", () => {
  it("做完：文件和结果都在，下次直接用（不再做）", async () => {
    const f = stable();
    const calls: string[] = [];
    expect(await cachedStep(f, stabilize(calls))).toEqual({ result: { zoom: 1.12 }, cached: false });
    expect(await cachedStep(f, stabilize(calls))).toEqual({ result: { zoom: 1.12 }, cached: true });
    expect(calls).toHaveLength(1);
  });

  it("文件在、结果不在（老写法退在中间留下的）：重新做，不当成「没有结果」", async () => {
    const f = stable();
    writeFileSync(f, "frames");
    const calls: string[] = [];
    expect((await cachedStep(f, stabilize(calls))).result).toEqual({ zoom: 1.12 });
    expect(calls).toHaveLength(1);
  });

  it("结果在、文件不在（新写法退在两步之间）：重新做", async () => {
    const f = stable();
    writeFileSync(`${f}.json`, JSON.stringify({ zoom: 1.12 }));
    const calls: string[] = [];
    expect((await cachedStep(f, stabilize(calls))).cached).toBe(false);
    expect(calls).toHaveLength(1);
    expect(existsSync(f)).toBe(true);
  });

  it("做失败：不留临时文件，也不留结果", async () => {
    const f = stable();
    await expect(cachedStep(f, async (tmp) => { await writeFile(tmp, "half"); throw new Error("防抖失败"); })).rejects.toThrow("防抖失败");
    expect(existsSync(f) || existsSync(`${f}.json`)).toBe(false);
    expect(readdirSync(box).filter((x) => x.startsWith("."))).toEqual([]);
  });
});
