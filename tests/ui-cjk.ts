/**
 * No new Chinese in interface code (docs/i18n.md): Chinese strings and JSX text in src/web/** and
 * src/workbenches/<id>/web/** are counted per file and may only go down. The words live in src/core/i18n/zh/**.
 *
 * After migrating a file, lower its line: node tests/ui-cjk.ts --write (never raises a number, never adds a file).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { cjkCount, files } from "../scripts/cjk-scan.mjs";

export const ROOT = join(import.meta.dirname, "..");
export const BASELINE_FILE = join(import.meta.dirname, "ui-cjk-baseline.json");

/** interface code: the editor's pages and each workbench's web folder (the dev-only control gallery does not count) */
export const isUiFile = (rel: string): boolean =>
  (rel.startsWith("src/web/") || /^(src|private)\/workbenches\/[^/]+\/web\//.test(rel)) && !rel.startsWith("src/web/ui/gallery/");

export function counts(): Record<string, number> {
  const out: Record<string, number> = {};
  // the pro workbenches are in private/workbenches when the checkout has them (scripts/edition-slots.mjs)
  for (const f of [...files(join(ROOT, "src/web")), ...files(join(ROOT, "src/workbenches")), ...(existsSync(join(ROOT, "private/workbenches")) ? files(join(ROOT, "private/workbenches")) : [])]) {
    const rel = relative(ROOT, f);
    if (!isUiFile(rel)) continue;
    const n = cjkCount(readFileSync(f, "utf8"));
    if (n) out[rel] = n;
  }
  return out;
}

export const readBaseline = (): Record<string, number> => JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as Record<string, number>;

/** files with more Chinese than their line allows (a new file's line is 0) */
export const over = (base: Record<string, number>, now: Record<string, number>): string[] =>
  Object.entries(now).filter(([f, n]) => n > (base[f] ?? 0)).map(([f, n]) => `${f}：${n} 处，基线 ${base[f] ?? 0}`);

/** every line down to today's count; nothing goes up, no file is added */
export const tightened = (base: Record<string, number>, now: Record<string, number>): Record<string, number> =>
  Object.fromEntries(Object.entries(base).map(([f, n]) => [f, Math.min(n, now[f] ?? 0)] as const).filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b)));

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const now = counts();
  if (process.argv.includes("--init")) writeFileSync(BASELINE_FILE, `${JSON.stringify(Object.fromEntries(Object.entries(now).sort(([a], [b]) => a.localeCompare(b))), null, 2)}\n`);
  else if (process.argv.includes("--write")) writeFileSync(BASELINE_FILE, `${JSON.stringify(tightened(readBaseline(), now), null, 2)}\n`);
  const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
  console.log(`界面代码里的中文 ${sum(now)} 处，${Object.keys(now).length} 个文件`);
}
