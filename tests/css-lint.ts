/**
 * 样式检查（前端规范，docs/design-system.md「棘轮」一节）。不加依赖：只认我们自己写的这几类 CSS 写法。
 *
 * 规则按「文件 → 违规数」记基线（tests/css-baseline.json），测试只在某个文件的数变多时失败。
 * 迁移掉几处之后，把基线调低：
 *
 *   node tests/css-lint.ts --write
 *
 * 只会调低，不会调高；新文件默认基线 0。要是真的需要加一处（例如新的插画文件），先在 docs/design-system.md 说明理由，再改白名单。
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

export const ROOT = join(import.meta.dirname, "..");
const SCAN = ["src/web", "src/workbenches", "private/workbenches"];
export const BASELINE_FILE = join(import.meta.dirname, "css-baseline.json");

/** 共享样式：这里定义的类是全应用的词汇，别的文件只能在自己的容器里用，不能给它们单独写规则 */
export const GLOBAL_FILES = ["src/web/styles/app.css", "src/web/components/components.css"];
const GLOBAL_DIRS = ["src/web/ui/"];
/** the dev-only control gallery: it shows other files' classes on purpose, so it neither defines shared names nor gets name checks */
const SAMPLE_DIRS = ["src/web/ui/gallery/"];
const isSample = (file: string): boolean => SAMPLE_DIRS.some((d) => file.startsWith(d));
/** 设计 token 的来源：只有这里能写颜色、字号、圆角的字面量 */
const TOKEN_FILES = ["src/web/styles/tokens.css"];
/** 画进画面里的插画（不是界面）：颜色、字号、圆角可以写死 */
const ILLUSTRATION_FILES = ["src/web/scenes/scenes.css"];

/** 每个样式文件自己的类名前缀。新目录加样式文件时在这里登记一行 */
export const PREFIXES: Array<[string, string[]]> = [
  ["private/workbenches/package/", ["wb-package-"]],
  ["private/workbenches/localize/", ["wb-localize-"]],
  ["private/workbenches/clips/", ["wb-clips-"]],
  ["private/workbenches/remix/", ["wb-remix-"]],
  ["private/workbenches/record/", ["wb-record-"]],
  ["src/workbenches/storyboard/", ["wb-storyboard-"]],
  ["src/web/music/", ["music-"]],
  ["src/web/scenes/", ["sc-", "sp-"]],
  ["src/web/storyboard/", ["sbv-"]],
  ["src/web/start/", ["hs-"]],
  ["src/web/progressbar/", ["pb-"]],
  ["src/web/storage/", ["st-"]],
  ["src/web/canvas/", ["cnv-"]],
  ["src/web/styles/visuals.css", ["vz-", "pv-", "tp-"]],
  ["src/web/components/export-check.css", ["xc-"]],
  ["src/web/panels/chat-steps.css", ["chat-step-"]],
  ["src/web/voices/", ["vh-"]],
  ["src/web/generate/", ["gen-"]],
  ["src/web/keys/", ["keys-"]],
  ["src/web/skills/", ["sk-"]],
  ["src/web/transitions/", ["tx-"]],
  ["src/web/timeline/", ["tl-"]],
  ["src/web/sound/", ["online-"]],
  ["src/web/onboarding/", ["ob-"]],
];

export const RULES = [
  "font-size", // 字号用 --fs-* token
  "radius", // 圆角用 --r-* token（0、50%、胶囊 999px 除外）
  "font-weight", // 字重用 --fw-* token（三档：400 / 560 / 700）
  "control-height", // 控件（按钮、输入框、分段、页签、小标签、菜单项）的高度用 --h-* token（22 / 26 / 30 / 38）
  "soft-outline", // 焦点框不用 *-soft 的半透明色（对话栏的紫色焦点框只有 1.2:1，几乎看不见）
  "color", // 颜色用 token，不写 #hex / oklch() / rgb() / 颜色名
  "outline-none", // 去掉 outline 的同一条规则里要给出看得见的焦点
  "keyframes-dup", // @keyframes 名字全局唯一
  "prefix", // 自己定义的类要带本目录的前缀
  "global-override", // 不给共享类（app.css、components.css 里的）单独写规则
  "class-dup", // 同一个类不在两个目录的样式文件里各自定义
  "ai-pick", // 选中用主色（共享的 .ui-pick / .ui-pick-row），不用 AI 紫；紫色只标「AI 给的」（.ui-ai-made）
  "shared-pick", // 各自的样式文件不改共享控件选中时的字色和底色（如 .wb-clips .seg button.on 盖掉了白字）
  "fill-ink", // 实心饱和底（--*-fill、--accent、--ai、状态色）上的字用配对的 --*-ink 或白色；白字只压 --*-fill
  "chip-ink", // 各自的样式不改共享小标签（.chip）的字色：它的字色是按它的底配好的
] as const;
export type Rule = (typeof RULES)[number];

export interface Finding { file: string; rule: Rule; detail: string }

export function cssFiles(dir: string = ROOT, roots: string[] = SCAN): string[] {
  const walk = (d: string): string[] => readdirSync(d).flatMap((name) => {
    const f = join(d, name);
    return statSync(f).isDirectory() ? walk(f) : f.endsWith(".css") ? [f] : [];
  });
  // private/workbenches is not in the public tree
  return roots.filter((r) => existsSync(join(dir, r))).flatMap((r) => walk(join(dir, r))).map((f) => relative(dir, f)).sort();
}

export const isGlobalFile = (file: string): boolean => !isSample(file) && (GLOBAL_FILES.includes(file) || GLOBAL_DIRS.some((d) => file.startsWith(d)));
export const prefixesFor = (file: string): string[] | undefined => PREFIXES.find(([p]) => file.startsWith(p))?.[1];

/** comments and url(…) bodies out: a data-URI svg is not a colour or a class */
export function clean(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)/g, "url()");
}

export interface Block { selector: string; body: string }
/** innermost `selector { declarations }` blocks; @media wrappers drop out, @keyframes steps stay (selector `from`, `50%`) */
export function blocks(css: string): Block[] {
  return [...clean(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim(), body: m[2]! }));
}

export function declarations(body: string): Array<[string, string]> {
  return body.split(";").map((d) => d.trim()).filter(Boolean).flatMap((d) => {
    const i = d.indexOf(":");
    return i > 0 ? [[d.slice(0, i).trim().toLowerCase(), d.slice(i + 1).trim()] as [string, string]] : [];
  });
}

const COLOR_NAMES = "white|black|red|green|blue|gray|grey|yellow|orange|purple|pink|silver|gold|navy|teal|cyan|magenta|lime|maroon|olive|aqua|fuchsia|brown|violet|indigo|crimson|coral|salmon|tomato|khaki|beige|ivory|lavender|tan|plum|orchid|turquoise";
const COLOR_RE = new RegExp(String.raw`#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\((?!\s*from\s+var\()|(?<![\w-])(?:${COLOR_NAMES})(?![\w-])`, "g");

export function colorLiterals(value: string): string[] {
  return [...value.matchAll(COLOR_RE)].map((m) => m[0]);
}

/** an absolute size not taken from the type scale */
export function badFontSize(prop: string, value: string): boolean {
  if (prop !== "font-size" && prop !== "font") return false;
  if (/var\(--fs-/.test(value)) return false;
  return /(?<![\w.-])\d*\.?\d+(px|rem|pt)\b/.test(value);
}

/** a px radius that is not 0 or a pill (≥ 99px) and not taken from --r-* */
export function badRadius(prop: string, value: string): boolean {
  if (!/^border(-[a-z]+)*-radius$/.test(prop)) return false;
  if (/var\(--r-/.test(value)) return false;
  return [...value.matchAll(/(?<![\w.-])(\d*\.?\d+)px\b/g)].some((m) => { const n = Number(m[1]); return n !== 0 && n < 99; });
}

/** a numeric weight not taken from --fw-* (in `font-weight` or leading a `font` shorthand) */
export function badFontWeight(prop: string, value: string): boolean {
  if (prop === "font-weight") return /^\d{3}$/.test(value.trim());
  if (prop === "font") return /^\d{3}\s/.test(value.trim());
  return false;
}

/** what a control's selector looks like: buttons, fields, segments, tabs, chips, menu rows */
const CONTROL_SEL = /button|input|select|textarea|btn|\.seg\b|chip|field|tab|pill|menu|\[role=/i;
/** a px height (18–48) on a control not taken from --h-* */
export function badControlHeight(selector: string, prop: string, value: string): boolean {
  if (prop !== "height" && prop !== "min-height") return false;
  if (!CONTROL_SEL.test(selector) || /var\(--h-/.test(value)) return false;
  const m = /^(\d*\.?\d+)px$/.exec(value.trim());
  return Boolean(m) && Number(m![1]) >= 18 && Number(m![1]) <= 48;
}

/** a focus ring drawn in a see-through *-soft colour */
export function softOutline(prop: string, value: string): boolean {
  return /^outline(-color)?$/.test(prop) && /var\(--[a-z-]+-soft\)/.test(value);
}

const FOCUS_PROPS = /^(box-shadow|border(-[a-z]+)*|background(-color)?|text-decoration(-[a-z]+)*|outline-offset)$/;
/** `outline: none` / `0` with nothing visible in its place in the same rule */
/** a selector for something chosen: `.on`, `.active`, `.selected`, `:checked`, `[aria-…="true"]` */
const PICKED = /\.(?:on|active|selected|chosen|picked)(?![\w-])|:checked|\[aria-(?:selected|checked|pressed|current)=["']?true/;
const PAINT = /^(?:border(?:-[a-z]+)*|background(?:-color)?|box-shadow|outline(?:-color)?|color)$/;

/** A chosen state painted in AI violet (chosen is the theme colour everywhere, violet only says「AI 给的」). */
export function aiPick(selector: string, body: string): boolean {
  if (!splitSelectors(selector).some((sel) => PICKED.test(sel))) return false;
  return declarations(body).some(([prop, value]) => PAINT.test(prop) && /var\(--ai(?:-soft)?\)/.test(value));
}

const REPAINT = /^(?:color|background(?:-color)?|border(?:-color)?)$/;
const MARKER = /^(?:on|active|selected|chosen|picked)$/;
const squash = (sel: string): string => sel.trim().replace(/\s*([>+~])\s*/g, " $1 ").replace(/\s+/g, " ");

/** the chosen-state selectors the shared stylesheets define (`.seg button.on`, `.tabs button.on` …) */
export function sharedPicked(files: Map<string, string>): Set<string> {
  const out = new Set<string>();
  for (const [file, css] of files) {
    if (!isGlobalFile(file)) continue;
    for (const b of blocks(css)) for (const sel of splitSelectors(b.selector)) if (PICKED.test(sel)) out.add(squash(sel));
  }
  return out;
}

/**
 * A screen's own rule repainting a shared control's chosen state (`.wb-clips .seg button.on { color }` took the white
 * off the shared solid fill). Its selector, without the parts made only of the screen's own classes, is a chosen-state
 * selector of the shared stylesheets, and it sets a text colour, fill or border. The shared look pairs a fill with a
 * text colour that reads on it; changing one half breaks the pair.
 */
export function sharedPick(selector: string, body: string, shared: ReadonlySet<string>, picked: ReadonlySet<string>): boolean {
  if (!declarations(body).some(([prop]) => REPAINT.test(prop))) return false;
  return splitSelectors(selector).some((sel) => {
    if (!PICKED.test(sel)) return false;
    const parts = squash(sel).split(" ");
    const kept: string[] = [];
    for (const part of parts) {
      const own = [...part.matchAll(/\.([\w-]+)/g)].map((m) => m[1]!).filter((c) => !MARKER.test(c));
      // a compound of the screen's own classes only (`.wb-clips`, `.wb-clips-panel`) is where it sits, not what it is
      if (own.length && own.every((c) => !shared.has(c)) && !PICKED.test(part)) { if (kept.at(-1) && /^[>+~]$/.test(kept.at(-1)!)) kept.pop(); continue; }
      kept.push(part);
    }
    while (kept.length && /^[>+~]$/.test(kept[0]!)) kept.shift();
    return picked.has(kept.join(" "));
  });
}

/** colours made to be filled behind text: `--accent-fill`, `--ai-fill` … (each has its `-ink`) */
const FILL = /^--[\w-]+-fill$/;
/** colours made for text and lines; as a solid fill they are too bright in the dark theme for white text (white on --ai: 2.6:1) */
const LINE = /^--(?:accent|wb-accent|ai|danger|ok|warn)$/;
/** the token a solid fill is made of: var(--x), or color-mix with it at 50% or more */
function solidOf(value: string): string | null {
  const v = value.trim();
  const alone = v.match(/^var\((--[\w-]+)\)$/)?.[1];
  const mixed = v.match(/^color-mix\(in [\w-]+,\s*var\((--[\w-]+)\)\s*(\d+)%/);
  const token = alone ?? (mixed && Number(mixed[2]) >= 50 ? mixed[1]! : undefined);
  return token && (FILL.test(token) || LINE.test(token)) ? token : null;
}
/** text that reads on a `--*-fill`: its ink, or white */
const INKY = /^(?:var\(--[\w-]+-ink\)|white|#fff(?:fff)?|rgb\(255[ ,]+255[ ,]+255\))$/i;

/**
 * Text on a solid saturated fill that is not made for it (on dark or saturated fills the text is white, and it
 * must read). Only rules that set both a fill and a text colour: a fill alone (a dot, a bar) has no text of its own.
 * - on a `--*-fill`: the text is its `-ink` or white;
 * - on a text-and-line colour (`--accent`, `--ai`, state colours): any text is wrong, the fill should be a `--*-fill`.
 */
export function fillInk(body: string): string | null {
  const decls = new Map(declarations(body));
  const bg = decls.get("background") ?? decls.get("background-color");
  const token = bg ? solidOf(bg) : null;
  const color = decls.get("color")?.trim();
  if (!color) return null;
  if (!token) {
    // white on some other colour variable (a screen's own bright colour, 切片台「长切片」 white on bright blue was 2.6:1)
    const v = bg?.trim().match(/^var\((--[\w-]+)\)$/)?.[1] ?? bg?.trim().match(/^color-mix\(in [\w-]+,\s*var\((--[\w-]+)\)\s*(?:[5-9]\d|100)%/)?.[1];
    return v && WHITE.test(color) ? `白字压 ${v}：白字只压 --*-fill（亮色变量上压不住）` : null;
  }
  if (LINE.test(token)) return `${token} 是写字画线用的，实心底改用 --*-fill（上面的字是 ${color}）`;
  return INKY.test(color) ? null : `${token} 上的字是 ${color}，要用配对的 -ink 或白色`;
}
const WHITE = /^(?:white|#fff(?:fff)?|rgb\(255[ ,]+255[ ,]+255\))$/i;

/** A screen's own rule setting the text colour of the shared chip (.chip): its colour is paired with its own fill. */
export function chipInk(selector: string, body: string): boolean {
  if (!declarations(body).some(([prop]) => prop === "color")) return false;
  return splitSelectors(selector).some((sel) => /\.chip(?![\w-])/.test((sel.trim().split(/\s*[\s>+~]\s*/).pop() ?? "").replace(/:not\([^)]*\)/g, "")));
}

export function hidesFocus(body: string): boolean {
  const decls = declarations(body);
  const kills = decls.some(([p, v]) => (p === "outline" || p === "outline-style") && /^(none|0)\b/.test(v));
  return kills && !decls.some(([p]) => FOCUS_PROPS.test(p));
}

/** every class in a selector, and the classes of its leading compound (after `:root[…]` / `html` / `body`) */
export function selectorClasses(selector: string): { all: string[]; lead: string[] } {
  const all = [...selector.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]!);
  const first = selector.trim().replace(/^:root(\[[^\]]*\])?(:[\w-]+(\([^)]*\))?)*\s*/, "").replace(/^(html|body)(\[[^\]]*\]|\.[\w-]+)*\s+/, "");
  const compound = first.match(/^[^\s>+~]+/)?.[0] ?? "";
  const lead = compound.startsWith(".") || compound.startsWith(":") ? [...compound.replace(/\((?:[^()]|\([^()]*\))*\)/g, "").matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]!) : [];
  return { all, lead };
}

/** split a selector list on top-level commas (not the ones inside `:is(…)`, `:not(…)`, `:has(…)`) */
export function splitSelectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of list) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur.trim()); cur = ""; } else cur += ch;
  }
  return [...out, cur.trim()].filter(Boolean);
}

const isRuleSelector = (s: string) => !/^(from|to|\d|@)/.test(s.trim());

export function globalClasses(files: Map<string, string>): Set<string> {
  const out = new Set<string>();
  for (const [file, css] of files) {
    if (!isGlobalFile(file)) continue;
    for (const b of blocks(css)) for (const s of splitSelectors(b.selector)) if (isRuleSelector(s)) for (const c of selectorClasses(s).all) out.add(c);
  }
  return out;
}

/** all findings for a set of files: path (relative to the repo) → contents */
export function lint(files: Map<string, string>): Finding[] {
  const out: Finding[] = [];
  const shared = globalClasses(files);
  const picked = sharedPicked(files);
  const keyframes = new Map<string, string[]>();
  const owners = new Map<string, Set<string>>();
  for (const [file, css] of files) {
    const tokenFile = TOKEN_FILES.includes(file);
    const art = ILLUSTRATION_FILES.includes(file);
    const unprefixed = new Set<string>();
    for (const m of clean(css).matchAll(/@(?:-webkit-)?keyframes\s+([\w-]+)/g)) keyframes.set(m[1]!, [...(keyframes.get(m[1]!) ?? []), file]);
    for (const b of blocks(css)) {
      for (const [prop, value] of declarations(b.body)) {
        if (tokenFile || art) continue;
        if (badFontSize(prop, value)) out.push({ file, rule: "font-size", detail: `${b.selector} { ${prop}: ${value} }` });
        if (badRadius(prop, value)) out.push({ file, rule: "radius", detail: `${b.selector} { ${prop}: ${value} }` });
        if (badFontWeight(prop, value)) out.push({ file, rule: "font-weight", detail: `${b.selector} { ${prop}: ${value} }` });
        if (badControlHeight(b.selector, prop, value)) out.push({ file, rule: "control-height", detail: `${b.selector} { ${prop}: ${value} }` });
        if (softOutline(prop, value)) out.push({ file, rule: "soft-outline", detail: `${b.selector} { ${prop}: ${value} }` });
        for (const c of colorLiterals(value)) out.push({ file, rule: "color", detail: `${b.selector} { ${prop}: …${c}… }` });
      }
      if (hidesFocus(b.body)) out.push({ file, rule: "outline-none", detail: b.selector });
      const ink = tokenFile || art || isSample(file) ? null : fillInk(b.body);
      if (ink) out.push({ file, rule: "fill-ink", detail: `${b.selector} { ${ink} }` });
      if (!tokenFile && !isSample(file) && aiPick(b.selector, b.body)) out.push({ file, rule: "ai-pick", detail: b.selector });
      if (isGlobalFile(file) || tokenFile || isSample(file)) continue;
      if (sharedPick(b.selector, b.body, shared, picked)) out.push({ file, rule: "shared-pick", detail: b.selector });
      if (chipInk(b.selector, b.body)) out.push({ file, rule: "chip-ink", detail: b.selector });
      const own = prefixesFor(file);
      for (const sel of splitSelectors(b.selector).filter(isRuleSelector)) {
        const { all, lead } = selectorClasses(sel);
        if (lead.length && lead.every((c) => shared.has(c))) out.push({ file, rule: "global-override", detail: sel });
        for (const c of new Set(all)) {
          if (shared.has(c) || unprefixed.has(c)) continue;
          // the prefix itself is the root class (`.wb-clips`, `.sbv`)
          if (!own || !own.some((p) => c.startsWith(p) || c === p.slice(0, -1))) {
            unprefixed.add(c);
            out.push({ file, rule: "prefix", detail: `.${c}${own ? "" : "（这个目录还没登记前缀）"}` });
          }
        }
        for (const c of lead) if (!shared.has(c)) owners.set(c, (owners.get(c) ?? new Set()).add(file));
      }
    }
  }
  for (const [name, where] of keyframes) {
    if (where.length > 1) for (const file of new Set(where)) out.push({ file, rule: "keyframes-dup", detail: `@keyframes ${name}：${where.join("、")}` });
  }
  for (const [cls, where] of owners) {
    if (new Set([...where].map((f) => dirname(f))).size < 2) continue;
    for (const file of where) out.push({ file, rule: "class-dup", detail: `.${cls}：${[...where].join("、")}` });
  }
  return out;
}

export type Counts = Partial<Record<Rule, Record<string, number>>>;

export function count(findings: Finding[]): Counts {
  const out: Counts = {};
  for (const f of findings) {
    const byFile = (out[f.rule] ??= {});
    byFile[f.file] = (byFile[f.file] ?? 0) + 1;
  }
  return out;
}

export function readRepo(): Map<string, string> {
  return new Map(cssFiles().map((f) => [f, readFileSync(join(ROOT, f), "utf8")]));
}

export function readBaseline(): Counts {
  return JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as Counts;
}

/** lower every number to today's count; never raises one, never adds a file */
export function tightened(base: Counts, now: Counts): Counts {
  const out: Counts = {};
  for (const rule of RULES) {
    const entries = Object.entries(base[rule] ?? {}).map(([f, n]) => [f, Math.min(n, now[rule]?.[f] ?? 0)] as const).filter(([, n]) => n > 0);
    if (entries.length) out[rule] = Object.fromEntries(entries.sort(([a], [b]) => a.localeCompare(b)));
  }
  return out;
}

export function sum(c: Counts): Record<string, number> {
  return Object.fromEntries(RULES.map((r) => [r, Object.values(c[r] ?? {}).reduce((a, b) => a + b, 0)]));
}


/** files whose count went up past the baseline (new files have a baseline of 0) */
export function overBaseline(base: Counts, now: Counts, rules: readonly Rule[], findings: Finding[] = []): string[] {
  const out: string[] = [];
  for (const rule of rules) {
    for (const [file, n] of Object.entries(now[rule] ?? {})) {
      const allowed = base[rule]?.[file] ?? 0;
      if (n <= allowed) continue;
      const examples = findings.filter((f) => f.rule === rule && f.file === file).slice(-3).map((f) => `    ${f.detail}`);
      out.push([`${file} · ${rule}：${n} 处，基线 ${allowed}`, ...examples].join("\n"));
    }
  }
  return out;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const now = count(lint(readRepo()));
  if (process.argv.includes("--init")) {
    // first baseline only: records today's counts as they are
    writeFileSync(BASELINE_FILE, `${JSON.stringify(tightened(now, now), null, 2)}\n`);
  } else if (process.argv.includes("--write")) {
    const base = readBaseline();
    writeFileSync(BASELINE_FILE, `${JSON.stringify(tightened(base, now), null, 2)}\n`);
    console.log("基线（前 → 后）", JSON.stringify(sum(base)), "→", JSON.stringify(sum(tightened(base, now))));
  } else {
    console.log(JSON.stringify(sum(now)));
    const rule = process.argv[2] as Rule | undefined;
    if (rule) for (const f of lint(readRepo()).filter((x) => x.rule === rule)) console.log(`${f.file}  ${f.detail}`);
  }
}
