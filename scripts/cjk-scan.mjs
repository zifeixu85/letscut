// The scanner behind scripts/i18n-count.mjs and the ui-cjk ratchet (tests/ui-cjk.test.ts): Chinese in source strings and JSX text.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;

export function files(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (!/^(node_modules|gallery|__tests__)$/.test(name)) out.push(...files(p)); continue; }
    if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec|d)\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

/**
 * Strings, template literals and comments of a source file (regex literals skipped). Returns the literals and the
 * source with comments and literals blanked out: Chinese left in it is JSX text.
 */
export function scan(src) {
  const lits = [];
  const blank = src.split("");
  const wipe = (a, b) => { for (let k = a; k < b; k++) if (blank[k] !== "\n") blank[k] = " "; };
  let i = 0;
  const prevSig = (k) => { let j = k - 1; while (j >= 0 && /\s/.test(src[j])) j--; return j; };
  function str(q) { // at the opening quote
    const a = i; i++;
    while (i < src.length && src[i] !== q) { if (src[i] === "\\") i++; if (src[i] === "\n" && q !== "`") break; i++; }
    i++; return [a, i];
  }
  function tpl() { // at the backtick; ${ } may nest code with its own strings
    const a = i; i++;
    while (i < src.length && src[i] !== "`") {
      if (src[i] === "\\") { i += 2; continue; }
      if (src[i] === "$" && src[i + 1] === "{") { i += 2; let depth = 1; while (i < src.length && depth) { const c = src[i]; if (c === "{") depth++; else if (c === "}") depth--; else if (c === "'" || c === '"') { str(c); continue; } else if (c === "`") { tpl(); continue; } i++; } continue; }
      i++;
    }
    i++; return [a, i];
  }
  while (i < src.length) {
    const c = src[i], d = src[i + 1];
    if (c === "/" && d === "/") { const a = i; while (i < src.length && src[i] !== "\n") i++; wipe(a, i); continue; }
    if (c === "/" && d === "*") { const a = i; i = src.indexOf("*/", i + 2); i = i < 0 ? src.length : i + 2; wipe(a, i); continue; }
    if (c === "'" || c === '"') { const [a, b] = str(c); lits.push({ at: a, text: src.slice(a + 1, b - 1) }); wipe(a, b); continue; }
    if (c === "`") { const [a, b] = tpl(); lits.push({ at: a, text: src.slice(a + 1, b - 1) }); wipe(a, b); continue; }
    if (c === "/") {
      const j = prevSig(i); const before = src.slice(Math.max(0, j - 6), j + 1);
      if (j < 0 || /[(,=:[!&|?{};+\-*%<>~^]$/.test(before) || /(return|typeof|case|in|of)$/.test(before)) {
        const a = i; i++; let cls = false;
        while (i < src.length && src[i] !== "\n") { if (src[i] === "\\") { i += 2; continue; } if (src[i] === "[") cls = true; else if (src[i] === "]") cls = false; else if (src[i] === "/" && !cls) break; i++; }
        i++; while (/[a-z]/.test(src[i] ?? "")) i++; wipe(a, i); continue;
      }
    }
    i++;
  }
  return { lits, blank: blank.join("") };
}


/** how many strings and JSX text runs of a source file hold Chinese (comments do not count) */
export function cjkCount(src) {
  const { lits, blank } = scan(src);
  const jsx = blank.split("\n").reduce((n, line) => n + (line.match(/[\u3400-\u9fff\uf900-\ufaff][^<>{}]*/g)?.length ?? 0), 0);
  return lits.filter((l) => CJK.test(l.text)).length + jsx;
}
