import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LogFile, maskSecrets, teeToLog } from "../src/server/base/log.ts";

/**
 * 服务端日志文件（<数据目录>/logs/server.log）：安装版没有终端，服务端说的话要落到这里。
 * 有上限：一个文件满了就换下一个，只留几个，整个文件夹不会一直长；像密钥、令牌的东西不写进去。
 */

let root: string;
beforeAll(async () => { root = await mkdtemp(join(tmpdir(), "aicut-server-log-")); });
afterAll(() => rm(root, { recursive: true, force: true }));

const folderBytes = (dir: string) => readdirSync(dir).reduce((n, f) => n + statSync(join(dir, f)).size, 0);

describe("服务端日志", () => {
  it("写满就轮换，只留 3 个文件，整个文件夹不超过 3 × 上限；最新的一行在 server.log 里", () => {
    const dir = join(root, "rotate");
    const log = new LogFile({ dir, maxBytes: 4096, keep: 3 });
    for (let i = 0; i < 2000; i++) log.line("out", `第 ${i} 行 ${"x".repeat(40)}`);
    log.close();
    expect(readdirSync(dir).sort()).toEqual(["server.1.log", "server.2.log", "server.log"]);
    expect(folderBytes(dir)).toBeLessThanOrEqual(3 * 4096);
    for (const f of readdirSync(dir)) expect(statSync(join(dir, f)).size).toBeLessThanOrEqual(4096);
    expect(readFileSync(join(dir, "server.log"), "utf8")).toContain("第 1999 行");
    expect(readFileSync(join(dir, "server.1.log"), "utf8")).not.toContain("第 1999 行");
  });

  it("重启接着写同一个文件，不清空；大小照旧算上原来的", () => {
    const dir = join(root, "reopen");
    const a = new LogFile({ dir, maxBytes: 4096 });
    a.line("out", "第一次启动");
    a.close();
    const b = new LogFile({ dir, maxBytes: 4096 });
    b.line("out", "第二次启动");
    b.close();
    const text = readFileSync(join(dir, "server.log"), "utf8");
    expect(text).toContain("第一次启动");
    expect(text).toContain("第二次启动");
    expect(text).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z out 第一次启动$/m);
  });

  it("像密钥、令牌的东西遮掉，别的字不动", () => {
    expect(maskSecrets("调用失败 Authorization: Bearer abcdefghijklmnop123")).not.toContain("abcdefghijklmnop123");
    expect(maskSecrets('{"apiKey":"k-1234567890abcdef","name":"配音"}')).toBe('{"apiKey":"***","name":"配音"}');
    expect(maskSecrets("key sk-proj-ABCDEFGHIJKLMNOPQRST")).not.toContain("ABCDEFGHIJKLMNOPQRST");
    expect(maskSecrets("token=0123456789abcdef&x=1")).toBe("token=***&x=1");
    expect(maskSecrets("ffmpeg 退出码 1：No space left on device")).toBe("ffmpeg 退出码 1：No space left on device");
  });

  it("stdout、stderr 原样照常输出，同时一行一行进日志（分几次写的半行拼成一行）；撤掉后不再写", () => {
    const dir = join(root, "tee");
    const log = new LogFile({ dir });
    const undo = teeToLog(log);
    process.stderr.write("半");
    process.stderr.write("行拼起来\n");
    process.stdout.write("一行 token=abcdef123456\n");
    undo();
    process.stderr.write("撤掉以后\n");
    log.close();
    const text = readFileSync(join(dir, "server.log"), "utf8");
    expect(text).toMatch(/ err 半行拼起来$/m);
    expect(text).toMatch(/ out 一行 token=\*\*\*$/m);
    expect(text).not.toContain("撤掉以后");
  });

  it("日志文件夹写不了（被一个同名文件占着）：不抛错，服务照常", () => {
    writeFileSync(join(root, "blocked"), "一个文件");
    const log = new LogFile({ dir: join(root, "blocked", "logs") });
    expect(() => { log.line("err", "写不进去"); log.line("err", "再写一次"); }).not.toThrow();
    expect(existsSync(join(root, "blocked", "logs"))).toBe(false);
  });
});
