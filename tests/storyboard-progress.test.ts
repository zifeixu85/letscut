import { describe, expect, it } from "vitest";
import type { Storyboard } from "../src/core/storyboard/model.ts";
import { paceOf, SHOT_GUESS_S, shotEnded, shotStage, shotStarted, shotsNow } from "../src/workbenches/storyboard/progress.ts";

/** 画面做到哪了：每镜第几轮、做了多久，全片几镜做好、大约还要多久（等了 26 分钟看不出在生成） */

const T0 = Date.parse("2026-11-11T10:00:00.000Z");
const min = 60_000;
const shot = (id: string, done = false) => ({ id, stale: [], clip: done ? { status: "ok", assetId: `ast_${id}` } : { status: "none" } }) as unknown as Storyboard["shots"][number];
const board = (id: string, n: number, done = 0) => ({ id, shots: Array.from({ length: n }, (_, i) => shot(`s${i + 1}`, i < done)) });

describe("每镜在做到哪", () => {
  it("keeps when each shot started, its round and step, and forgets it once ended", () => {
    shotStarted("b1", "s1", T0);
    shotStage("b1", "s1", { round: 2, of: 3, step: "review" });
    expect(shotsNow("b1")).toEqual({ s1: { since: new Date(T0).toISOString(), round: 2, of: 3, step: "review" } });
    shotEnded("b1", "s1", false, T0 + 5 * min);
    expect(shotsNow("b1")).toEqual({});
  });
});

describe("全片还要多久", () => {
  it("guesses from a shot's usual time before any is done: 11 shots, 3 at a time", () => {
    const b = board("b2", 11);
    for (const s of ["s1", "s2", "s3"]) shotStarted("b2", s, T0);
    const p = paceOf(b, T0 + 2 * min);
    expect(p).toMatchObject({ done: 0, total: 11, working: 3, measured: false, perShot: SHOT_GUESS_S });
    // 3 shots with 4 minutes left each, 8 waiting at 6: (12 + 48) / 3 = 20 minutes
    expect(p.etaSeconds).toBe(20 * 60);
  });

  it("goes by the shots done this time once there are some, never quicker than the slowest one in hand", () => {
    const b = board("b3", 4, 2);
    shotStarted("b3", "s1", T0);
    shotEnded("b3", "s1", true, T0 + 10 * min);
    shotStarted("b3", "s2", T0);
    shotEnded("b3", "s2", true, T0 + 12 * min);
    shotStarted("b3", "s3", T0 + 12 * min);
    const p = paceOf(b, T0 + 13 * min);
    // a shot takes 11 minutes here; s3 has 10 left, s4 waits: (10 + 11) / 3 = 7, but s3 alone needs 10
    expect(p).toMatchObject({ done: 2, working: 1, measured: true, perShot: 11 * 60 });
    expect(p.etaSeconds).toBe(10 * 60);
    // a shot that only reused its picture tells nothing about the time
    shotStarted("b3", "s3", T0);
    shotEnded("b3", "s3", false, T0 + 1000);
    expect(paceOf(b, T0).perShot).toBe(11 * 60);
  });

  it("says nothing is left when every shot is done", () => {
    expect(paceOf(board("b4", 3, 3)).etaSeconds).toBe(0);
  });
});
