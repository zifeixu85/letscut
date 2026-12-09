#!/usr/bin/env node
// 界面上的中文有多少、在哪（英文界面方案用的数，能复跑）。
// 用法：node scripts/i18n-count.mjs [--json <输出文件>]
// 做法：用 TypeScript 自己的解析器读 src/ 下的 .ts / .tsx（不读测试、样板页、注释），找出含中文的字符串字面量、模板字符串和 JSX 文本，
// 按「它在哪种代码里」分类，再按目录合计。分类是按代码位置猜的（规则见 classify），不是逐条人工看的。
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { CJK, files, scan } from "./cjk-scan.mjs";

// TypeScript here is the native 7.x (no JS compiler API) and no other parser is installed: a small scanner does it.
const ROOT = new URL("..", import.meta.url).pathname;
const SRC = join(ROOT, "src");
/** what kind of text it is, from where it sits (the code just before it) and which file it is in */
function classify(before, rel, jsx) {
  const near = before.slice(-160);
  if (/\.describe\(\s*$/.test(near) || /description:\s*$/.test(near) && /tools|mcp|agent|skills|plugins/.test(rel)) return "ai";
  if (/(runStructured|systemPrompt|prompt)\s*\(\s*$/.test(near)) return "ai";
  if (/new \w*Error\(\s*$|throw\s+$/.test(near)) return "server-msg";
  if (jsx || /\b(title|data-tip|data-tip-sub|aria-label|placeholder|alt)=\{?\s*$/.test(near) || /\b(toast|tip)\(\s*\{?[^)]{0,40}$/.test(near)) {
    if (/^(?:src\/web|(?:src|private)\/workbenches\/[^/]+\/web)\//.test(rel)) return "ui";
  }
  if (/prompt|agent-prompt|agent-flow|fake-ai|\/ai\.ts$|-ai\.ts$|film-ai|captions-ai|cover-suggest|fieldnotes|\/skills\//.test(rel)) return "ai";
  // words of the spoken language itself (fillers 嗯 呃, number words): follow the video's language, never the UI's
  if (/^src\/core\/(speech|numbers?|cn-|zh)/.test(rel)) return "content";
  if (/^src\/(core\/(styles|themes|captions|visuals|motion\/style|scenes|transitions|progressbar|sound|brand|canvas|safe-area|project)|workbenches\/([^/]+\/)?(manifest|registry|presets|layouts))/.test(rel) || /\/presets\.ts$|\/templates?\//.test(rel)) return "data";
  if (/^src\/core\/(motion|storyboard)\//.test(rel)) return "ai";
  if (/^src\/core\//.test(rel)) return "server-msg";
  if (/^src\/(jianying|server\/(exports|delivery|encode|captions-ass|composition))/.test(rel)) return "file";
  if (/^(?:src\/web|(?:src|private)\/workbenches\/[^/]+\/web)\//.test(rel)) return "ui";
  if (/^src\/(server|mcp|cli|desktop)\//.test(rel) || /^(?:src|private)\/workbenches\/[^/]+\/(backend|server|engine)/.test(rel) || /^src\/workbenches\/[^/]+\/[^/]+\.ts$/.test(rel)) return "server-msg";
  return "other";
}

/** a directory group for the totals */
function group(file) {
  const rel = relative(SRC, file).split("/");
  if (rel[0] === "workbenches") return `workbenches/${rel[1]}${rel[2] === "web" ? "/web" : ""}`;
  if (rel[0] === "web" || rel[0] === "server") return rel.length > 2 ? `${rel[0]}/${rel[1]}` : rel[0];
  return rel[0];
}

const rows = [];
// the pro workbenches live in private/workbenches when the checkout has them
const PRIVATE_MODULES = join(ROOT, "private/workbenches");
for (const file of [...files(SRC), ...(existsSync(PRIVATE_MODULES) ? files(PRIVATE_MODULES) : [])]) {
  const text = readFileSync(file, "utf8");
  if (!CJK.test(text)) continue;
  const rel = relative(ROOT, file);
  const { lits, blank } = scan(text);
  const add = (at, s, jsx) => rows.push({ file: rel, group: group(file), kind: classify(text.slice(Math.max(0, at - 200), at), rel, jsx), text: s.slice(0, 200), chars: (s.match(new RegExp(CJK.source, "g")) ?? []).length });
  for (const l of lits) if (CJK.test(l.text)) add(l.at, l.text, false);
  // JSX text: Chinese runs left in the blanked source, one per line segment between tags / braces
  if (file.endsWith(".tsx")) for (const m of blank.matchAll(/[^<>{}\n]*[\u3400-\u9fff\uf900-\ufaff][^<>{}\n]*/g)) add(m.index, m[0].trim(), true);
}

// --json <file>: every string with its file, group and kind (stdout through a pipe is cut short at exit)
const at = process.argv.indexOf("--json");
if (at > 0) { writeFileSync(process.argv[at + 1] ?? "i18n-strings.json", JSON.stringify(rows, null, 1)); }
const kinds = ["ui", "server-msg", "ai", "data", "file", "content", "other"];
const byGroup = new Map();
for (const r of rows) {
  const g = byGroup.get(r.group) ?? Object.fromEntries(kinds.map((k) => [k, 0]));
  g[r.kind] += 1; byGroup.set(r.group, g);
}
const total = Object.fromEntries(kinds.map((k) => [k, rows.filter((r) => r.kind === k).length]));
const unique = new Set(rows.map((r) => r.text)).size;
console.log(`含中文的字符串 ${rows.length} 处（去重后 ${unique} 条），中文字 ${rows.reduce((n, r) => n + r.chars, 0)} 个`);
console.log(`按类：${kinds.map((k) => `${k} ${total[k]}`).join("，")}`);
console.log(["目录", ...kinds, "合计"].join("\t"));
for (const [g, c] of [...byGroup].sort((a, b) => Object.values(b[1]).reduce((x, y) => x + y) - Object.values(a[1]).reduce((x, y) => x + y))) {
  console.log([g, ...kinds.map((k) => c[k]), kinds.reduce((n, k) => n + c[k], 0)].join("\t"));
}

// by product area (the plan's first question): kinds and paths together
const AREAS = [
  ["AI 看的提示词、工具说明", (r) => r.kind === "ai"],
  ["写进用户文件的（草稿、导出、字幕文件）", (r) => r.kind === "file"],
  ["数据里的名字（场景、转场、风格、模板、工作台）", (r) => r.kind === "data"],
  ["视频语言本身的词（嗯、呃，不翻）", (r) => r.kind === "content"],
  ["体检和导出报告", (r) => /checkup|parity|delivery/.test(r.file)],
  ["AI 对话里应用自己说的话", (r) => /panels\/Chat|change-review|agent-flow|agent\.ts|chat-files/.test(r.file)],
  ["设置", (r) => /Settings|WorkbenchSettings|web\/keys\/|web\/storage\/|\/web\/settings\.tsx$/.test(r.file)],
  ["服务端的出错和进度", (r) => r.kind === "server-msg"],
  ["各工作台界面", (r) => /^(?:src|private)\/workbenches\/[^/]+\/web\//.test(r.file)],
  ["剪辑台界面（编辑页、首页、面板）", (r) => /^src\/web\//.test(r.file)],
  ["其他", () => true],
];
const left = [...rows];
console.log("\n按产品里的地方（从上往下认领，一条只算一处）：");
for (const [name, test] of AREAS) {
  const mine = left.filter(test);
  for (const r of mine) left.splice(left.indexOf(r), 1);
  console.log(`${name}\t${mine.length}`);
}
