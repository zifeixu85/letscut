import { describe, expect, it } from "vitest";
import { importsOf, reportFixed } from "./arch-lib.ts";
import { OVERSIZED, PROJECT_JSON_WRITES, SERVER_TO_WORKBENCH, WEB_TO_WORKBENCH, WEB_VALUE_SERVER } from "./arch-baseline.ts";
import { coreOutward, MAX_LINES, oversized, projectJsonWrites, serverToWorkbench, webToWorkbench, webValueServer, workbenchCross } from "./arch-rules.ts";

/**
 * 依赖方向、唯一写入口、文件体量。
 * 现有的违规在 tests/arch-baseline.ts；新的违规让测试失败。
 */

const fresh = (now: string[], base: Record<string, string> | string[]): string[] => {
  const known = new Set(Array.isArray(base) ? base : Object.keys(base));
  return now.filter((k) => !known.has(k));
};
const gone = (now: string[], base: Record<string, string> | string[]): string[] => {
  const here = new Set(now);
  return (Array.isArray(base) ? base : Object.keys(base)).filter((k) => !here.has(k));
};

describe("依赖方向", () => {
  it("src/core 不引 node: 内置模块，也不引其他层", () => {
    expect(coreOutward()).toEqual([]);
  });

  it("界面代码对服务端只用 import type", () => {
    const now = webValueServer();
    reportFixed("web → server 按值引用", gone(now, WEB_VALUE_SERVER));
    expect(fresh(now, WEB_VALUE_SERVER), "要用服务端的常量或函数：先挪进 src/core，界面和服务端都从 core 引").toEqual([]);
  });

  it("服务端不引工作台（注册表 src/server/workbenches.ts 除外）", () => {
    const now = serverToWorkbench();
    reportFixed("server → workbench", gone(now, SERVER_TO_WORKBENCH));
    expect(fresh(now, SERVER_TO_WORKBENCH), "服务端要用工作台的能力：让工作台在 register 里注册进来，或把通用部分挪进 server / core").toEqual([]);
  });

  it("剪辑台的界面不引工作台（App.tsx 挂页面除外）：没有某个工作台时剪辑台照样能编译", () => {
    const now = webToWorkbench();
    reportFixed("web → workbench", gone(now, WEB_TO_WORKBENCH));
    expect(fresh(now, WEB_TO_WORKBENCH)).toEqual([]);
  });

  it("工作台之间不互相引用", () => {
    expect(workbenchCross()).toEqual([]);
  });

  it("认得出各种写法", () => {
    // importsOf reads real files; a quick check that type-only forms are told apart
    const edges = importsOf("src/web/voices/clone-vendors.ts");
    expect(edges.some((e) => e.to === "src/server/voices/types.ts" && !e.typeOnly)).toBe(true);
    const api = importsOf("src/web/voices/api.ts");
    expect(api.find((e) => e.to === "src/server/voice.ts")?.typeOnly).toBe(true);
  });
});

describe("项目的唯一写入口是 ProjectStore", () => {
  it("除 src/server/store.ts 外没有新的写 project.json 的代码", () => {
    const now = projectJsonWrites();
    reportFixed("写 project.json", gone(now, PROJECT_JSON_WRITES));
    expect(fresh(now, PROJECT_JSON_WRITES), "改项目走 store.edit(ops)；要新建项目走 store 的入口").toEqual([]);
  });
});

describe("文件体量", () => {
  it(`单个代码文件不超过 ${MAX_LINES} 行（已超的几个在基线里，拆小后删掉）`, () => {
    const now = Object.keys(oversized());
    reportFixed("超长文件", gone(now, OVERSIZED));
    expect(fresh(now, OVERSIZED)).toEqual([]);
  });
});
