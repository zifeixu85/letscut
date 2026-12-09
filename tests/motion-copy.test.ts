import { describe, expect, it } from "vitest";
import { copyCheck, copyLine } from "../src/core/motion/copy.ts";

const shot = (narration: string, lines: string[] = []) => ({ narration, lines });

describe("copyCheck（文案检查：太有深意、没有悬念、没有钩子、AI 味太重）", () => {
  it("开头第一句是个问题才算点题", () => {
    expect(copyCheck({ shots: [shot("冰为什么浮起来，石蜡却沉下去？"), shot("先看石蜡。")] }).opening).toBe(true);
    expect(copyCheck({ shots: [shot("熟人圈为何约150人？好友却能上千。"), shot("先看石蜡。")] }).opening).toBe(true);
    expect(copyCheck({ shots: [shot("用一个虚构开店故事，倒着看看。"), shot("先看石蜡。")] }).opening).toBe(false);
    // 画面上第一行字是问题也算
    expect(copyCheck({ shots: [shot("大多数东西冻住会沉。", ["冰凭什么浮？"]), shot("先看石蜡。")] }).opening).toBe(true);
  });

  it("每一镜结尾给下一镜留钩子：问句、话没说完、转折或下一步；最后一镜不算", () => {
    const r = copyCheck({ shots: [
      shot("冰为什么浮？"),
      shot("同样一松手，这块冰却偏偏往上走。"), // 只是陈述，没留
      shot("先放石蜡，猜猜会怎样？"),
      shot("它沉了。可换成冰……"),
      shot("但这还没完：再往里看。"),
      shot("同一只碟，换成水。"), // 引向下一镜的半句：换个条件再来
      shot("所以冰会浮。"),
    ] });
    expect(r.hooks).toEqual({ open: 5, total: 6 });
    expect(r.hits.filter((h) => h.kind === "no-hook").map((h) => h.where)).toEqual(["第 2 镜旁白"]);
  });

  it("禁用写法：不是……而是、排比、成对引号、抽象大词、升华式结尾", () => {
    const r = copyCheck({
      directions: [{ name: "冰的低语", oneLine: "把密度讲成“重量相同，身体大小不同”" }],
      shots: [
        shot("冰为什么浮？"),
        shot("这不是魔法，而是氢键在起作用。"),
        shot("它在等，它在撑，它在变大。"),
        shot("这块冰，见证了分子的本质。"),
        shot("这就是自然最温柔的智慧。"),
      ],
    });
    const kinds = r.hits.map((h) => `${h.where}|${h.kind}`);
    expect(kinds).toContain("第 2 镜旁白|not-but");
    expect(kinds).toContain("第 3 镜旁白|parallel");
    expect(kinds).toContain("方向 1 简介|quotes");
    expect(kinds).toContain("方向 1 名字|big-word");
    expect(kinds).toContain("第 4 镜旁白|big-word");
    expect(kinds).toContain("第 5 镜旁白|uplift");
    expect(r.banned).toBe(r.hits.filter((h) => h.kind !== "no-hook" && h.kind !== "long").length);
  });

  it("说人话：句子太长的标出来；具体的数字算一下有几镜", () => {
    const r = copyCheck({ shots: [shot("冰为什么浮？"), shot("一块冰比同样大小的水轻了大约百分之九左右所以它就会浮上来。"), shot("冰比水轻 9%。")] });
    expect(r.hits.some((h) => h.kind === "long" && h.where === "第 2 镜旁白")).toBe(true);
    expect(r.numbers).toBe(2);
  });

  it("第四版的路子：省略号全片最多一次、问句收尾不超过一半、一句只说一件事、方向名短、说出概念名", () => {
    const r = copyCheck({
      concept: "幸存者偏差",
      directions: [{ name: "飞机装甲该补哪", oneLine: "先选飞机补哪里，再看成功故事少了谁。" }, { name: "成功故事背后那些没被看见的失败者们", oneLine: "看排行榜。" }],
      shots: [
        shot("飞机回来满身弹孔，装甲该补哪？"),
        shot("先问飞机有没有……"),
        shot("回来……没回来的不算？"),
        shot("他五点起床赚了钱，也有人同点起床收入没涨，还有人起得更早却赔了，你说怪不怪？"),
        shot("下次先问：照做却没成功的有多少。"),
      ],
    });
    const kinds = r.hits.map((h) => `${h.where}|${h.kind}`);
    expect(kinds).toContain("全片旁白|ellipsis"); // 两处省略号
    expect(kinds).toContain("全片旁白|questions"); // 5 镜里 3 镜问句收尾
    expect(kinds).toContain("第 4 镜旁白|crowded"); // 一句塞了三件事
    expect(kinds).toContain("方向 2 名字|long-name");
    expect(kinds).not.toContain("方向 1 名字|long-name");
    expect(r.named).toBe(false); // 整片没说出「幸存者偏差」
    expect(copyCheck({ concept: "幸存者偏差", shots: [shot("这叫幸存者偏差。"), shot("下次先问一句。")] }).named).toBe(true);
    expect(copyCheck({ shots: [shot("冰为什么浮？")] }).named).toBeUndefined(); // 没给概念名就不量
  });

  it("反转开头（硬规矩）：翻过来之前不许漏答案；先有一镜让观众当真才翻；课本句最多一镜", () => {
    const leak = copyCheck({ concept: "幸存者偏差", shots: [
      { narration: "弹孔多就该加固？你看到的都是返航飞机。", role: "钩子" },
      { narration: "二战时，研究人员分析过返航飞机的弹孔。", role: "铺垫" },
      { narration: "可没回来的飞机，根本不在这些记录里。", role: "反转" },
      { narration: "这叫幸存者偏差。", role: "落点" },
    ] });
    expect(leak.hits.filter((h) => h.kind === "spoiler").map((h) => `${h.where}|${h.text}`)).toEqual(["第 1 镜旁白|看到的都是"]);
    expect(leak.hits.map((h) => h.kind)).not.toContain("early-flip");
    const early = copyCheck({ shots: [{ narration: "飞机回来满身弹孔，该补哪？", role: "钩子" }, { narration: "可没回来的飞机呢？", role: "反转" }, { narration: "下次先问一句。" }] });
    expect(early.hits.map((h) => `${h.where}|${h.kind}`)).toContain("第 2 镜旁白|early-flip");
    const clean = copyCheck({ concept: "幸存者偏差", shots: [
      { narration: "飞机回来满身弹孔，装甲该补哪？", role: "钩子" },
      { narration: "哪里弹孔多就补哪里，看着挺合理。", role: "铺垫" },
      { narration: "可没回来的飞机，根本不在记录里。", role: "反转" },
    ] });
    expect(clean.hits.map((h) => h.kind)).not.toContain("spoiler");
    const book = copyCheck({ shots: [shot("邓巴数估计，稳定关系约一百五十。"), shot("它最初来自灵长类大脑的研究。"), shot("具体数字有争议，也因人而异。"), shot("下次先问一句。")] });
    expect(book.hits.filter((h) => h.kind === "textbook").map((h) => h.where)).toEqual(["第 3 镜旁白"]); // 第一镜课本句放过，第二镜起算
  });

  it("干净的文案没有命中；一行能写进考题表", () => {
    const r = copyCheck({
      directions: [{ name: "冰块和蜡块一起下水", oneLine: "同一个模子做的冰块和蜡块，放进各自的液体里，一个浮一个沉。" }],
      shots: [shot("冰为什么浮，蜡却沉？"), shot("先放蜡块，看它往哪走。"), shot("沉了。那冰呢？"), shot("冰比水轻 9%，所以浮。")],
    });
    expect(r.hits).toEqual([]);
    expect(copyLine(r)).toBe("开头是问句，3/3 镜留钩子，禁用写法 0 处");
  });
});
