import { describe, expect, it } from "vitest";
import { cjkCount } from "../scripts/cjk-scan.mjs";
import { counts, isUiFile, over, readBaseline, tightened } from "./ui-cjk.ts";

describe("界面代码不再写新的中文（docs/i18n.md）", () => {
  it("没有哪个文件比基线多（新文件基线 0；字放进 src/core/i18n/zh/）", () => {
    expect(over(readBaseline(), counts())).toEqual([]);
  });

  it("数字符串和 JSX 文字，不数注释", () => {
    expect(cjkCount('// 注释\nconst a = "中文"; const b = `模板${x}`; const c = <b>文字</b>;')).toBe(3);
    expect(cjkCount('const a = t("home.title");')).toBe(0);
  });

  it("只管界面代码", () => {
    expect(isUiFile("src/web/Home.tsx")).toBe(true);
    expect(isUiFile("src/workbenches/clips/web/steps/ImportStep.tsx")).toBe(true);
    expect(isUiFile("src/workbenches/clips/server.ts")).toBe(false);
    expect(isUiFile("src/web/ui/gallery/index.tsx")).toBe(false);
    expect(isUiFile("src/core/i18n/zh/home.ts")).toBe(false);
  });

  it("基线只降不升", () => {
    expect(tightened({ a: 3, b: 2 }, { a: 1, b: 5, c: 4 })).toEqual({ a: 1, b: 2 });
    expect(over({ a: 1 }, { a: 2, c: 1 })).toEqual(["a：2 处，基线 1", "c：1 处，基线 0"]);
  });
});
