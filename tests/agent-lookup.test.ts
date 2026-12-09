import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/**
 * 测试里不去找本机真的 Codex / Claude（快速组里一个测试在负载高时起了两次 zsh，是 resolveBinary 没被
 * 桩掉、去登录 shell 里找 codex；找到的话会真跑 AI）。AICUT_AGENT_LOOKUP=none（每个测试文件都设）时：不起登录 shell、
 * 不看常见安装位置，答「没有」，并带着调用处报一条警告（tests/arch-setup-all.ts 据此让那个测试文件失败）。
 * 这里在子进程里跑（tests/fixtures/agent-lookup.ts），免得这次故意的查找让本文件失败。
 */

const home = mkdtempSync(join(tmpdir(), "aicut-agent-lookup-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe("测试里不去找本机 AI", () => {
  it("没指定路径：不起任何进程，答没有，警告里写着是哪里去找的", () => {
    const out = execFileSync(join(process.cwd(), "node_modules/.bin/tsx"), ["tests/fixtures/agent-lookup.ts"], {
      env: { ...process.env, AICUT_HOME: home, AICUT_AGENT_LOOKUP: "none" }, encoding: "utf8",
    });
    const r = JSON.parse(out) as { codex: string | null; warnings: Array<{ code?: string; message: string }>; started: string[] };
    expect(r.codex).toBeNull();
    expect(r.started, "登录 shell 没起").toEqual([]);
    const w = r.warnings.find((x) => x.code === "AICUT_AGENT_LOOKUP");
    expect(w?.message).toMatch(/测试里去找了本机 codex/);
    expect(w?.message, "写着从哪里调用").toMatch(/tests\/fixtures\/agent-lookup\.ts/);
  });
});
