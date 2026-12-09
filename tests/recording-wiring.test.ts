import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "../src/server/config.ts";

/**
 * The recording base is wired into the app: the server registers its AI tools, the installed app can start its
 * offscreen recorder, the real-render test runs in the heavy group, and the in-app AI is told to use it instead of
 * screenshots or a browser of its own.
 */
const read = (f: string) => readFileSync(join(process.env.AICUT_WIRING_ROOT ?? REPO_ROOT, f), "utf8");

describe("录网页接进了应用", () => {
  it("服务启动时注册录网页的工具", () => {
    expect(read("src/server/index.ts")).toContain('import "./recording/tools.ts";');
  });
  it("安装版能起离屏录制器：入口认 --render-page，打包带上 render-page.cjs", () => {
    expect(read("src/desktop/main.cjs")).toContain('require("../server/recording/render-page.cjs")');
    expect(read("electron-builder.yml")).toContain("src/server/recording/render-page.cjs");
  });
  it("真实录制的测试在重型组里跑", () => {
    expect(read("vite.config.ts")).toContain('"recording-render"');
  });
  it("左侧 AI 知道用 record_page，不自己截图、不自己起浏览器", () => {
    const prompt = read("src/server/agent-prompt.ts");
    expect(prompt).toContain("record_page");
    expect(prompt).toContain("read_web_deck");
  });
});
