import { describe, expect, it } from "vitest";
import { AppError } from "../src/server/base/app-error.ts";
import { run } from "../src/server/process.ts";

/**
 * run() 以前把程序的整个 stdout 留在内存里，没有上限（一个把画面或声音写到 stdout 的命令能占满内存）。现在：
 * 只看着输出走的调用方说不留（keepStdout: false）；其余的有上限，超了就停掉程序、说清楚，不悄悄截断（截断的 JSON 更糟）。
 */

const PRINT = (bytes: number) => ["-c", `head -c ${bytes} /dev/zero | tr '\\0' 'x'`];

describe("run() 的输出上限", () => {
  it("超过上限：停掉程序，报 errors.outputTooLarge（程序名，不带路径），不是拿着几百 MB 继续", async () => {
    const e = await run("/bin/sh", PRINT(300_000), { maxStdout: 100_000 }).then(() => null, (x: unknown) => x as AppError);
    expect(e).toBeInstanceOf(AppError);
    expect(e).toMatchObject({ key: "errors.outputTooLarge", params: { program: "sh" } });
  });

  it("不超过就照旧：整段 stdout 都在", async () => {
    const r = await run("/bin/sh", PRINT(50_000), { maxStdout: 100_000 });
    expect(r.stdout.length).toBe(50_000);
  });

  it("只看着输出走的（keepStdout: false）：onStdout 一段不少，结果里不留，也不受上限管", async () => {
    let seen = 0;
    const r = await run("/bin/sh", PRINT(300_000), { maxStdout: 100_000, keepStdout: false, onStdout: (d) => { seen += d.length; } });
    expect(seen).toBe(300_000);
    expect(r.stdout).toBe("");
  });
});
