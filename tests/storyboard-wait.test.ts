import { describe, expect, it } from "vitest";
import { aboutText, waitLine } from "../src/web/storyboard/wait.ts";
import { expectFrom } from "../src/workbenches/storyboard/timings.ts";

/** 等 AI 时那一行：在做什么、大约多久、久了改口（说完一句话那一屏太空） */

const at = Date.parse("2026-11-12T10:00:00Z");
const ago = (s: number) => new Date(at - s * 1000).toISOString();

describe("等方向：大约多久", () => {
  it("says the range in whole minutes", () => {
    expect(aboutText({ lo: 60, hi: 180 })).toBe("大约 1–3 分钟");
    expect(aboutText({ lo: 100, hi: 130 })).toBe("大约 2–3 分钟");
    expect(aboutText({ lo: 110, hi: 120 })).toBe("大约 2 分钟");
    expect(aboutText({ lo: 20, hi: 45 })).toBe("大约不到 1 分钟");
  });

  it("estimates from the last runs on this computer, or 1–3 minutes without any", () => {
    expect(expectFrom(undefined, { lo: 60, hi: 180 })).toEqual({ lo: 60, hi: 180 });
    expect(expectFrom([95, 140, 120], { lo: 60, hi: 180 })).toEqual({ lo: 86, hi: 154 });
    // very quick runs still say a minute
    expect(expectFrom([5], { lo: 60, hi: 180 })).toEqual({ lo: 30, hi: 60 });
  });

  it("one line: what is happening and about how long; after a minute how long so far", () => {
    const e = { lo: 60, hi: 180 };
    expect(waitLine("正在想 3 个方向", { since: ago(20), expect: e, at })).toEqual({ text: "正在想 3 个方向 · 大约 1–3 分钟", late: false });
    expect(waitLine("正在想 3 个方向", { since: ago(130), expect: e, at })).toEqual({ text: "正在想 3 个方向 · 大约 1–3 分钟 · 已经 2 分钟", late: false });
    // without a board yet: no start time, the usual range
    expect(waitLine("正在想 3 个方向")).toEqual({ text: "正在想 3 个方向 · 大约 1–3 分钟", late: false });
  });

  it("only when it takes far longer than usual: says so, and 重新想 is offered", () => {
    const e = { lo: 60, hi: 180 };
    // half again past the longest (270 s)
    expect(waitLine("正在想 3 个方向", { since: ago(260), expect: e, at }).late).toBe(false);
    expect(waitLine("正在想 3 个方向", { since: ago(380), expect: e, at })).toEqual({ text: "比平时久了点 · 已经 6 分钟", late: true });
    // a quick step: at least a minute past the longest
    expect(waitLine("在写分镜", { since: ago(100), expect: { lo: 30, hi: 60 }, at }).late).toBe(false);
    expect(waitLine("在写分镜", { since: ago(130), expect: { lo: 30, hi: 60 }, at }).late).toBe(true);
  });

  it("the local AI went quiet and it is trying once more: says so, with how long so far, not as late", () => {
    const e = { lo: 60, hi: 180 };
    expect(waitLine("在写分镜", { since: ago(20), expect: e, at, retrying: true })).toEqual({ text: "AI 没有回应，正在重来", late: false });
    // five minutes of nothing before it: past the usual, still not 「比平时久了点」 (it is already trying again)
    expect(waitLine("在写分镜", { since: ago(330), expect: e, at, retrying: true })).toEqual({ text: "AI 没有回应，正在重来 · 已经 5 分钟", late: false });
  });
});
