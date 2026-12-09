import { describe, expect, it } from "vitest";
import { z } from "zod";
import { registerTool, TOOLS } from "../src/server/tools.ts";
import { toolSites } from "./arch-rules.ts";

/** AI 工具层（src/server/tools.ts）：名字唯一；对外参数一律用秒，不出现微秒（`…Us`）。 */

describe("AI 工具", () => {
  const sites = toolSites();

  it("找得到全部工具（防止扫描失灵后测试空过）", () => {
    expect(sites.length).toBeGreaterThan(100);
  });

  it("名字唯一", () => {
    const seen = new Map<string, string>();
    const dup: string[] = [];
    for (const s of sites) {
      const prev = seen.get(s.name);
      if (prev) dup.push(`${s.name}：${prev} 和 ${s.at}`);
      else seen.set(s.name, s.at);
    }
    expect(dup).toEqual([]);
  });

  it("对外参数用秒：输入里没有 …Us 的字段", () => {
    expect(sites.filter((s) => s.inputKeysUs.length).map((s) => `${s.name}（${s.at}）：${s.inputKeysUs.join("、")}`)).toEqual([]);
  });

  it("重名在注册时就报错；同一个工具再注册一次只是替换", () => {
    const name = `arch_probe_${Date.now()}`;
    const base = { name, title: "探针", description: "只在测试里用", input: z.object({}), handler: async () => ({}) };
    registerTool(base);
    expect(() => registerTool({ ...base })).not.toThrow();
    expect(() => registerTool({ ...base, title: "另一个" })).toThrow(/重名/);
    TOOLS.splice(TOOLS.findIndex((t) => t.name === name), 1);
  });
});
