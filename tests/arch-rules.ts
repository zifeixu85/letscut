/**
 * What each architecture rule finds today. The tests (tests/arch-*.test.ts) compare these against tests/arch-baseline.ts.
 * Keep the finders plain and stable: the baseline is only meaningful while the counting stays the same.
 */
import { PRODUCT } from "../src/core/product.ts";
import { calls, codeFiles, importsOf, lineAt, lineText, matchClose, source, type ImportEdge } from "./arch-lib.ts";

const files = (): string[] => codeFiles();

// ---------------- 依赖方向 ----------------

const isUnder = (path: string, dir: string): boolean => path === dir || path.startsWith(`${dir}/`);
const edgeKey = (e: ImportEdge): string => `${e.from} -> ${e.to}`;

/** src/core imports node built-ins or another layer */
export function coreOutward(): string[] {
  return files().filter((f) => isUnder(f, "src/core")).flatMap((f) => importsOf(f))
    .filter((e) => e.to.startsWith("node:") || (e.to.startsWith("src/") && !isUnder(e.to, "src/core")))
    .map(edgeKey);
}

/** the two homes of workbench modules: src/workbenches, and private/workbenches for the pro ones (scripts/edition-slots.mjs) */
const inModules = (p: string): boolean => isUnder(p, "src/workbenches") || isUnder(p, "private/workbenches");
const isWebFile = (f: string): boolean => isUnder(f, "src/web") || /^(src|private)\/workbenches\/[^/]+\/web\//.test(f);

/** web code that imports server code by value (only `import type` is allowed) */
export function webValueServer(): string[] {
  return files().filter(isWebFile).flatMap((f) => importsOf(f))
    .filter((e) => !e.typeOnly && isUnder(e.to, "src/server"))
    .map(edgeKey);
}

/** the files under src/workbenches/ that are not a workbench: the list of them and the manifest type */
const WORKBENCH_LISTS = new Set(["src/workbenches/registry.ts", "src/workbenches/installed.ts", "src/workbenches/define.ts"]);

/**
 * server code that imports a workbench. Allowed: the generated list of module servers (src/server/workbench-modules.ts)
 * and src/server/workbenches.ts (多语言台 until it has a manifest, and 分镜, which is part of the editor).
 */
export function serverToWorkbench(): string[] {
  return files().filter((f) => isUnder(f, "src/server") && f !== "src/server/workbenches.ts" && f !== "src/server/workbench-modules.ts").flatMap((f) => importsOf(f))
    .filter((e) => inModules(e.to) && !WORKBENCH_LISTS.has(e.to))
    .map(edgeKey);
}

/** app web code (not a workbench's own web/) that imports a workbench; pages come from the generated src/web/workbench-pages.ts */
export function webToWorkbench(): string[] {
  return files().filter((f) => isUnder(f, "src/web") && f !== "src/web/workbench-pages.ts").flatMap((f) => importsOf(f))
    .filter((e) => inModules(e.to) && !WORKBENCH_LISTS.has(e.to))
    .map(edgeKey);
}

/** the pluggable modules: every folder under src/workbenches but 分镜 (part of the editor) */
const EDITOR_PART = new Set(["storyboard"]);

/** what a module may import from outside its own folder */
const MODULE_MAY: Array<(to: string) => boolean> = [
  (to) => !to.startsWith("src/") && !to.startsWith("private/"), // packages and node: built-ins
  (to) => isUnder(to, "src/core"),
  (to) => to === "src/workbenches/define.ts",
  // the module interface
  (to) => to === "src/server/module-api.ts" || to === "src/web/module-api.ts" || to === "src/web/module-api-visuals.ts",
  (to) => isUnder(to, "src/web/components") || isUnder(to, "src/web/lib") || isUnder(to, "src/web/ui"),
];

/**
 * A pluggable module reaching into the app past what it may use: one key per module and file it reaches
 * ("clips -> src/server/media.ts"). Each goes once the module imports it from the module interface
 * (src/server/module-api.ts, src/web/module-api.ts, src/web/module-api-visuals.ts); until then it is in the baseline.
 */
export function moduleReach(): string[] {
  const keys = new Set<string>();
  for (const f of files()) {
    const id = workbenchOf(f);
    if (!id || EDITOR_PART.has(id)) continue;
    for (const e of importsOf(f)) {
      if (workbenchOf(e.to) === id || MODULE_MAY.some((ok) => ok(e.to))) continue;
      keys.add(`${id} -> ${e.to}`);
    }
  }
  return [...keys].sort();
}

const workbenchOf = (p: string): string | undefined => /^(?:src|private)\/workbenches\/([^/]+)\//.exec(p)?.[1];

/** one workbench importing another */
export function workbenchCross(): string[] {
  return files().filter((f) => workbenchOf(f)).flatMap((f) => importsOf(f))
    .filter((e) => { const a = workbenchOf(e.from); const b = workbenchOf(e.to); return Boolean(a && b && a !== b); })
    .map(edgeKey);
}

// ---------------- 写入口 ----------------

/** the first argument of a call's argument text, trimmed */
export function firstArg(args: string): string {
  let depth = 0;
  for (let k = 0; k < args.length; k++) {
    const ch = args[k]!;
    if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) depth--;
    else if (ch === "," && depth === 0) return args.slice(0, k).trim();
  }
  return args.trim();
}

const WRITE_CALL = /(?:writeFile|writeFileSync|atomicWrite|writeAtomic|rename|copyFile|cp)/;

/** code outside src/server/store.ts that writes a project's project.json; counts per file */
export function projectJsonWrites(): string[] {
  const out: string[] = [];
  for (const f of files()) {
    if (f === "src/server/store.ts" || f === "src/server/store-files.ts" || isUnder(f, "src/jianying")) continue; // jianying: the draft's own Timelines/project.json
    const { code } = source(f);
    if (!code.includes('"project.json"')) continue;
    const vars = [...code.matchAll(/(?:const|let)\s+([\w$]+)\s*=\s*join\([^;\n]*"project\.json"\s*\)/g)].map((m) => m[1]!);
    for (const c of calls(code, WRITE_CALL)) {
      const first = firstArg(c.args);
      if ((/^join\(/.test(first) && first.includes('"project.json"')) || (vars.includes(first) && nearestDefIsProjectJson(code, first, c.at))) out.push(`${f}:${lineAt(code, c.at)}`);
    }
  }
  return out;
}

/** the closest `const|let name =` before `at` is a join(…, "project.json") */
function nearestDefIsProjectJson(code: string, name: string, at: number): boolean {
  const defs = [...code.slice(0, at).matchAll(new RegExp(`(?:const|let)\\s+${name}\\s*=([^;\\n]*)`, "g"))];
  const last = defs[defs.length - 1];
  return Boolean(last && /join\(.*"project\.json"\s*\)/.test(last[1]!));
}

// ---------------- 记账 ----------------

const EMPTY_HANDLER = /^\s*\.catch\(\s*(?:\(\s*[\w$]*\s*\)|[\w$]+)\s*=>\s*(?:\{\s*\}|undefined|null|void 0)\s*\)|^\s*\.catch\(\s*(?:noop|ignore)\s*\)/;

/** `recordUsage(…)` followed by a catch that drops the error */
export function usageSwallowed(): string[] {
  const out: string[] = [];
  for (const f of files()) {
    const { code } = source(f);
    for (const c of calls(code, /recordUsage/)) if (EMPTY_HANDLER.test(code.slice(c.end))) out.push(`${f}:${lineAt(code, c.at)}`);
  }
  return out;
}

/**
 * `runStructured(…)` calls without `usage` in their arguments. A call with nothing to record says so with a comment
 * `usage: none — <reason>` inside the call or on the line above it.
 */
export function structuredWithoutUsage(): string[] {
  const out: string[] = [];
  for (const f of files()) {
    if (f === "src/server/structured.ts") continue;
    const { code, text } = source(f);
    for (const c of calls(code, /runStructured/)) {
      if (/\busage\b/.test(c.args) || viaHelper(code, c.args)) continue;
      const line = lineAt(code, c.at);
      const around = [lineText(text, line - 1), text.slice(c.at, c.end)].join("\n");
      if (/usage:\s*none\s*[—-]\s*\S/.test(around)) continue;
      if (/function\s+runStructured|runStructured\s*[:=]/.test(lineText(code, line))) continue;
      out.push(`${f}:${line}`);
    }
  }
  return out;
}

/** the arguments call a local helper whose definition passes `usage` (storyboard's `u(label)`) */
function viaHelper(code: string, args: string): boolean {
  return [...args.matchAll(/(?<![\w$.])([\w$]+)\s*\(/g)].some((m) => new RegExp(`(?:const|let)\\s+${m[1]}\\s*=[^\\n]*\\busage\\b`).test(code));
}

// ---------------- 花钱 ----------------

/**
 * Calls that move money (platform credits, a paid voice, a vendor key): countSpend, speak (voice hub, paid for
 * platform and cloned voices), keysCall, a provider's `.synthesize(`, and POSTs through the platform client `call`.
 * Web code is left out (it only asks the server).
 */
export function spendSinks(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of files()) {
    if (isWebFile(f)) continue;
    const { code } = source(f);
    let n = 0;
    for (const c of calls(code, /countSpend|speak|speakWith|keysCall/)) if (!/function\s*$/.test(code.slice(Math.max(0, c.at - 12), c.at))) n++;
    n += [...code.matchAll(/\.synthesize\s*\(/g)].length;
    n += [...code.matchAll(/\.countSpend\s*\(/g)].length;
    n += [...code.matchAll(/\.call\s*(?:<[^()]*?>)?\s*\(\s*"POST"/g)].length;
    n += calls(code, /call/).filter((c) => /^\s*"POST"/.test(c.args)).length;
    if (n) out[f] = n;
  }
  return out;
}

/** does the route `method path` in `file` call windowOnly( (or localize's `paid(`) inside its handler; undefined: no such route */
export function routeGated(file: string, method: string, path: string): boolean | undefined {
  const { code } = source(file);
  const re = new RegExp(`\\.${method}\\(\\s*["'\`]${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'\`]`);
  const m = re.exec(code);
  if (!m) return undefined;
  const open = code.indexOf("(", m.index);
  const end = matchClose(code, open);
  return /\bwindowOnly\(|\bpaid\(/.test(code.slice(open, end < 0 ? code.length : end));
}

// ---------------- 工具层 ----------------

export interface ToolSite { name: string; at: string; inputKeysUs: string[] }

/** every tool: the TOOLS list in src/server/tools.ts and each registerTool({ … }) */
export function toolSites(): ToolSite[] {
  const out: ToolSite[] = [];
  for (const f of files()) {
    const { code } = source(f);
    const blocks: Array<{ at: number; body: string }> = [];
    for (const c of calls(code, /registerTool/)) if (/^\s*\{/.test(c.args)) blocks.push({ at: c.at, body: c.args });
    if (f === "src/server/tools.ts") {
      const m = /export const TOOLS\s*:[^=]*=\s*\[/.exec(code);
      if (m) {
        const endList = matchClose(code, m.index + m[0].length - 1);
        let k = m.index + m[0].length;
        while (k < endList) {
          const open = code.indexOf("{", k);
          if (open < 0 || open >= endList) break;
          const close = matchClose(code, open);
          if (close < 0) break;
          blocks.push({ at: open, body: code.slice(open + 1, close - 1) });
          k = close;
        }
      }
    }
    for (const b of blocks) {
      const name = /(?:^|[{,\s])name\s*:\s*["'`]([\w-]+)["'`]/.exec(b.body)?.[1];
      if (!name) continue;
      out.push({ name, at: `${f}:${lineAt(code, b.at)}`, inputKeysUs: usKeys(code, inputExpr(b.body)) });
    }
  }
  return out;
}

/** the text of the `input:` property of a tool object */
function inputExpr(body: string): string {
  const m = /(?:^|[{,\s])input\s*:\s*/.exec(body);
  if (!m) return "";
  let k = m.index + m[0].length;
  let depth = 0;
  const start = k;
  for (; k < body.length; k++) {
    const ch = body[k]!;
    if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) { if (depth === 0) break; depth--; }
    else if (ch === "," && depth === 0) break;
  }
  return body.slice(start, k);
}

/** keys ending in `Us` in a zod input (an identifier is looked up in the same file) */
function usKeys(code: string, expr: string): string[] {
  let text = expr;
  const ident = /^\s*([\w$]+)\s*$/.exec(expr)?.[1];
  if (ident) {
    const def = new RegExp(`(?:const|let)\\s+${ident}\\s*=`).exec(code);
    if (def) {
      const after = code.slice(def.index + def[0].length);
      const z = /^\s*z\.\w+\(/.exec(after);
      text = z ? (calls(after, /z\.\w+/)[0]?.args ?? "") : after.slice(0, after.indexOf(";"));
    }
  }
  return [...text.matchAll(/(?:^|[{,\s])["']?([a-zA-Z]\w*Us)["']?\??\s*:/g)].map((m) => m[1]!);
}

// ---------------- 数据目录 ----------------

/** first path segment of each join(DATA_ROOT, …): "name" for a literal, "<dynamic>" otherwise */
export function dataRootSegments(): Array<{ segment: string; at: string }> {
  const out: Array<{ segment: string; at: string }> = [];
  for (const f of files()) {
    const { code } = source(f);
    if (!code.includes("DATA_ROOT")) continue;
    for (const c of calls(code, /join/)) {
      const m = /^\s*(?:process\.env\.AICUT_HOME\s*\?\?\s*)?DATA_ROOT\s*,\s*/.exec(c.args);
      if (!m) continue;
      const rest = c.args.slice(m[0].length).replace(/^`\$\{PRODUCT\.storage\.dataDir\}/, `\`${PRODUCT.storage.dataDir}`);
      const lit = /^["']([^"']+)["']/.exec(rest)?.[1] ?? /^`([^`$]*)/.exec(rest)?.[1];
      const segment = lit === undefined ? "<dynamic>" : (lit.split("/")[0] ?? lit) + (/^`[^`$]*\$/.test(rest) && !lit.includes("/") ? "*" : "");
      out.push({ segment, at: `${f}:${lineAt(code, c.at)}` });
    }
  }
  return out;
}

// ---------------- 吞错 ----------------

/**
 * `.catch(() => {})` and friends, and empty `catch {}` / `catch (e) {}` blocks, with no comment on the same line,
 * the line above, or inside the block saying why.
 */
export function silentCatches(): string[] {
  const out: string[] = [];
  for (const f of files()) {
    const { code, text } = source(f);
    // a comment is there when the line differs from its comment-free copy (a "//" inside a string such as a URL is not one)
    const hasComment = (n: number): boolean => lineText(text, n) !== lineText(code, n);
    const explained = (at: number, end: number): boolean => {
      const line = lineAt(code, at);
      return hasComment(line - 1) || hasComment(line) || text.slice(at, end) !== code.slice(at, end);
    };
    for (const m of code.matchAll(/\.catch\(\s*(?:\(\s*[\w$]*\s*\)|[\w$]+)\s*=>\s*(?:\{\s*\}|undefined|null|void 0)\s*\)/g)) {
      if (!explained(m.index!, m.index! + m[0].length)) out.push(`${f}:${lineAt(code, m.index!)}`);
    }
    for (const m of code.matchAll(/\bcatch\s*(?:\(\s*[\w$]*\s*(?::\s*\w+)?\s*\))?\s*\{\s*\}/g)) {
      if (!explained(m.index!, m.index! + m[0].length)) out.push(`${f}:${lineAt(code, m.index!)}`);
    }
  }
  return out;
}

// ---------------- 体量 ----------------

export const MAX_LINES = 800;

export function oversized(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of files()) {
    const n = source(f).text.split("\n").length;
    if (n > MAX_LINES) out[f] = n;
  }
  return out;
}

// ---------------- JSON 文件 ----------------

/**
 * Writing JSON to a file outside src/server/base/: writeFile / writeFileSync / atomicWrite / appendFile… whose data is
 * `JSON.stringify(…)`, or whose path is a `.json` literal. Per file. (JSON Lines logs such as usage.jsonl count too:
 * they have their own rules and can be excused in the baseline.)
 */
export function jsonWrites(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of files()) {
    if (isUnder(f, "src/server/base") || isWebFile(f)) continue;
    const { code } = source(f);
    let n = 0;
    for (const c of calls(code, /writeFile|writeFileSync|atomicWrite|writeAtomic|appendFile|appendFileSync/)) {
      if (/JSON\.stringify\s*\(/.test(c.args) || /\.json["'`]/.test(firstArg(c.args))) n++;
    }
    if (n) out[f] = n;
  }
  return out;
}

/**
 * JSON written straight onto the file it is read back from: writeFile / writeFileSync with `JSON.stringify(…)` or a
 * `.json` path, not to a temporary name (one with tmp / part in it) that is then renamed. A write cut short (the server
 * stopping, a crash) leaves half a file there; chat.json once went to 0 bytes that way, with every earlier
 * conversation in it. writeAtomic / jsonFile (src/server/base/json-file.ts) write whole or not at all. Per file.
 */
/**
 * A write by hand through a temporary file and a rename (writeFile / writeFileSync to a name with tmp or part in it,
 * outside src/server/base): the app has one way to do that, writeAtomic in src/server/base/json-file.ts (there
 * were seven versions, some with a fixed temporary name two writers share, some leaving it behind). Per file.
 */
export function handAtomicWrites(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of files()) {
    if (isUnder(f, "src/server/base") || isWebFile(f)) continue;
    const { code } = source(f);
    let n = 0;
    for (const c of calls(code, /writeFile|writeFileSync/)) if (/tmp|part/i.test(firstArg(c.args))) n++;
    if (n) out[f] = n;
  }
  return out;
}

export function plainJsonWrites(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of files()) {
    if (isUnder(f, "src/server/base") || isWebFile(f)) continue;
    const { code } = source(f);
    let n = 0;
    for (const c of calls(code, /writeFile|writeFileSync/)) {
      const target = firstArg(c.args);
      if (/tmp|part/i.test(target)) continue;
      if (/JSON\.stringify\s*\(/.test(c.args) || /\.json["'`]/.test(target)) n++;
    }
    if (n) out[f] = n;
  }
  return out;
}
