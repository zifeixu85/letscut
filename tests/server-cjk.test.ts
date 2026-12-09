import { describe, expect, it } from "vitest";
import { counts, isServerFile, over, readBaseline, ROUTE, sentenceCount, tightened } from "./server-cjk.ts";

describe("路由层不再写新的中文报错（docs/requests/app-error.md）", () => {
  it("没有哪个文件比基线多（新文件基线 0；用 new AppError(key, params)，字放进 src/core/i18n/zh/）", () => {
    expect(over(readBaseline(), counts())).toEqual([]);
  });

  it("数 error: 后面和 throw new …Error( 里的中文句子，不数别的中文", () => {
    expect(sentenceCount('return c.json({ error: "项目不在了" }, 404);')).toBe(1);
    expect(sentenceCount("throw new Error(`没找到 ${id}`);")).toBe(1);
    expect(sentenceCount('throw new OpError("片段不存在");')).toBe(1);
    expect(sentenceCount('throw new AppError("errors.badRequest");')).toBe(0);
    expect(sentenceCount('const name = "未命名项目"; c.json({ error: e.message });')).toBe(0);
  });

  it("回请求的文件：context 叫 c、cx、ctx 都算（生成路由叫 cx，以前漏数）", () => {
    expect(ROUTE.test("return c.json({ ok: true });")).toBe(true);
    expect(ROUTE.test("return cx.json(await view(c, plan));")).toBe(true);
    expect(ROUTE.test("const data = JSON.parse(text);")).toBe(false);
  });

  it("只管服务端代码", () => {
    expect(isServerFile("src/server/app.ts")).toBe(true);
    expect(isServerFile("private/workbenches/clips/server.ts")).toBe(true);
    expect(isServerFile("src/web/Home.tsx")).toBe(false);
    expect(isServerFile("private/workbenches/clips/web/ui.tsx")).toBe(false);
    expect(isServerFile("src/core/i18n/zh/errors.ts")).toBe(false);
  });

  it("基线只降不升", () => {
    expect(tightened({ a: 3, b: 2 }, { a: 1, b: 5, c: 4 })).toEqual({ a: 1, b: 2 });
  });
});
