import { describe, expect, it } from "vitest";
import { blankComments, codeFiles, source } from "./arch-lib.ts";

/**
 * 服务端、工作台、剪映代码起外部程序只走 src/server/process.ts（run / spawnTracked）：那里每个进程
 * 自成一组、记在表里，服务端停下时连同它们起的进程一起结束。直接从 node:child_process 拿 spawn / exec / execFile
 * （包括同步的）起的进程不在表里，服务端一停就成了孤儿。只记还没迁的。
 */

const STARTERS = /\b(spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\b/;

/** files that take a process-starting function from node:child_process (statically or with import()) */
export function directStarters(): string[] {
  const out: string[] = [];
  for (const f of codeFiles()) {
    if (!/^src\/(server|workbenches|jianying)\//.test(f) || f === "src/server/process.ts") continue;
    if (/\/web\//.test(f)) continue;
    const code = blankComments(source(f).code);
    const imports = [...code.matchAll(/import\s*(?:type\s+)?\{([^}]*)\}\s*from\s*["']node:child_process["']/g)].map((m) => m[1]!);
    const typeOnly = /import\s+type\s*\{[^}]*\}\s*from\s*["']node:child_process["']/.test(code) && imports.every((names) => !STARTERS.test(names.replace(/\btype\s+\w+/g, "")));
    const usesStarter = imports.some((names) => STARTERS.test(names.replace(/\btype\s+\w+/g, ""))) || /import\(\s*["']node:child_process["']\s*\)/.test(code);
    if (usesStarter && !typeOnly) out.push(f);
  }
  return out.sort();
}

/** 2026-11-13：一个开发时用的测速脚本（多语言台的两处 11-16 已改用 spawnTracked） */
const BASELINE = [
  "src/server/motion/bench.ts",
];

describe("起外部程序只走 process.ts", () => {
  it("没有新的直接从 node:child_process 起进程的文件（用 run 或 spawnTracked）", () => {
    const now = directStarters();
    expect(now.filter((f) => !BASELINE.includes(f)), "改用 src/server/process.ts 的 run 或 spawnTracked（工作台经模块接口拿）").toEqual([]);
    expect(BASELINE.filter((f) => !now.includes(f)), "已经迁好了：从这里的基线删掉").toEqual([]);
  });
});
