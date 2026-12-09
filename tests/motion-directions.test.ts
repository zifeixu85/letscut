import { describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ prompts: [] as string[], answer: null as unknown }));
vi.mock("../src/server/structured.ts", () => ({
  runStructured: async (prompt: string) => { calls.prompts.push(prompt); return calls.answer; },
}));
import { proposeVibeDirections } from "../src/server/motion/film-ai.ts";

const sound = { palette: "pluck", bpm: 96, root: "D", scale: "minor", progression: [1, 6, 3, 7], mood: "安静" };
const dir = (name: string, aspect: string, look: string) => ({ name, oneLine: "看飞机", protagonist: "一架飞机", emotion: "判断错再翻过来", firstTwoSeconds: "问该补哪", beats: "案例 → 翻过来", aspect, look, style: {}, sound, why: "因为" });
const answer = { oneThing: { core: "c", takeaway: "t", example: "e" }, directions: [dir("飞回来的飞机，该补哪？", "9:16", " 黑色机库里，一架顶光照着的金属飞机 "), dir("老歌为什么好听？", "16:9", "暖色台灯下的唱机和唱片"), dir("连赢七把是高手吗？", "3:4", "纯黑台面上一枚铬硬币")] };

describe("出方向：用户选了画幅就照用户的（选了横屏，三个方向却是竖、横、竖）", () => {
  it("给了画幅：提示词里写明三个方向都用它；AI 给错了也改回来", async () => {
    calls.prompts = [];
    calls.answer = answer;
    const r = await proposeVibeDirections("什么是幸存者偏差", { aspect: "16:9" });
    expect(r.directions.map((d) => d.aspect)).toEqual(["16:9", "16:9", "16:9"]);
    expect(calls.prompts[0]).toContain("用户自己选了 16:9（横屏），三个方向都用这个画幅");
    expect(calls.prompts[0]).not.toContain("用户没选");
  });

  it("没给（自动）：让方向自己选，在 why 里说为什么；3:4 还是归到竖屏", async () => {
    calls.prompts = [];
    calls.answer = answer;
    const r = await proposeVibeDirections("什么是幸存者偏差");
    expect(r.directions.map((d) => d.aspect)).toEqual(["9:16", "16:9", "9:16"]);
    expect(calls.prompts[0]).toContain("用户没选");
    expect(calls.prompts[0]).toContain("在 why 里用一句话说为什么选这个画幅");
  });

  it("每个方向带一句大白话的画风（颜色、材质、空间），给卡片当画风说明", async () => {
    calls.answer = answer;
    const r = await proposeVibeDirections("什么是幸存者偏差", { aspect: "1:1" });
    expect(r.directions[0]!.look).toBe("黑色机库里，一架顶光照着的金属飞机");
    expect(r.directions.map((d) => d.aspect)).toEqual(["1:1", "1:1", "1:1"]);
  });
});
