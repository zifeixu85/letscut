import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CARDED, EXEMPT, GATED, SINKS } from "./arch-spend.ts";
import { routeGated, spendSinks, structuredWithoutUsage, usageSwallowed } from "./arch-rules.ts";

/**
 * 钱和 token（AGENTS.md / docs/workbenches.md「只能在窗口里确认的操作」「AI 消耗」）：
 * 扣费入口要么过窗口门禁，要么在写明原因的豁免清单里；记账不许吞错；每个结构化 AI 调用都带 usage。
 */

/** an entry naming a file in private/ (the pro workbenches) applies only where the checkout has private/ */
const here = (file: string): boolean => !file.startsWith("private/") || existsSync(join(import.meta.dirname, "..", "private"));

describe("记账", () => {
  it("recordUsage(…) 后面不接吞错的 .catch(() => {})：记账失败至少要打出来", () => {
    expect(usageSwallowed()).toEqual([]);
  });

  it("每个 runStructured( 调用都带 usage（没有项目可记的，在调用里或上一行写 `usage: none — 原因`）", () => {
    expect(structuredWithoutUsage()).toEqual([]);
  });
});

describe("花钱清单", () => {
  it("每个直接扣费的文件都登记在 tests/arch-spend.ts 的 SINKS 里", () => {
    const now = Object.keys(spendSinks()).sort();
    const listed = Object.keys(SINKS).filter(here).sort();
    expect(now.filter((f) => !listed.includes(f)), "新出现的扣费代码：在 SINKS 里写明它从哪个入口进来、入口怎么过门禁").toEqual([]);
    expect(listed.filter((f) => !now.includes(f)), "SINKS 里有已经不扣费的文件：删掉").toEqual([]);
  });

  it("扣费文件说的入口都在 GATED、CARDED 或 EXEMPT 里", () => {
    const entries = Object.values(SINKS).flatMap((s) => (s.role === "behind" ? s.entries : []));
    const known = new Set([...Object.keys(GATED), ...Object.keys(CARDED), ...Object.keys(EXEMPT)]);
    expect(entries.filter((e) => !known.has(e))).toEqual([]);
  });

  it("GATED 里的每个路由在处理函数里调了 windowOnly", () => {
    const bad = Object.entries(GATED).filter(([, file]) => here(file)).flatMap(([entry, file]) => {
      const [method, path] = entry.split(" ") as [string, string];
      const gated = routeGated(file, method.toLowerCase(), path);
      return gated === true ? [] : [`${entry}（${file}）：${gated === undefined ? "找不到这个路由" : "没有 windowOnly"}`];
    });
    expect(bad).toEqual([]);
  });

  it("CARDED 里的每个工具在处理函数里先过确认卡", () => {
    const bad = Object.entries(CARDED).flatMap(([entry, { file, gate }]) => {
      const code = readFileSync(join(import.meta.dirname, "..", file), "utf8");
      const at = code.indexOf(`name: "${entry.replace(/^tool /, "")}"`);
      const next = at < 0 ? -1 : code.indexOf("registerTool(", at);
      return at >= 0 && code.slice(at, next < 0 ? code.length : next).includes(gate) ? [] : [`${entry}（${file}）：${at < 0 ? "找不到这个工具" : `没有 ${gate}`}`];
    });
    expect(bad).toEqual([]);
  });

  it("豁免清单只许变短，每项都写了原因", () => {
    expect(Object.keys(EXEMPT).length).toBeLessThanOrEqual(1);
    for (const [k, v] of Object.entries(EXEMPT)) expect(v.why.length > 4 && v.until.length > 1, k).toBe(true);
  });
});
