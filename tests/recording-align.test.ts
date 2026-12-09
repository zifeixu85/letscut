import { describe, expect, it } from "vitest";
import { alignDeck, flipsToActions, type SpokenLine } from "../src/core/recording/align.ts";
import type { DeckPage } from "../src/core/recording/deck.ts";

const page = (n: number, text: string, notes = "", stepTexts: string[] = [], hidden = false): DeckPage => ({ n, steps: stepTexts.length, stepTexts, text, notes, hidden });

/** 五页的小讲稿：第 3 页分两步，第 4 页放映时跳过 */
const DECK: DeckPage[] = [
  page(1, "从会编程到企业交付 我的实战路径", "大家好，今天聊聊怎么把东西交付出去"),
  page(2, "你现在理解的交付是什么", "先听听大家的想法，最难的是哪一步"),
  page(3, "做这件事的人 懂技术 懂工程 懂业务", "三样能力", ["懂技术 会用新工具 爱折腾", "懂业务 才是关键"]),
  page(4, "隐藏页 备用材料", "", [], true),
  page(5, "报价怎么定 按价值收费", "最后讲讲报价"),
];

const line = (start: number, text: string): SpokenLine => ({ start, end: start + 4, text });

const TALK: SpokenLine[] = [
  line(0, "大家好，我是主讲人"),
  line(5, "今天聊聊怎么从会编程走到企业交付"),
  line(12, "先听听大家的想法，你现在理解的交付是什么"),
  line(20, "最难的是哪一步呢"),
  line(30, "做这件事的人要有三样能力"),
  line(38, "第一是懂技术，会用新工具，爱折腾"),
  line(50, "第三是懂业务，这才是关键"),
  line(64, "最后讲讲报价怎么定"),
  line(70, "我建议按价值收费"),
];

describe("按讲话内容定翻页点", () => {
  it("每页每步落在第一次讲到它的那句话上，页码只往前走，放映时跳过的页不出现", () => {
    const flips = alignDeck(DECK, TALK);
    expect(flips.map((f) => [f.page, f.step, f.at])).toEqual([[1, 0, 0], [2, 0, 12], [3, 0, 30], [3, 1, 38], [3, 2, 50], [5, 0, 64]]);
  });

  it("讲得清楚的翻页把握高；内容对不上的标低，让人看一眼", () => {
    const flips = alignDeck(DECK, TALK);
    expect(flips.find((f) => f.page === 2)!.level).toBe("high");
    const vague = alignDeck(DECK, [line(0, "大家好"), line(10, "嗯，我们继续"), line(20, "这个嘛，就这样"), line(30, "最后讲讲报价，按价值收费")]);
    expect(vague.filter((f) => f.level === "low" || f.level === "unspoken").map((f) => f.page)).toEqual(expect.arrayContaining([2, 3]));
  });

  it("给出依据：落在哪句话上", () => {
    const f = alignDeck(DECK, TALK).find((x) => x.page === 5)!;
    expect(f.said).toContain("报价");
  });

  it("一句都没讲到的页（被跳过）也排进表里，紧挨在下一页之前，标成没讲到", () => {
    const flips = alignDeck(DECK, [line(0, "大家好，今天聊聊怎么交付"), line(10, "你现在理解的交付是什么"), line(30, "最后讲讲报价怎么定，按价值收费")]);
    const p3 = flips.filter((f) => f.page === 3);
    expect(p3.map((f) => f.step)).toEqual([0, 1, 2]);
    expect(p3.every((f) => f.level === "unspoken")).toBe(true);
    const p5 = flips.find((f) => f.page === 5)!;
    expect(p3.every((f) => f.at < p5.at && f.at >= 10)).toBe(true);
  });

  it("没有讲话就只翻到第一页", () => {
    expect(alignDeck(DECK, []).map((f) => [f.page, f.at])).toEqual([[1, 0]]);
  });
});

describe("翻页表变成录制脚本", () => {
  it("每页第 0 步是跳到那页，之后每步是下一步；提前一点翻，画面在开口前已经到位", () => {
    const flips = alignDeck(DECK, TALK);
    const acts = flipsToActions(flips, { lead: 0.4 });
    expect(acts.slice(0, 5)).toEqual([
      { kind: "go", at: 0, page: 1 },
      { kind: "go", at: 11.6, page: 2 },
      { kind: "go", at: 29.6, page: 3 },
      { kind: "next", at: 37.6 },
      { kind: "next", at: 49.6 },
    ]);
  });
});
