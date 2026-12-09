import { vi } from "vitest";
// 设置写到临时目录（在任何模块读它之前）
const env = vi.hoisted(() => {
  const before = process.env.AICUT_HOME;
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-motion-effort-test-${process.pid}`;
  return { before };
});
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { writeSettings } from "../src/server/services.ts";
import { runStructured } from "../src/server/structured.ts";

/** 示意图用低思考：runStructured 一次调用可以指定思考强度；不指定和以前一样 */
describe("runStructured 的思考强度", { timeout: 30_000 }, () => {
  let dir: string;
  let log: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "aicut-motion-effort-"));
    await mkdir(process.env.AICUT_HOME!, { recursive: true });
    log = join(dir, "args.log");
    // 两种 CLI 都由它顶替：记下启动参数；codex 把答案写到 -o 后面那个文件，claude 在 stdout 回 JSON
    const cli = join(dir, "cli.sh");
    await writeFile(cli, `#!/bin/sh\nprintf '%s\\037' "$@" >> '${log}'\nprintf '\\036' >> '${log}'\nclaude=1\nwhile [ $# -gt 0 ]; do [ "$1" = -o ] && { printf '{"ok":true}' > "$2"; claude=0; }; shift; done\n[ $claude = 1 ] && printf '{"type":"result","structured_output":{"ok":true},"usage":{"input_tokens":1,"output_tokens":1}}\\n'\nexit 0\n`);
    await chmod(cli, 0o755);
    await writeSettings({ codexPath: cli, claudePath: cli, codexModel: "model-for-test", claudeModel: "model-for-test" });
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
    await rm(process.env.AICUT_HOME!, { recursive: true, force: true });
    if (env.before === undefined) delete process.env.AICUT_HOME; else process.env.AICUT_HOME = env.before;
  });

  const call = async (agent: "codex" | "claude", effort?: "low" | "medium" | "high" | "max") => {
    await rm(log, { force: true });
    await writeSettings({ agent });
    await runStructured("看一下", z.object({ ok: z.boolean() }), effort ? { effort } : {});
    return (await readFile(log, "utf8")).split("\x1e")[0]!.split("\x1f");
  };
  const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

  it("Claude Code：给了就传 --effort，不给不传（用它自己的默认）", async () => {
    expect(after(await call("claude", "low"), "--effort")).toBe("low");
    expect(after(await call("claude", "high"), "--effort")).toBe("high");
    expect(await call("claude")).not.toContain("--effort");
  });

  it("Codex：传 model_reasoning_effort，不给还是 low（和以前一样），最高一档叫 xhigh", async () => {
    const effortOf = (args: string[]) => args.find((a) => a.startsWith("model_reasoning_effort="));
    expect(effortOf(await call("codex"))).toBe('model_reasoning_effort="low"');
    expect(effortOf(await call("codex", "medium"))).toBe('model_reasoning_effort="medium"');
    expect(effortOf(await call("codex", "max"))).toBe('model_reasoning_effort="xhigh"');
  });
});
