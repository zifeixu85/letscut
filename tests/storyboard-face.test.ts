import { describe, expect, it } from "vitest";
import { shotFromVibe, type Piece, type Shot } from "../src/core/storyboard/model.ts";
import { faceOf, filmSeconds, stillCount, toAnimate } from "../src/web/storyboard/face.ts";

/** 一镜的几种样子（设计稿）：只有字在出 / 示意图 / 示意图有硬伤 / 在做动画 / 动画做好 */

const shot = (id: string, frame: Partial<Piece> = {}, clip: Partial<Piece> = {}): Shot => ({
  ...shotFromVibe({ role: "铺垫", lines: ["冰为什么浮着"], narration: "冰明明是固体，为什么浮在水上？", picture: "一杯水，冰块浮着", beats: [], energy: 0.5 }, id),
  frame: { status: "none", ...frame },
  clip: { status: "none", ...clip },
});
const idle = { running: false };

describe("分镜卡：一镜的样子", () => {
  it("only words while the still is coming: a sweep for the three being drawn, breathing for the rest", () => {
    const b = { ...idle, stillsJob: "job_1" };
    expect(faceOf(b, shot("a", { status: "working" }))).toEqual({ tag: false, dim: false, strip: { tone: "working", say: "正在出示意图" } });
    expect(faceOf(b, shot("a", { status: "waiting" }))).toEqual({ tag: false, dim: false, strip: { tone: "queued", say: "排队出示意图" } });
    // left over from a run the app was closed in: not drawing, just the words
    expect(faceOf(idle, shot("a", { status: "working" }))).toEqual({ tag: false, dim: false });
  });

  it("the still, marked 示意图", () => {
    expect(faceOf(idle, shot("a", { status: "ok", assetId: "ast_s" }))).toEqual({ still: "ast_s", tag: true, dim: false });
  });

  it("a still with a hard fault is not shown: the words stay, with the reason", () => {
    expect(faceOf(idle, shot("a", { status: "failed", error: "有字出了画面" }))).toEqual({ tag: false, dim: false, strip: { tone: "failed", say: "示意图没放：有字出了画面" } });
    expect(faceOf(idle, shot("a", { status: "failed" })).strip!.say).toBe("示意图没放：页面出错，画不出来");
  });

  it("while the shot is animated: the still faded, the round and step under it; no 示意图 tag", () => {
    const now = { since: new Date().toISOString(), round: 2, of: 3, step: "review" as const };
    const animating = shot("a", { status: "ok", assetId: "ast_s" }, { status: "working" });
    // on its own (先做这一镜的动画)
    expect(faceOf({ ...idle, animating: ["a"], now: { a: now } }, animating)).toEqual({ still: "ast_s", tag: false, dim: true, strip: { tone: "working", now } });
    // in the film
    expect(faceOf({ running: true, now: { a: now } }, animating).strip).toEqual({ tone: "working", now });
    // waiting its turn in the film
    expect(faceOf({ running: true }, shot("b", { status: "ok", assetId: "ast_s" }))).toEqual({ still: "ast_s", tag: false, dim: true, strip: { tone: "queued", say: "排队做动画" } });
    expect(faceOf({ running: true }, shot("b"))).toEqual({ tag: false, dim: false, strip: { tone: "queued", say: "排队做动画" } });
  });

  it("a still for words since changed is not the shot's picture: the words, waiting for the new one", () => {
    const s = shot("a", { status: "ok", assetId: "ast_s", key: "old" });
    expect(faceOf({ ...idle, staleStills: ["a"], stillsJob: "job_1" }, s)).toEqual({ tag: false, dim: false, strip: { tone: "queued", say: "排队出示意图" } });
    expect(faceOf({ ...idle, staleStills: ["a"] }, s)).toEqual({ tag: false, dim: false });
  });

  it("a shot whose animation failed in this film says so at once, not 排队", () => {
    expect(faceOf({ running: true }, shot("a", { status: "ok", assetId: "ast_s" }, { status: "failed", error: "x" }))).toEqual({ still: "ast_s", tag: false, dim: false, bad: "动画没做成" });
  });

  it("the animation once made, without the tag", () => {
    expect(faceOf(idle, shot("a", { status: "ok", assetId: "ast_s" }, { status: "ok", assetId: "ast_v" }))).toEqual({ clip: "ast_v", tag: false, dim: false });
  });

  it("an animation that failed: over the still a red mark, without one a red strip", () => {
    expect(faceOf(idle, shot("a", { status: "ok", assetId: "ast_s" }, { status: "failed", error: "x" }))).toEqual({ still: "ast_s", tag: false, dim: false, bad: "动画没做成" });
    expect(faceOf(idle, shot("a", {}, { status: "failed" })).strip).toEqual({ tone: "failed", say: "动画没做成" });
  });
});

describe("分镜卡：顶上的数和按钮旁边的时间", () => {
  const shots = [
    shot("a", { status: "ok", assetId: "s" }),
    shot("b", { status: "failed", error: "有字被切掉了" }),
    shot("c", { status: "working" }),
    shot("d", { status: "waiting" }),
    shot("e", {}, { status: "ok", assetId: "v" }),
    shot("f", { status: "waiting" }),
  ];

  it("counts the stills out (one not shown counts as out, an animation too)", () => {
    expect(stillCount({ shots })).toEqual({ done: 3, total: 6 });
  });

  it("says about how long 生成成品 takes: three shots at a time, then the music and the export", () => {
    expect(toAnimate({ shots })).toBe(5);
    // 5 shots → 2 rounds of 6 minutes, plus 2 minutes
    expect(filmSeconds({ shots, perShot: 360 })).toBe(2 * 360 + 120);
    // a shot to redo counts
    const stale = shots.map((s) => (s.id === "e" ? { ...s, stale: ["clip" as const] } : s));
    expect(toAnimate({ shots: stale })).toBe(6);
  });
});
