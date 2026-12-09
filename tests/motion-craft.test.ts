import { describe, expect, it } from "vitest";
import { captionLayer } from "../src/core/motion/captions.ts";
import { idleSpans, inspectShot, type InspectFrame } from "../src/core/motion/inspect.ts";
import { contrast, darkenForWhite, StyleSpec, styleFromTheme, styleProblems } from "../src/core/motion/style.ts";
import { motionTheme } from "../src/core/motion/themes.ts";
import { alignNarration, captionLines, isVoiced, phraseTime, readSeconds } from "../src/core/motion/voice.ts";
import { actionable, problemKey, craftMarks, rendererTrouble, UNPAINTED_SAY, unpaintedProblems, withoutUnpainted, type Problem, type ProblemType } from "../src/server/motion/craft.ts";
import { toStyle } from "../src/server/motion/craft-ai.ts";
import { contentArea } from "../src/server/motion/film.ts";

describe("配音是时钟：旁白每个字的时间", () => {
  // 本机转写把「三十二」写成了「32」、漏了一个字，标点跟着前一个字
  const text = "一只猫从三十二楼掉下来，活下来。";
  const words = [
    { text: "一", start: 0, end: 0.1 }, { text: "只", start: 0.2, end: 0.3 }, { text: "猫", start: 0.4, end: 0.6 }, { text: "从", start: 0.8, end: 0.9 },
    { text: "32", start: 1.2, end: 1.5 }, { text: "楼", start: 1.6, end: 1.75 }, { text: "掉", start: 1.9, end: 2.0 }, { text: "来，", start: 2.3, end: 2.4 },
    { text: "活", start: 2.7, end: 2.8 }, { text: "下", start: 2.9, end: 3.0 }, { text: "来。", start: 3.1, end: 3.2 },
  ];
  const chars = alignNarration(text, words, 3.3);

  it("每个字都有时间，按顺序不倒退", () => {
    expect(chars).toHaveLength(Array.from(text).length);
    for (let i = 1; i < chars.length; i++) expect(chars[i]!.start).toBeGreaterThanOrEqual(chars[i - 1]!.start - 1e-9);
  });

  it("对得上的字用转写的时间；「三十二」认得出「32」；漏掉的字在前后之间均分", () => {
    expect(phraseTime(text, chars, "猫")).toEqual({ start: 0.4, end: 0.6 });
    const n = phraseTime(text, chars, "三十二楼")!;
    expect(n.start).toBeGreaterThanOrEqual(0.9);
    expect(n.end).toBeCloseTo(1.75);
    const missing = phraseTime(text, chars, "下来")!; // 第一个「下」转写里没有
    expect(missing.start).toBeGreaterThanOrEqual(2.0);
    expect(missing.end).toBeLessThanOrEqual(2.4);
    expect(phraseTime(text, chars, "下来", 2.5)!.start).toBeCloseTo(2.9);
    expect(phraseTime(text, chars, "没有的词")).toBeNull();
  });

  it("字幕按标点和长度分行，每行一直显示到下一行开始", () => {
    const lines = captionLines(text, chars, 14);
    expect(lines.map((l) => l.text)).toEqual(["一只猫从三十二楼掉下来", "活下来"]);
    expect(lines[0]!.end).toBe(lines[1]!.start);
  });

  it("字幕只在词和词之间断，不留一两个字的孤行（样片里「告别仪式」曾被断成「告别仪 / 式」）", () => {
    const t = "假设这艘船边修边航行，每换下一块旧板，我们就给它办一场小小的告别仪式。";
    const cs = Array.from(t).map((_, i) => ({ start: i * 0.2, end: i * 0.2 + 0.18 }));
    const lines = captionLines(t, cs, 14).map((l) => l.text);
    expect(lines.join("")).toBe(t.replace(/[，。]/g, ""));
    expect(lines.some((l) => l.endsWith("告别仪"))).toBe(false);
    expect(lines.every((l) => l.length >= 3)).toBe(true);
    expect(lines.every((l) => l.length <= 18)).toBe(true);
  });

  it("读完要多久：和整片体检同一把尺子（念出来的每秒 9 字，没人念的每秒 4.5 字，不到 4 个字给 0.4 秒）", () => {
    expect(readSeconds("好")).toBe(0.4);
    expect(readSeconds("个别人快慢整队差不")).toBeCloseTo(2);
    expect(readSeconds("个别人快慢整队差不", true)).toBeCloseTo(1);
    expect(isVoiced("相互抵消", "左右会相互抵消")).toBe(true);
    expect(isVoiced("钟形曲线", "左右会相互抵消")).toBe(false);
  });

  it("字幕层的样式在 <style> 里（字体名的引号不会截断属性），标了 data-motion-caption", () => {
    const html = captionLayer(text, chars, styleFromTheme(motionTheme("paper")), { width: 1080, height: 1920 });
    expect(html).toContain("<style>");
    expect(html).toMatch(/#motion-caption\{font-family:"Songti SC|#motion-caption\{font-family:"PingFang SC/);
    expect(html).toContain("data-motion-caption");
    expect(html).not.toMatch(/style="[^"]*"PingFang/);
  });
});

const frame = (t: number, texts: Array<Partial<InspectFrame["texts"][number]> & { text: string }>, change = 0.05): InspectFrame => ({
  t, change, moved: change, texts: texts.map((x) => ({ rect: [100, 300, 500, 360], size: 56, cut: false, caption: false, ...x })),
});

describe("用量出来的数据检查一镜", () => {
  const size = { width: 1080, height: 1920 };

  it("必须读懂的字：没出现、出现太晚、停得不够都报出来", () => {
    const frames = Array.from({ length: 21 }, (_, k) => frame(k * 0.25, k >= 12 && k <= 13 ? [{ text: "左右各一半" }] : []));
    const f = inspectShot(frames, { size, seconds: 5, mustRead: [{ text: "左右各一半", from: 1, to: 5 }, { text: "钟形", from: 0, to: 5 }] });
    const types = f.map((x) => x.type);
    expect(types).toContain("missing"); // 钟形
    expect(types).toContain("late"); // 1 秒说到，3 秒才出现
    expect(types).toContain("dwell"); // 只停了 0.5 秒
    expect(inspectShot(frames, { size, seconds: 5, mustRead: [{ text: "钟形", from: 0, to: 5, visual: true }] }).filter((x) => x.type === "missing")).toEqual([]);
  });

  it("画面停住超过 3 秒算空转；字幕在变不算画面在动", () => {
    const frames = Array.from({ length: 25 }, (_, k) => frame(k * 0.25, [], k > 4 && k < 22 ? 0 : 0.05));
    expect(idleSpans(frames)).toEqual([{ from: 1, to: 5.25 }]);
    expect(inspectShot(frames, { size, seconds: 6 }).filter((x) => x.type === "idle")).toHaveLength(1);
  });

  it("版面：被切掉、出画、太小、压在平台按钮或字幕带上、互相叠住", () => {
    const frames = [frame(0, [
      { text: "被切掉", cut: true },
      { text: "出了画面", rect: [1000, 100, 1200, 160] },
      { text: "太小的字", size: 20, rect: [100, 500, 300, 520] },
      { text: "压着按钮", rect: [960, 1000, 1070, 1060] },
      { text: "压着字幕", rect: [100, 1300, 600, 1380] },
      { text: "甲", rect: [100, 700, 300, 760] }, { text: "乙", rect: [120, 710, 320, 770] },
    ])];
    const types = new Set(inspectShot(frames, { size, seconds: 1, captionBand: { top: 1267, bottom: 1459 } }).map((x) => x.type));
    for (const t of ["cut", "offscreen", "small", "unsafe", "overlap"]) expect(types.has(t as never), t).toBe(true);
  });

  it("小样的时刻：第一帧、关键词站稳后、必须读懂的字出现后、最后一帧，最多 8 个", () => {
    const marks = craftMarks({ topic: "", style: styleFromTheme(motionTheme()), index: 1, total: 1, size, seconds: 8, narration: "", picture: "", cues: Array.from({ length: 9 }, (_, k) => ({ phrase: `词${k}`, at: k * 0.8, action: "" })), mustRead: [], safe: contentArea(size), caption: { top: 0, bottom: 0 }, opening: true }, 30);
    expect(marks[0]).toMatchObject({ index: 0 });
    expect(marks.at(-1)!.index).toBe(239);
    expect(marks.length).toBeLessThanOrEqual(8);
  });

  it("同一类问题最多修 5 次，修满了的那一类不再交回去", () => {
    const tries = new Map<ProblemType, number>([["dwell", 5], ["layout", 2]]);
    const ps: Problem[] = [{ type: "dwell", what: "a", by: "measure" }, { type: "layout", what: "b", by: "review" }];
    expect(actionable(ps, tries, 5).map((p) => p.what)).toEqual(["b"]);
  });

  it("机器忙时渲染器截不到这一帧、打开页面超时：算渲染器出事（同一版再试），不当成页面写错交回去改", () => {
    expect(rendererTrouble("代码动画渲染失败：第 12 帧一直没有画出来")).toBe(true);
    expect(rendererTrouble("代码动画渲染失败：打开页面：60 秒没有完成")).toBe(true);
    expect(rendererTrouble("代码动画渲染失败：Electron 退出码 139")).toBe(true);
    expect(rendererTrouble("AI 写的页面里没有 window.render")).toBe(false);
    expect(rendererTrouble("代码动画渲染失败：（页面报错：Uncaught Error: 第一版写错了）")).toBe(false);
  });

  it("成片里确认后还像没画好的帧（重渲一次也没好）：每帧一句给用户看，说哪一秒、不是内容的问题、怎么重做；不交给 AI 改，这几帧的「不可复现」也不算", () => {
    const ps = unpaintedProblems([0, 43], 30, 2);
    expect(ps.map((p) => p.at)).toEqual([0, 1.4]);
    expect(ps.every((p) => p.type === "unpainted" && p.fixable === false)).toBe(true);
    expect(ps[0]!.what).toBe(UNPAINTED_SAY(2));
    expect(UNPAINTED_SAY(2)).toMatch(/可能没画好.*电脑太忙.*不是内容的问题.*第 2 镜/);
    expect(actionable(ps, new Map(), 5)).toEqual([]);
    // 这两帧和小样对不上（「不可复现」）是没画好造成的，不交给 AI 改；别处的照旧
    const repro = [{ at: 0, what: "按顺序渲到这一帧和直接跳到这一帧不一样" }, { at: 1.433, what: "不一样" }, { at: 2, what: "别处不一样" }];
    expect(withoutUnpainted(repro, [0, 43], 30).map((f) => f.at)).toEqual([2]);
    expect(withoutUnpainted(repro, [], 30)).toEqual(repro);
  });

  it("页面改不了的（字幕跟着配音走）不交回去；同一个问题改过一次还在，不再交回去", () => {
    const tries = new Map<ProblemType, number>();
    const sent = new Set<string>();
    const r0: Problem[] = [{ type: "rushed", at: 0.25, what: "字幕读不完", by: "measure", fixable: false }, { type: "stale", at: 1, what: "1.0–2.8 秒没有新东西", by: "measure" }, { type: "unclear", at: 2.1, what: "看不懂", by: "review" }];
    const fix0 = actionable(r0, tries, 5, sent);
    expect(fix0.map((p) => p.type)).toEqual(["stale", "unclear"]);
    for (const p of fix0) sent.add(problemKey(p));
    // 下一轮：同一处没有新东西还在（说法变了），看不懂好了，多了一个出画
    const r1: Problem[] = [{ type: "stale", at: 1.1, what: "1.0–2.5 秒没有新东西", by: "measure" }, { type: "offscreen", at: 3, what: "出画", by: "measure" }];
    expect(actionable(r1, tries, 5, sent).map((p) => p.type)).toEqual(["offscreen"]);
  });
});

describe("风格写成数字", () => {
  it("AI 给的风格校正成合格的数字；不合法的颜色和缓动换成兜底", () => {
    const s = toStyle({
      name: "示波器", world: "1970 年代实验室的示波器屏幕",
      colors: { bg: "#0A0F0A", surface: "#121A12", ink: "#E8F5E8", ink2: "#9DB89D", main: "#3DDC84", accent: "red" },
      fonts: { display: '"Lantinghei SC"', body: "PingFang SC", mono: "" },
      sizes: { hero: 400, title: 84, body: 20, label: 44, caption: 52 },
      easing: { enter: "cubic-bezier(0.16, 1, 0.3, 1)", move: "ease-in-out", exit: "cubic-bezier(0.7, 0, 0.84, 0)" },
      durations: { enter: 0.5, move: 9, exit: 0.3 },
      motifs: ["扫描线", "刻度格"], banned: ["霓虹发光"], texture: "",
    });
    expect(StyleSpec.safeParse(s).success).toBe(true);
    expect(s.colors.accent).toBeUndefined();
    expect(s.sizes.hero).toBe(160);
    expect(s.sizes.body).toBe(40);
    expect(s.durations.move).toBe(4);
    expect(s.easing.move).toMatch(/^cubic-bezier/);
    expect(s.fonts.display).toContain("PingFang SC");
  });

  it("查出读不清的配色；三套兜底风格本身都合格", () => {
    for (const t of ["night", "paper", "signal"]) expect(styleProblems(styleFromTheme(motionTheme(t))), t).toEqual([]);
    const ok = styleFromTheme(motionTheme("night"));
    const bad = { ...ok, colors: { ...ok.colors, ink: "#333840", main: "#F5F5F5" } };
    expect(styleProblems(bad).length).toBeGreaterThanOrEqual(1);
    expect(contrast("#FFFFFF", "#000000")).toBeCloseTo(21);
    expect(contrast("#FFFFFF", darkenForWhite("#7FD3FF"))).toBeGreaterThanOrEqual(3);
  });
});
