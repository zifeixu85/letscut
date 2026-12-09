/**
 * 共享层检查（前端规范，docs/design-system.md「棘轮」一节）：
 * - 不用浏览器原生的 confirm() / alert()（桌面窗口里样子不对、Esc 行为不一，统一用共享的确认框）；
 * - 共享控件只有一份：工作台和各功能目录里不再导出 Modal、Spinner、Empty、TipLayer 这类名字，
 *   用 src/web/components/** 或 src/web/ui/** 里的。
 *
 * 和样式检查一样按「文件 → 处数」记基线（tests/ui-baseline.json），数变多时测试失败。迁移后调低：
 *
 *   node tests/ui-lint.ts --write
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const SCAN = ["src/web", "src/workbenches", "private/workbenches"];
const BASELINE_FILE = join(import.meta.dirname, "ui-baseline.json");
/** the one home of shared controls */
export const SHARED_DIRS = ["src/web/components/", "src/web/ui/"];

/** names a second copy of a shared control would go by */
export const SHARED_NAMES = [
  "Modal", "Dialog", "ConfirmDialog", "Drawer",
  "Spinner", "Spin", "Skeleton",
  "Empty", "EmptyState", "State", "States",
  "TipLayer", "Tooltip", "TooltipLayer",
  "Toast", "Toasts",
  "Popover", "Menu", "ContextMenu",
  "StepBar", "Steps", "Stepper",
  "Seg", "Segmented", "Tabs", "Chip", "Switch",
];

export const UI_RULES = ["native-dialog", "shared-copy"] as const;
export type UiRule = (typeof UI_RULES)[number];
export interface UiFinding { file: string; rule: UiRule; detail: string }
export type UiCounts = Partial<Record<UiRule, Record<string, number>>>;

export function sourceFiles(): string[] {
  const walk = (d: string): string[] => readdirSync(d).flatMap((name) => {
    const f = join(d, name);
    return statSync(f).isDirectory() ? walk(f) : /\.tsx?$/.test(f) && !f.endsWith(".d.ts") ? [f] : [];
  });
  // private/workbenches is not in the public tree
  return SCAN.filter((r) => existsSync(join(ROOT, r))).flatMap((r) => walk(join(ROOT, r))).map((f) => relative(ROOT, f)).sort();
}

/** line and block comments out (strings stay: a confirm( inside a string is rare enough) */
export function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

export function nativeDialogs(src: string): string[] {
  return [...stripComments(src).matchAll(/(?<![\w.$])(?:window\.)?(confirm|alert)\s*\(/g)]
    .filter((m) => !/function\s+$/.test(stripComments(src).slice(Math.max(0, m.index! - 12), m.index)))
    .map((m) => `${m[1]}()`);
}

const NAMES = SHARED_NAMES.join("|");
const EXPORT_DECL = new RegExp(String.raw`export\s+(?:default\s+)?(?:function|const|let|class)\s+(${NAMES})\b`, "g");
const EXPORT_LIST = /export\s*\{([^}]*)\}/g;

export function sharedCopies(src: string): string[] {
  const code = stripComments(src);
  const out = [...code.matchAll(EXPORT_DECL)].map((m) => m[1]!);
  for (const m of code.matchAll(EXPORT_LIST)) {
    for (const part of m[1]!.split(",")) {
      const name = part.trim().split(/\s+as\s+/).pop()!.trim();
      if (SHARED_NAMES.includes(name)) out.push(name);
    }
  }
  return out;
}

export function lintUi(files: Map<string, string>): UiFinding[] {
  const out: UiFinding[] = [];
  for (const [file, src] of files) {
    for (const d of nativeDialogs(src)) out.push({ file, rule: "native-dialog", detail: d });
    if (SHARED_DIRS.some((d) => file.startsWith(d))) continue;
    for (const name of sharedCopies(src)) out.push({ file, rule: "shared-copy", detail: `export ${name}` });
  }
  return out;
}

export function countUi(findings: UiFinding[]): UiCounts {
  const out: UiCounts = {};
  for (const f of findings) {
    const byFile = (out[f.rule] ??= {});
    byFile[f.file] = (byFile[f.file] ?? 0) + 1;
  }
  return out;
}

export const readUiRepo = (): Map<string, string> => new Map(sourceFiles().map((f) => [f, readFileSync(join(ROOT, f), "utf8")]));
export const readUiBaseline = (): UiCounts => JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as UiCounts;

export function tightenedUi(base: UiCounts, now: UiCounts): UiCounts {
  const out: UiCounts = {};
  for (const rule of UI_RULES) {
    const entries = Object.entries(base[rule] ?? {}).map(([f, n]) => [f, Math.min(n, now[rule]?.[f] ?? 0)] as const).filter(([, n]) => n > 0);
    if (entries.length) out[rule] = Object.fromEntries(entries.sort(([a], [b]) => a.localeCompare(b)));
  }
  return out;
}

export function overUiBaseline(base: UiCounts, now: UiCounts, findings: UiFinding[]): string[] {
  const out: string[] = [];
  for (const rule of UI_RULES) {
    for (const [file, n] of Object.entries(now[rule] ?? {})) {
      const allowed = base[rule]?.[file] ?? 0;
      if (n > allowed) out.push(`${file} · ${rule}：${n} 处，基线 ${allowed}（${findings.filter((f) => f.file === file && f.rule === rule).map((f) => f.detail).join("、")}）`);
    }
  }
  return out;
}

export const sumUi = (c: UiCounts): Record<string, number> => Object.fromEntries(UI_RULES.map((r) => [r, Object.values(c[r] ?? {}).reduce((a, b) => a + b, 0)]));

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const findings = lintUi(readUiRepo());
  const now = countUi(findings);
  if (process.argv.includes("--init")) writeFileSync(BASELINE_FILE, `${JSON.stringify(tightenedUi(now, now), null, 2)}\n`);
  else if (process.argv.includes("--write")) {
    const base = readUiBaseline();
    writeFileSync(BASELINE_FILE, `${JSON.stringify(tightenedUi(base, now), null, 2)}\n`);
    console.log("基线（前 → 后）", JSON.stringify(sumUi(base)), "→", JSON.stringify(sumUi(tightenedUi(base, now))));
  } else {
    console.log(JSON.stringify(sumUi(now)));
    for (const f of findings) console.log(`${f.file}  ${f.rule}  ${f.detail}`);
  }
}
