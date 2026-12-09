import { describe, expect, it } from "vitest";
import { inspectShot, type InspectFrame } from "../src/core/motion/inspect.ts";
import { contentShare, EMPTY_CONTENT, emptyPicture } from "../src/core/motion/picture.ts";
import { actionable, HARD, problemKey, type Problem, type ProblemType } from "../src/server/motion/craft.ts";

const W = 96, H = 54;
/** 一张缩小的画面：暗色渐变底（像暗角）+ 胶片颗粒，可以画一行「字」、一个「主体」 */
const frame = (o: { text?: boolean; subject?: boolean; grain?: number } = {}) => {
  const px = new Uint8Array(W * H * 4);
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = 20 + Math.round((y / H) * 18) + Math.round((rand() - 0.5) * (o.grain ?? 8));
    if (o.text && y >= 4 && y < 9 && x >= 6 && x < 40 && (x + y) % 3 === 0) v = 230; // 一行字：方框 6–40 × 4–9
    if (o.subject && (x - 60) ** 2 + (y - 30) ** 2 < 140) v = 70 + ((x * 7 + y * 5) % 3) * 30; // 一张暗唱片：比底亮一点，带纹路
    px.set([v, v, v, 255], (y * W + x) * 4);
  }
  return px;
};
const textRect = [[6 * 10, 4 * 10, 40 * 10, 9 * 10]] as const; // 原尺寸 960 宽，缩小比例 0.1

describe("画面除了字有没有东西（第 2 镜只剩一行字被当成做好）", () => {
  it("只有字、暗角和颗粒：字的方框不算，几乎没有边缘；画了一个暗暗的主体就有", () => {
    const onlyText = contentShare(frame({ text: true }), W, H, textRect, 0.1);
    expect(onlyText).toBeLessThan(EMPTY_CONTENT);
    expect(contentShare(frame({ text: true }), W, H, [], 0.1)).toBeGreaterThan(EMPTY_CONTENT); // 字不排除就会误当成有画面
    expect(contentShare(frame({ text: true, subject: true }), W, H, textRect, 0.1)).toBeGreaterThan(EMPTY_CONTENT);
  });

  it("一大块纯色图形：只有轮廓是边缘，但面积大，也算画了东西", () => {
    const px = frame({ text: true, grain: 0 });
    for (let y = 20; y < 50; y++) for (let x = 50; x < 90; x++) px.set([180, 180, 180, 255], (y * W + x) * 4);
    expect(contentShare(px, W, H, textRect, 0.1)).toBeGreaterThan(0.1);
  });

  it("一镜里各刻的中位数：多数时刻空着才算「只有字」（开头淡入的那一两帧空着不算）", () => {
    expect(emptyPicture([0, 0, 0.001, 0.002])).toBe(true);
    expect(emptyPicture([0, 0.004, 0.06, 0.07, 0.08])).toBe(false);
    expect(emptyPicture([undefined, undefined])).toBe(false); // 没量就不判
  });

  it("量出来只有字：报「画面只有字」；它是硬伤，改过一次还在也照样交回去改", () => {
    const f = (t: number, content: number): InspectFrame => ({ t, texts: [], change: 0.01, moved: 0.01, novel: t === 0, content });
    const types = (cs: number[], o: { picture?: boolean; big?: boolean } = { picture: true }) => inspectShot(cs.map((c, k) => ({ ...f(k / 4, c), texts: o.big ? [{ text: "4854", rect: [400, 200, 1500, 800] as [number, number, number, number], size: 400, cut: false, caption: false }] : [] })), { size: { width: 1920, height: 1080 }, seconds: 2, picture: o.picture }).map((x) => x.type);
    expect(types([0, 0, 0, 0, 0, 0, 0, 0])).toContain("empty");
    expect(types([0, 0.05, 0.06, 0.06, 0.07, 0.07, 0.08, 0.08])).not.toContain("empty");
    // 通用代码动画（标题卡）不查；字本身占了一成以上画面（大字结论、数字当画面）不算
    expect(types([0, 0, 0, 0, 0, 0, 0, 0], {})).not.toContain("empty");
    expect(types([0, 0, 0, 0, 0, 0, 0, 0], { picture: true, big: true })).not.toContain("empty");
    expect(HARD.has("empty")).toBe(true);
    expect(HARD.has("seek")).toBe(true);
    const sent = new Set<string>();
    const p: Problem = { type: "empty", what: "画面除了字几乎是空的", by: "measure" };
    sent.add(problemKey(p));
    expect(actionable([p], new Map<ProblemType, number>(), 5, sent)).toHaveLength(1);
  });
});
