import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { blankComments } from "./arch-lib.ts";

/**
 * 浏览器测试打开的是构建好的网页（tests/e2e-web.ts），不起 Vite 开发服务器：开发服务器的热更新连接一断就整页刷新，
 * 别的会话改 src/web 或 vite.config.ts 也会让它重启（2026-11-13，分镜测试 20 次里被刷新 3 次）。
 */

const TESTS = join(import.meta.dirname);
const files = readdirSync(TESTS).filter((f) => /\.tsx?$/.test(f) && f !== "e2e-web.ts");

/** the code imports vite (statically or with import()) and calls its createServer */
const startsViteDevServer = (code: string): boolean =>
  /(from\s+["']vite["']|import\(\s*["']vite["']\s*\))/.test(code) && /\bcreateServer\b/.test(code) && !/createServer[^;\n]*from\s+["']node:(http|https|net)["']/.test(code);

describe("浏览器测试不起 Vite 开发服务器", () => {
  it("测试文件里没有 vite 的 createServer：浏览器测试用 tests/e2e-web.ts 的 startE2eApp", () => {
    const hits = files.filter((f) => startsViteDevServer(blankComments(readFileSync(join(TESTS, f), "utf8"))));
    expect(hits, "改用 tests/e2e-web.ts：构建好的网页由测试自己的 API 服务提供").toEqual([]);
  });

  it("认得出两种写法，不把 node:http 的 createServer 算进去", () => {
    expect(startsViteDevServer('const { createServer } = await import("vite");')).toBe(true);
    expect(startsViteDevServer('import { createServer } from "vite";')).toBe(true);
    expect(startsViteDevServer('import { createServer } from "node:http";\nimport { build } from "vite";')).toBe(false);
    expect(startsViteDevServer('import { createServer } from "node:http";')).toBe(false);
  });
});
