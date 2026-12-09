import { describe, expect, it } from "vitest";
import { Said, ledgerIssues, ledgerPrompt, saidFrom, withSaid, type SaidAnswer } from "../src/core/storyboard/ledger.ts";

// 长片的已讲账本：给 AI 看的账、AI 交的账怎么记、整条的账怎么查

const empty: SaidAnswer = { metaphors: [], props: [], numbers: [], opens: [], closes: [] };
const shots = (...narration: string[]) => narration.map((n) => ({ narration: n, lines: [] as string[] }));
/** a part's books written from an answer, with the labels the prompt before it gave */
const write = (before: Array<{ said?: Said }>, a: Partial<SaidAnswer>, said: string[], last = false) =>
  ({ said: saidFrom({ ...empty, ...a }, ledgerPrompt(before, { last }).table, shots(...said)) });

describe("给 AI 看的账", () => {
  it("the first part has no books; a part after an old one (written before the books) is told so", () => {
    expect(ledgerPrompt([], { last: false }).text).toMatch(/^这是第一段，前面没有账。\n写完把这一段的账记进 said/);
    expect(ledgerPrompt([{}], { last: false }).text).toMatch(/^前面的段没有记账。/);
  });

  it("numbers and open questions get labels the answer can name; answered questions are not shown; the last part is told to answer them all and open none", () => {
    const p1 = write([], { metaphors: ["把预算比作油箱"], props: ["菜单"], opens: [{ ref: "", text: "先试哪样？" }, { ref: "", text: "要不要装修？" }] }, ["早餐店开张前先试什么？"]);
    const p2 = write([p1], { numbers: [{ ref: "", what: "回本要多久", value: "18 个月" }], closes: ["Q2"] }, ["回本要 18 个月。"]);
    const mid = ledgerPrompt([p1, p2], { last: false });
    expect(mid.text).toContain("- 用过的比喻：把预算比作油箱。");
    expect(mid.text).toContain("- 出场过的东西：菜单。");
    expect(mid.text).toContain("- 报过的数字：N1 回本要多久：18 个月。");
    expect(mid.text).toContain("- 还没回答的问题：Q1 第 1 段问的「先试哪样？」。这一段讲到的就回答");
    expect(mid.text).not.toContain("要不要装修");
    expect(mid.table).toEqual({ numbers: { N1: p2.said.numbers[0]!.id }, questions: { Q1: p1.said.opens[0]!.id } });
    expect(ledgerPrompt([p1, p2], { last: true }).text).toContain("这是最后一段：还没回答的每一个都要在这一段回答掉，closes 填全，也不再抛新问题。");
  });

  it("a part changed again sees its own books with labels, a number it shares with a part before listed once", () => {
    const p1 = write([], { numbers: [{ ref: "", what: "回本要多久", value: "18 个月" }] }, ["18 个月回本"]);
    const own = write([p1], { metaphors: ["把菜单比作问卷"], numbers: [{ ref: "N1", what: "回本要多久", value: "18 个月" }, { ref: "", what: "试卖几天", value: "7 天" }], opens: [{ ref: "", text: "卖不动怎么办？" }] }, ["先试卖 7 天，18 个月回本"]).said;
    const p = ledgerPrompt([p1], { last: false, own });
    expect(p.text).toContain("这一段原来记的账（后面的段可能接着用）：比喻 把菜单比作问卷；数字 N2 试卖几天：7 天；问题 Q1「卖不动怎么办？」。没改到的照原样记进 said，ref 填原来的编号。");
    // kept by its label: the same entry, so a later part answering it still does
    const again = saidFrom({ ...empty, numbers: [{ ref: "n2", what: "试卖几天", value: "7 天" }], opens: [{ ref: "Q1", text: "卖不动怎么办？" }] }, p.table, shots("试卖 7 天，卖不动怎么办？"));
    expect(again.numbers[0]!.id).toBe(own.numbers[1]!.id);
    expect(again.opens[0]!.id).toBe(own.opens[0]!.id);
  });
});

describe("AI 交的账怎么记", () => {
  it("keeps only numbers the part really says (full-width digits and spaces aside); unknown labels are new entries; answers name only questions on the books", () => {
    const p1 = write([], { opens: [{ ref: "", text: "先试哪样？" }] }, ["先试哪样？"]);
    const table = ledgerPrompt([p1], { last: false }).table;
    const s = saidFrom({
      ...empty,
      numbers: [{ ref: "", what: "试卖几天", value: "７ 天" }, { ref: "N9", what: "回本", value: "18个月" }, { ref: "", what: "没说的", value: "42 个" }, { ref: "", what: "空的", value: "  " }],
      opens: [{ ref: "Q7", text: "  卖不动\n怎么办？ " }, { ref: "", text: "" }],
      closes: ["Q1", "q1", "Q5"],
    }, table, [{ narration: "试卖7天，回本要 18 个月。", lines: ["7 天"] }]);
    expect(s.numbers.map((x) => [x.what, x.value])).toEqual([["试卖几天", "７ 天"], ["回本", "18个月"]]);
    expect(new Set(s.numbers.map((x) => x.id)).size).toBe(2);
    expect(s.opens.map((x) => x.text)).toEqual(["卖不动 怎么办？"]);
    expect(s.closes).toEqual([p1.said.opens[0]!.id]);
  });

  it("an AI that lists everything is cut to ten of each, and long words are cut short", () => {
    const many = Array.from({ length: 30 }, (_, i) => `把第${i}样东西比作另一样很长很长很长很长很长很长很长很长很长很长很长的东西`);
    const s = saidFrom({ ...empty, metaphors: many, props: many, numbers: Array.from({ length: 20 }, (_, i) => ({ ref: "", what: `数${i}`, value: `${i}` })) }, { numbers: {}, questions: {} }, shots(Array.from({ length: 20 }, (_, i) => i).join("、")));
    expect(s.metaphors).toHaveLength(10);
    expect(s.metaphors.every((m) => m.length <= 40)).toBe(true);
    expect(s.props.every((m) => m.length <= 20)).toBe(true);
    expect(s.numbers).toHaveLength(10);
    expect(() => Said.parse(s)).not.toThrow();
  });
});

describe("整条的账怎么查", () => {
  const said = (s: Partial<Said>): { said: Said } => ({ said: Said.parse(s) });

  it("a thing given another number later (by its entry or by what it is), a metaphor used in two parts, a question still open once every part is written", () => {
    const parts = [
      said({ metaphors: ["把预算比作油箱"], numbers: [{ id: "n1", what: "回本要多久", value: "18 个月" }], opens: [{ id: "q1", text: "先试哪样？" }, { id: "q2", text: "要不要装修？" }] }),
      said({ numbers: [{ id: "n1", what: "回本要多久", value: "12 个月" }, { id: "n9", what: "回本 要多久", value: "两年" }], closes: ["q2"] }),
      said({ metaphors: ["把预算，比作油箱"], numbers: [{ id: "n1", what: "回本要多久", value: "18个月" }] }),
    ];
    expect(ledgerIssues(parts, { finished: true }).map((x) => [x.kind, x.text])).toEqual([
      ["number", "「回本要多久」第 1 段说 18 个月，第 2 段说 12 个月，前后不一样"],
      ["number", "「回本要多久」第 1 段说 18 个月，第 2 段说 两年，前后不一样"],
      ["metaphor", "比喻「把预算，比作油箱」第 1 段和第 3 段都用了"],
      ["open", "第 1 段问的「先试哪样？」到最后没回答"],
    ]);
    // not all written yet: an open question is still to be answered
    expect(ledgerIssues(parts, { finished: false }).map((x) => x.kind)).toEqual(["number", "number", "metaphor"]);
  });

  it("two numbers for one thing inside one part (before and after) are not called out; a question opened and answered in the same part is not open", () => {
    const parts = [said({ numbers: [{ id: "a", what: "成本", value: "100 元" }, { id: "b", what: "成本", value: "60 元" }], opens: [{ id: "q", text: "怎么省？" }], closes: ["q"] })];
    expect(ledgerIssues(parts, { finished: true })).toEqual([]);
  });

  it("a part without books: open questions are not checked (it may have answered them), numbers and metaphors still are", () => {
    const parts = [said({ opens: [{ id: "q", text: "先试哪样？" }], numbers: [{ id: "n", what: "几天", value: "7 天" }] }), {}, said({ numbers: [{ id: "n", what: "几天", value: "5 天" }] })];
    expect(ledgerIssues(parts, { finished: true }).map((x) => x.kind)).toEqual(["number"]);
  });

  it("a part's books are replaced, or dropped when it has none; the other parts untouched", () => {
    const parts = [{ id: "a", title: "一", said: Said.parse({ metaphors: ["旧的"] }) }, { id: "b", title: "二" }];
    const next = Said.parse({ metaphors: ["新的"] });
    expect(withSaid(parts, "a", next)).toEqual([{ id: "a", title: "一", said: next }, parts[1]]);
    expect(withSaid(parts, "a", undefined)).toEqual([{ id: "a", title: "一" }, parts[1]]);
    expect(withSaid(parts, "nope", next)).toEqual(parts);
  });
});
