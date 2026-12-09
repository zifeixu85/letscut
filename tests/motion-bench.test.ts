import { describe, expect, it } from "vitest";
import { benchTable, BENCH_TOPICS, putRun, REFERENCE, type BenchRun } from "../src/server/motion/bench.ts";
import { paceFromUpdates, pictureUpdates } from "../src/server/motion/pace.ts";

/** 一帧 20×20 的灰度图：底色 30，一个方块 200 */
function frame(box: [number, number, number, number]): Uint8Array {
  const f = new Uint8Array(400).fill(30);
  for (let y = box[1]; y < box[3]; y++) for (let x = box[0]; x < box[2]; x++) f[y * 20 + x] = 200;
  return f;
}

describe("画面多久换一次（参考片和样片同一把尺子）", () => {
  it("换了构图算一次更新；同一张图上多了一小块不算", () => {
    const a = frame([2, 2, 10, 10]);
    const b = frame([2, 2, 11, 10]); // 多出一列：一小块
    const c = frame([12, 12, 19, 19]); // 换到另一边
    expect(pictureUpdates([a, a, b, b, c, c], 4)).toEqual([0, 1]);
  });

  it("节奏：每分钟几次、中间隔多久、最长多久、超过 3 秒没更新的占比", () => {
    const p = paceFromUpdates([0, 1, 2, 7], 10);
    expect(p.perMin).toBe(24);
    expect(p.longestGap).toBe(5);
    expect(p.staleShare).toBeCloseTo(0.2);
  });
});

describe("固定考题", () => {
  it("三个固定题目：冰、邓巴数、幸存者偏差", () => {
    expect(BENCH_TOPICS.map((t) => t.name)).toEqual(["冰", "邓巴数", "幸存者偏差"]);
  });

  it("表格：参考片一行在上，最近一次在最前，评价跟在那一次下面", () => {
    const row = { name: "冰", seconds: 64, hook: { ok: true, stay: 6 }, picture: { seconds: 64, updates: 30, perMin: 28.1, medianGap: 1.5, longestGap: 4, staleShare: 0.02 }, reading: { states: 20, rushed: 2, over: 1.5 }, quiet: 0, voiceOverMusic: 14, sfxPerMinute: 40, reproducible: { ok: 10, total: 10 }, viewer: 6 };
    const runs: BenchRun[] = [
      { label: "第一次", date: "2026-11-10", commit: "aaa", rows: [row], notes: [{ date: "2026-11-10", text: "信息量太多了" }] },
      { label: "第二次", date: "2026-11-10", commit: "bbb", rows: [{ ...row, reading: { states: 18, rushed: 0, over: 0 } }], notes: [] },
    ];
    const t = benchTable(runs);
    expect(t.indexOf("第二次")).toBeLessThan(t.indexOf("第一次"));
    expect(t).toContain(REFERENCE.picture);
    expect(t).toContain("| 冰 | 64 | 6/10 过 | 28.1，4 秒 | 0/18，0 秒 |");
    expect(t).toContain("「信息量太多了」");
    // 文案检查 11-11 起才有：旧的几次写「—」，有的写开头、镜尾钩子、禁用写法
    expect(t).toMatch(/\| 6\/10 \| — \|/);
    expect(benchTable([{ ...runs[0]!, rows: [{ ...row, copy: { opening: true, hooks: { open: 2, total: 9 }, banned: 3, numbers: 1 } }] }])).toContain("| 6/10 | 问句，2/9，3 处 |");

    // 量法改了，旧版本用新尺子重量：只换数字，评价、日期、commit 留着；新的一次记现在的 commit
    const head = () => "ccc";
    const again = putRun(runs, "第一次", [{ ...row, reading: { states: 25, rushed: 1, over: 0.3 } }], { date: "2026-11-11", head });
    expect(again.runs).toHaveLength(2);
    expect(again.run).toMatchObject({ date: "2026-11-10", commit: "aaa", notes: runs[0]!.notes });
    expect(again.run.rows[0]!.reading.states).toBe(25);
    expect(putRun(runs, "第三次", [row], { date: "2026-11-11", head }).run).toMatchObject({ commit: "ccc", notes: [] });
  });
});
