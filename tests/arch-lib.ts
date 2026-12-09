/**
 * Shared helpers for the architecture tests (tests/arch-*.test.ts): list source files, blank out comments, find imports
 * and balanced call arguments. Plain text scanning, no compiler: TypeScript 7 has no JS API and we add no dependency.
 *
 * Ratchet (棘轮): every rule keeps today's violations in tests/arch-baseline.ts. A test fails only when something new
 * appears or a count goes up; when you fix one, lower the baseline in the same commit. `ARCH_REPORT=1 pnpm vitest run
 * tests/arch-` prints entries that are already fixed and can come out of the baseline.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { inject } from "vitest";
// @ts-expect-error plain ESM helper without types
import { WORKBENCH_ALIAS, workbenchFile } from "../scripts/edition-slots.mjs";

export const REPO = resolve(import.meta.dirname, "..");
export const SRC = join(REPO, "src");
/** the pro workbenches when this checkout has private/ (scripts/edition-slots.mjs): scanned like src/ */
const PRIVATE_MODULES = join(REPO, "private/workbenches");

const CODE_EXT = /\.(ts|tsx|mts|cts|mjs|cjs|js)$/;

/** repo-relative paths (always with `/`) of the code files under `dir` (default: src/ and private/workbenches/) */
export function codeFiles(dir?: string): string[] {
  // a module's own tests (private/workbenches/<id>/tests) are tests, not source: the rules here are about source
  if (dir === undefined) return [...codeFiles(SRC), ...(existsSync(PRIVATE_MODULES) ? codeFiles(PRIVATE_MODULES).filter((f) => !/^private\/workbenches\/[^/]+\/tests\//.test(f)) : [])].sort();
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      // build output (a vite build that landed inside src/) is not source
      if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
      const file = join(d, name);
      if (statSync(file).isDirectory()) walk(file);
      else if (CODE_EXT.test(name) && !name.endsWith(".d.ts")) out.push(rel(file));
    }
  };
  walk(dir);
  return out.sort();
}

export const rel = (abs: string): string => relative(REPO, abs).split("\\").join("/");

const cache = new Map<string, Source>();

export interface Source {
  file: string;
  /** the file as it is */
  text: string;
  /** same length and same line breaks, comments replaced by spaces (strings, templates and regexes kept) */
  code: string;
}

/**
 * The quick group's snapshot of src/ (tests/arch-snapshot.ts): read once per test file instead of 825 files, each with
 * its comments blanked again. Without it (a run that did not set it up) the files are read as before.
 */
let snapshot: boolean | undefined;
function loadSnapshot(): void {
  if (snapshot !== undefined) return;
  snapshot = false;
  let path: string | undefined;
  try { path = inject("archSnapshot"); } catch { /* not inside a vitest worker: read the files */ }
  if (!path) return;
  const rows = JSON.parse(readFileSync(path, "utf8")) as Array<[string, string, string]>;
  for (const [file, text, code] of rows) cache.set(file, { file, text, code });
  snapshot = true;
}

export function source(file: string): Source {
  loadSnapshot();
  let s = cache.get(file);
  if (!s) {
    const text = readFileSync(join(REPO, file), "utf8");
    s = { file, text, code: blankComments(text) };
    cache.set(file, s);
  }
  return s;
}

/** 1-based line of offset `at` */
export const lineAt = (text: string, at: number): number => text.slice(0, at).split("\n").length;

/** the full text of line `n` (1-based) */
export const lineText = (text: string, n: number): string => text.split("\n")[n - 1] ?? "";

/**
 * Replace every comment with spaces (keeping newlines), leave strings, templates and regex literals alone.
 * Regex literals are told from division by the previous significant character, which is right for code as we write it.
 */
export function blankComments(text: string): string {
  const out = text.split("");
  let i = 0;
  let prev = ""; // last significant (non-space, non-comment) character
  const blank = (from: number, to: number) => { for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " "; };
  const n = text.length;
  while (i < n) {
    const c = text[i]!;
    const d = text[i + 1];
    if (c === "/" && d === "/") {
      const end = text.indexOf("\n", i);
      const to = end < 0 ? n : end;
      blank(i, to);
      i = to;
      continue;
    }
    if (c === "/" && d === "*") {
      const end = text.indexOf("*/", i + 2);
      const to = end < 0 ? n : end + 2;
      blank(i, to);
      i = to;
      continue;
    }
    if (c === '"' || c === "'") {
      i = skipString(text, i, c);
      prev = c;
      continue;
    }
    if (c === "`") {
      i = skipTemplate(text, i);
      prev = "`";
      continue;
    }
    if (c === "/" && regexCanStart(prev, text, i)) {
      i = skipRegex(text, i);
      prev = "/";
      continue;
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return out.join("");
}

function skipString(text: string, i: number, q: string): number {
  let k = i + 1;
  while (k < text.length && text[k] !== q && text[k] !== "\n") k += text[k] === "\\" ? 2 : 1;
  return k + 1;
}

function skipTemplate(text: string, i: number): number {
  let k = i + 1;
  while (k < text.length && text[k] !== "`") {
    if (text[k] === "\\") { k += 2; continue; }
    if (text[k] === "$" && text[k + 1] === "{") {
      // skip a ${ … } expression, counting braces and skipping nested strings, templates and regexes
      let depth = 1;
      let prev = "{";
      k += 2;
      while (k < text.length && depth > 0) {
        const ch = text[k]!;
        if (ch === '"' || ch === "'") { k = skipString(text, k, ch); prev = ch; continue; }
        if (ch === "`") { k = skipTemplate(text, k); prev = ch; continue; }
        if (ch === "/" && regexCanStart(prev, text, k)) { k = skipRegex(text, k); prev = "/"; continue; }
        if (ch === "{") depth++;
        else if (ch === "}") depth--;
        if (!/\s/.test(ch)) prev = ch;
        k++;
      }
      continue;
    }
    k++;
  }
  return k + 1;
}

function regexCanStart(prev: string, text: string, i: number): boolean {
  if (prev === "" || "(,=:[!&|?{};+-*%<>~^".includes(prev)) return true;
  // after a keyword such as `return /x/`
  const before = text.slice(Math.max(0, i - 8), i);
  return /(?:^|[^\w$])(?:return|typeof|case|do|else|in|of|void|yield|await)\s*$/.test(before);
}

function skipRegex(text: string, i: number): number {
  let k = i + 1;
  let inClass = false;
  while (k < text.length && text[k] !== "\n") {
    const ch = text[k]!;
    if (ch === "\\") { k += 2; continue; }
    if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) break;
    k++;
  }
  k++;
  while (k < text.length && /[a-z]/i.test(text[k]!)) k++;
  return k;
}

/**
 * `code` from `open` (an opening bracket) to its matching close, inclusive. Strings and templates are skipped;
 * returns the end offset (exclusive) or -1.
 */
export function matchClose(code: string, open: number): number {
  const pairs: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  const stack: string[] = [];
  let k = open;
  while (k < code.length) {
    const ch = code[k]!;
    if (ch === '"' || ch === "'") { k = skipString(code, k, ch); continue; }
    if (ch === "`") { k = skipTemplate(code, k); continue; }
    if (pairs[ch]) stack.push(pairs[ch]!);
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (stack.pop() !== ch) return -1;
      if (stack.length === 0) return k + 1;
    }
    k++;
  }
  return -1;
}

/** each call `name(` in comment-free code: offset of the name, and its argument text (inside the parens) */
export function calls(code: string, name: RegExp): Array<{ at: number; args: string; end: number }> {
  const out: Array<{ at: number; args: string; end: number }> = [];
  const re = new RegExp(`(?<![\\w$.])(?:${name.source})\\s*(?:<[^()]*?>)?\\s*\\(`, "g");
  for (const m of code.matchAll(re)) {
    const open = m.index! + m[0].length - 1;
    const end = matchClose(code, open);
    if (end < 0) continue;
    out.push({ at: m.index!, args: code.slice(open + 1, end - 1), end });
  }
  return out;
}

export interface ImportEdge {
  from: string;
  /** resolved repo-relative path for relative specifiers, otherwise the bare specifier */
  to: string;
  typeOnly: boolean;
  line: number;
}

/** static imports, `export … from`, and `import("…")`, read from comment-free code */
export function importsOf(file: string): ImportEdge[] {
  const { code } = source(file);
  const out: ImportEdge[] = [];
  const add = (spec: string, typeOnly: boolean, at: number) => out.push({ from: file, to: resolveSpec(file, spec), typeOnly, line: lineAt(code, at) });
  for (const m of code.matchAll(/(?<![\w$.])import\s+(type\s+)?([\w$*{},\s]+?)\s+from\s*["']([^"']+)["']/g)) {
    add(m[3]!, Boolean(m[1]) || allTypeSpecifiers(m[2]!), m.index!);
  }
  for (const m of code.matchAll(/(?<![\w$.])import\s*["']([^"']+)["']/g)) add(m[1]!, false, m.index!);
  for (const m of code.matchAll(/(?<![\w$.])export\s+(type\s+)?(\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*["']([^"']+)["']/g)) {
    add(m[3]!, Boolean(m[1]) || allTypeSpecifiers(m[2]!), m.index!);
  }
  for (const m of code.matchAll(/(?<![\w$.])import\(\s*["']([^"']+)["']\s*\)/g)) add(m[1]!, false, m.index!);
  return out;
}

/** `{ type A, type B }` with no default import: erased at build time */
function allTypeSpecifiers(clause: string): boolean {
  const t = clause.trim();
  if (!t.startsWith("{")) return false;
  const names = t.slice(1, t.lastIndexOf("}")).split(",").map((s) => s.trim()).filter(Boolean);
  return names.length > 0 && names.every((s) => s.startsWith("type "));
}

function resolveSpec(file: string, spec: string): string {
  // a workbench module by its alias (the generated lists): the file it is in this checkout
  if (spec.startsWith(WORKBENCH_ALIAS)) return rel(workbenchFile(REPO, spec.slice(WORKBENCH_ALIAS.length)) as string);
  if (!spec.startsWith(".")) return spec;
  return rel(resolve(REPO, dirname(file), spec));
}

/** baseline entries that no longer occur, printed when ARCH_REPORT=1 so they can be taken out */
export function reportFixed(rule: string, fixed: string[]): void {
  if (fixed.length && process.env.ARCH_REPORT) process.stdout.write(`[arch] ${rule}: already fixed, lower the baseline:\n  ${fixed.join("\n  ")}\n`);
}

/** per-key counts: entries above the baseline (new keys count from 0), and keys now below it */
export function ratchet(now: Record<string, number>, base: Record<string, number>): { over: string[]; fixed: string[] } {
  const over = Object.entries(now).filter(([k, n]) => n > (base[k] ?? 0)).map(([k, n]) => `${k}: ${n}（基线 ${base[k] ?? 0}）`);
  const fixed = Object.entries(base).filter(([k, n]) => (now[k] ?? 0) < n).map(([k, n]) => `${k}: ${now[k] ?? 0}（基线 ${n}）`);
  return { over, fixed };
}

export function countBy<T>(items: T[], key: (t: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const it of items) out[key(it)] = (out[key(it)] ?? 0) + 1;
  return out;
}
