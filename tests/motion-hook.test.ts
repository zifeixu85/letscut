import { describe, expect, it, vi } from "vitest";

// 两次 AI 调用换成假的：第一次是只看前 3 秒的观众，第二次是对照题目的判断
const calls = vi.hoisted(() => ({ prompts: [] as string[], answers: [] as unknown[] }));
vi.mock("../src/server/structured.ts", () => ({
  runStructured: async (prompt: string) => { calls.prompts.push(prompt); return calls.answers.shift(); },
}));
import { HOOK_PASS, hookPasses, hookTest } from "../src/server/motion/film-ai.ts";

const run = async (stay: number, match: boolean) => {
  calls.prompts = [];
  calls.answers = [{ guess: "用二战飞机弹孔讲幸存者偏差", stay, why: "飞机挺清楚" }, { match, problem: match ? "" : "前 3 秒看不出在问什么" }];
  return hookTest({ topic: "幸存者偏差", sheet: Buffer.from(""), captions: "飞机回来满身弹孔" });
};

describe("开头 3 秒的检查（猜对了、想看 5 分以上就算过；只说问题，不改分镜的内容）", () => {
  it("猜对了在讲什么、想看 5 分以上就过；猜错了分再高也不过", async () => {
    expect(HOOK_PASS).toBe(5);
    expect(hookPasses(true, 5)).toBe(true);
    expect(hookPasses(true, 4)).toBe(false);
    expect(hookPasses(false, 9)).toBe(false);
    expect((await run(5, true)).ok).toBe(true);
    expect((await run(4, true)).ok).toBe(false);
    expect((await run(8, false)).ok).toBe(false);
  });

  it("判断只说哪里看不懂、哪里不想看，不许提议换案例或改分镜的内容", async () => {
    await run(4, true);
    const judge = calls.prompts[1]!;
    expect(judge).toContain(`意愿低于 ${HOOK_PASS}`);
    expect(judge).toContain("不提议换案例");
    expect(judge).toContain("由分镜定");
  });
});
