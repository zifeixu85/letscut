import { describe, expect, it } from "vitest";
import { softOutline, aiPick, chipInk, fillInk, sharedPick, badControlHeight, badFontSize, badFontWeight, badRadius, colorLiterals, count, hidesFocus, lint, overBaseline, readBaseline, readRepo, splitSelectors, tightened } from "./css-lint.ts";

/**
 * 样式用 token（棘轮）：字号、圆角、颜色不写死；去掉 outline 要给看得见的焦点；@keyframes 名字全局唯一。
 * 开工时已有的违规按文件记在 tests/css-baseline.json，这里只拦「变多」。迁移后 `node tests/css-lint.ts --write` 调低。
 */
const TOKEN_RULES = ["font-size", "radius", "font-weight", "control-height", "soft-outline", "color", "outline-none", "keyframes-dup"] as const;

describe("样式用 token（棘轮）", () => {
  it("没有哪个文件比基线多", () => {
    const findings = lint(readRepo());
    expect(overBaseline(readBaseline(), count(findings), TOKEN_RULES, findings)).toEqual([]);
  });

  it("字号：px / rem 写死的拦住，token、em、百分比放过", () => {
    expect(badFontSize("font-size", "13px")).toBe(true);
    expect(badFontSize("font-size", "0.8rem")).toBe(true);
    expect(badFontSize("font", "600 12px/1.4 var(--font-ui)")).toBe(true);
    expect(badFontSize("font-size", "var(--fs-md)")).toBe(false);
    expect(badFontSize("font-size", "0.9em")).toBe(false);
    expect(badFontSize("font-size", "inherit")).toBe(false);
    expect(badFontSize("line-height", "18px")).toBe(false);
  });

  it("圆角：px 写死的拦住，0、胶囊、圆、token 放过", () => {
    expect(badRadius("border-radius", "6px")).toBe(true);
    expect(badRadius("border-top-left-radius", "4px")).toBe(true);
    expect(badRadius("border-radius", "var(--r-md)")).toBe(false);
    expect(badRadius("border-radius", "999px")).toBe(false);
    expect(badRadius("border-radius", "50%")).toBe(false);
    expect(badRadius("border-radius", "0")).toBe(false);
  });

  it("flags a numeric font weight that is not a --fw-* token", () => {
    expect(badFontWeight("font-weight", "650")).toBe(true);
    expect(badFontWeight("font", "600 var(--fs-xs) var(--font-mono)")).toBe(true);
    expect(badFontWeight("font-weight", "var(--fw-bold)")).toBe(false);
    expect(badFontWeight("font", "var(--fw-medium) var(--fs-xs) var(--font-mono)")).toBe(false);
    expect(badFontWeight("font", "inherit")).toBe(false);
    expect(badFontWeight("font-weight", "inherit")).toBe(false);
  });

  it("flags a px control height that is not a --h-* token", () => {
    expect(badControlHeight(".wb-x button", "height", "28px")).toBe(true);
    expect(badControlHeight(".wb-x-chip", "min-height", "24px")).toBe(true);
    expect(badControlHeight(".wb-x button", "height", "var(--h-sm)")).toBe(false);
    expect(badControlHeight(".wb-x-thumb", "height", "28px")).toBe(false);
    expect(badControlHeight(".wb-x button", "height", "120px")).toBe(false);
  });

  it("flags a focus ring in a see-through *-soft colour", () => {
    expect(softOutline("outline", "2px solid var(--ai-soft)")).toBe(true);
    expect(softOutline("outline-color", "var(--accent-soft)")).toBe(true);
    expect(softOutline("outline", "2px solid var(--accent)")).toBe(false);
    expect(softOutline("box-shadow", "0 0 0 3px var(--accent-soft)")).toBe(false);
  });

  it("颜色：认得出字面量，不把 token、类名、data URI 当颜色", () => {
    expect(colorLiterals("1px solid #fff")).toEqual(["#fff"]);
    expect(colorLiterals("oklch(70% 0.1 40 / 0.5)")).toHaveLength(1);
    expect(colorLiterals("0 0 0 1px white, 0 2px 4px rgb(0 0 0 / 0.3)")).toHaveLength(2);
    expect(colorLiterals("var(--accent)")).toEqual([]);
    expect(colorLiterals("color-mix(in oklch, var(--accent) 20%, transparent)")).toEqual([]);
    expect(colorLiterals("oklch(from var(--accent) l c h / 0.4)")).toEqual([]);
    expect(colorLiterals("var(--wb-red-soft)")).toEqual([]);
  });

  it("outline: none 同一条规则里要给替代的焦点样式", () => {
    expect(hidesFocus("outline: none")).toBe(true);
    expect(hidesFocus("outline: 0; color: red")).toBe(true);
    expect(hidesFocus("outline: none; box-shadow: 0 0 0 2px var(--accent)")).toBe(false);
    expect(hidesFocus("outline: 2px solid var(--accent)")).toBe(false);
  });

  it("插画文件和 token 文件不查颜色；data URI 里的颜色不算", () => {
    const files = new Map([
      ["src/web/scenes/scenes.css", ".sc-sky { background: #8cf; font-size: 14px }"],
      ["src/web/styles/tokens.css", ":root { --accent: oklch(60% 0.1 40) }"],
      ["src/web/canvas/canvas.css", ".cnv-x { background: url(\"data:image/svg+xml;utf8,<svg fill='white'/>\") }"],
    ]);
    expect(lint(files).filter((f) => f.rule === "color" || f.rule === "font-size")).toEqual([]);
  });

  it("@keyframes 重名两边都记一处", () => {
    const files = new Map([["src/web/canvas/canvas.css", "@keyframes pop { to { opacity: 1 } }"], ["src/web/skills/skills.css", "@keyframes pop { to { opacity: 0 } }"]]);
    expect(lint(files).filter((f) => f.rule === "keyframes-dup").map((f) => f.file)).toEqual(["src/web/canvas/canvas.css", "src/web/skills/skills.css"]);
  });

  it("选中用主色：选中的样子涂 AI 紫的拦住，紫色只标「AI 给的」放过", () => {
    expect(aiPick(".x-card.on", "border-color: var(--ai); background: var(--surface)")).toBe(true);
    expect(aiPick(".x-row.active .x-name", "color: var(--ai)")).toBe(true);
    expect(aiPick('.x-tab[aria-selected="true"]', "background: color-mix(in oklch, var(--ai) 12%, var(--surface))")).toBe(true);
    expect(aiPick(".x-chip:checked", "box-shadow: inset 0 0 0 1px var(--ai-soft)")).toBe(true);
    // chosen in the theme colour, violet that is not a chosen state, a class that only starts like a state
    expect(aiPick(".x-card.on", "border-color: var(--accent); background: var(--accent-soft)")).toBe(false);
    expect(aiPick(".x-card", "box-shadow: inset 3px 0 0 var(--ai)")).toBe(false);
    expect(aiPick(".x-card.online", "color: var(--ai)")).toBe(false);
    expect(aiPick(".x-card.on", "--ring: var(--ai)")).toBe(false);
  });

  it("各自的样式不改共享控件选中时的字色和底色", () => {
    const shared = new Set(["seg", "tabs", "chip", "on"]);
    const picked = new Set([".seg button.on", ".tabs button.on", ".chip.on"]);
    // 切片台盖掉了分段选中的白字（这条规则就是为它加的）
    expect(sharedPick(".wb-clips .seg button.on", "color: var(--text)", shared, picked)).toBe(true);
    expect(sharedPick(".wb-x-panel > .seg button.on", "background: var(--surface)", shared, picked)).toBe(true);
    expect(sharedPick(".wb-x .chip.on", "border-color: transparent", shared, picked)).toBe(true);
    // its own control, a shared control not chosen, chosen but only laid out
    expect(sharedPick(".wb-x-tabs button.on", "color: var(--text)", shared, picked)).toBe(false);
    expect(sharedPick(".wb-x .seg button", "color: var(--text-2)", shared, picked)).toBe(false);
    expect(sharedPick(".wb-x .seg button.on", "font-weight: 700; padding: 2px 8px", shared, picked)).toBe(false);
  });

  it("实心饱和底上的字：--*-fill 上用配对的 -ink 或白色；写字画线的颜色不当实心底", () => {
    expect(fillInk("background: var(--accent-fill); color: var(--accent-fill-ink)")).toBeNull();
    expect(fillInk("background: var(--ai-fill); color: white")).toBeNull();
    expect(fillInk("background: var(--accent-fill); color: var(--text)")).toContain("配对的 -ink");
    // 暗色下 --ai 太亮，白字只有 2.6:1（切片台「推荐」角标就是这样）
    expect(fillInk("background: var(--ai); color: white")).toContain("--*-fill");
    expect(fillInk("background: color-mix(in oklch, var(--danger) 80%, black); color: #fff")).toContain("--*-fill");
    // a fill with no text of its own, a light tint, text on an ordinary surface
    expect(fillInk("background: var(--accent)")).toBeNull();
    expect(fillInk("background: color-mix(in oklch, var(--ai) 12%, var(--surface)); color: var(--ai)")).toBeNull();
    expect(fillInk("background: var(--surface); color: var(--text)")).toBeNull();
  });

  it("白字只压 --*-fill：压别的颜色变量（亮的那种）拦住", () => {
    // 切片台「长切片」：白字压亮蓝 2.6:1
    expect(fillInk("background: var(--k-long); color: white")).toContain("白字只压");
    expect(fillInk("background: color-mix(in oklch, var(--k-theme) 80%, black); color: #fff")).toContain("白字只压");
    expect(fillInk("background: var(--info-fill); color: var(--info-fill-ink)")).toBeNull();
    expect(fillInk("background: oklch(0% 0 0 / 0.6); color: #fff")).toBeNull();
    expect(fillInk("background: var(--k-long); color: var(--text)")).toBeNull();
  });

  it("各自的样式不改共享小标签的字色", () => {
    expect(chipInk(".wb-x .chip", "color: var(--accent)")).toBe(true);
    expect(chipInk(".wb-x .chip.on:hover", "color: var(--text)")).toBe(true);
    expect(chipInk(".wb-x .chip", "margin-left: 4px")).toBe(false);
    expect(chipInk(".wb-x .meta span:not(.chip)", "color: var(--text-3)")).toBe(false);
    expect(chipInk(".wb-x .chips", "color: var(--text-3)")).toBe(false);
  });

  it("选择器按顶层逗号拆，括号里的逗号不拆", () => {
    expect(splitSelectors(".a, .b:not(.c, .d) .e")).toEqual([".a", ".b:not(.c, .d) .e"]);
  });

  it("调低基线：只降不升，归零的文件去掉", () => {
    expect(tightened({ color: { a: 5, b: 2 } }, { color: { a: 3, b: 0, c: 9 } })).toEqual({ color: { a: 3 } });
    expect(overBaseline({ color: { a: 3 } }, { color: { a: 4, c: 1 } }, ["color"]).map((s) => s.split(" ")[0])).toEqual(["a", "c"]);
  });
});
