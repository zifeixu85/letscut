/**
 * No new Chinese error sentences in the route layer (docs/requests/app-error.md): in every server file that answers
 * requests (it calls `c.json(`, `cx.json(`), `error: "中文…"` and `throw new …Error("中文…")` are counted per file and may only go
 * down. A route says what went wrong with `new AppError(key, params)`; the words live in src/core/i18n/zh/**.
 *
 * After moving a file over, lower its line: node tests/server-cjk.ts --write (never raises a number, never adds a file).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { codeFiles, REPO, source } from "./arch-lib.ts";

export const BASELINE_FILE = join(import.meta.dirname, "server-cjk-baseline.json");

/** server code (not the pages, not the shared tables) */
export const isServerFile = (rel: string): boolean =>
  !rel.startsWith("src/web/") && !/^(src|private)\/workbenches\/[^/]+\/web\//.test(rel) && !rel.startsWith("src/core/i18n/");

/** a file that answers requests: a Hono context's json(), whatever the context is called (c, cx, ctx) */
export const ROUTE = /\b(?:c|cx|ctx)\.json\(/;

const SENTENCE = /(?:\berror:\s*|\bthrow new \w*Error\(\s*)(["'`])(?:\\.|(?!\1)[^\\])*?[㐀-鿿]/g;

/** Chinese error sentences in one file's code (comments do not count) */
export const sentenceCount = (code: string): number => [...code.matchAll(SENTENCE)].length;

export function counts(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of codeFiles()) {
    if (!isServerFile(f)) continue;
    const { code } = source(f);
    if (!ROUTE.test(code)) continue;
    const n = sentenceCount(code);
    if (n) out[f] = n;
  }
  return out;
}

export const readBaseline = (): Record<string, number> => JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as Record<string, number>;

export const over = (base: Record<string, number>, now: Record<string, number>): string[] =>
  Object.entries(now).filter(([f, n]) => n > (base[f] ?? 0)).map(([f, n]) => `${f}：${n} 处，基线 ${base[f] ?? 0}`);

export const tightened = (base: Record<string, number>, now: Record<string, number>): Record<string, number> =>
  Object.fromEntries(Object.entries(base).map(([f, n]) => [f, Math.min(n, now[f] ?? 0)] as const).filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b)));

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const now = counts();
  if (process.argv.includes("--init")) writeFileSync(BASELINE_FILE, `${JSON.stringify(Object.fromEntries(Object.entries(now).sort(([a], [b]) => a.localeCompare(b))), null, 2)}\n`);
  else if (process.argv.includes("--write")) writeFileSync(BASELINE_FILE, `${JSON.stringify(tightened(readBaseline(), now), null, 2)}\n`);
  const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
  process.stdout.write(`路由层的中文报错 ${sum(now)} 处，${Object.keys(now).length} 个文件（${REPO}）\n`);
}
