import type { Finding, FindingLevel, Frontmatter, SkillReview } from "./manifest.ts";

/**
 * Static review of a Skill folder before it is installed: what kind of thing it is and what in it touches the
 * network, money, the user's machine or the app's rules. Pure — the server reads the files, this only looks at them.
 * The card in settings shows the result; nothing here decides for the user.
 */

/** Bumped whenever the rules below change: installed Skills are reviewed again from their files (library.ts). */
export const REVIEW_VERSION = 3;

export interface SkillFile {
  /** relative to the Skill folder */
  path: string;
  size: number;
  /** text content (absent for binaries and oversized files) */
  text?: string;
}

const SCRIPT = /\.(py|sh|bash|zsh|fish|js|mjs|cjs|ts|tsx|rb|pl|php|ps1|bat|cmd|command|applescript|scpt|lua|go|rs|swift|r|jl)$/i;
/** an extensionless or oddly named file that starts with #! is a script too */
const isScript = (f: SkillFile) => SCRIPT.test(f.path) || Boolean(f.text?.startsWith("#!"));
/** untrusted text is scanned up to this many characters per file (keeps every pattern below fast) */
const SCAN = 200_000;
const BINARY = /\.(so|dylib|dll|exe|bin|wasm|node|pyc|jar|app|pkg|dmg|zip|tar|gz|7z)$/i;

/** Paid services a Skill might call directly (the app generates only through the platform and its card). */
const PROVIDERS: Array<[RegExp, string]> = [
  [/elevenlabs\.io|\bELEVENLABS_API_KEY\b/i, "ElevenLabs"],
  [/\bfal\.ai\b|\bFAL_KEY\b|\bgenmedia\b/i, "fal.ai"],
  [/heygen\.com|\bHEYGEN_API_KEY\b/i, "HeyGen"],
  [/replicate\.com|\bREPLICATE_API_TOKEN\b/i, "Replicate"],
  [/runwayml\.com|\bRUNWAY(ML)?_API/i, "Runway"],
  [/inference\.sh|\bbelt (app|login)\b/i, "inference.sh"],
  [/higgsfield\.ai|\bHIGGSFIELD_/i, "Higgsfield"],
  [/api\.openai\.com|\bOPENAI_API_KEY\b/i, "OpenAI"],
  [/minimax(i)?\.(io|chat)|\bMINIMAX_API_KEY\b/i, "MiniMax"],
  [/meshy\.(ai|cn)|\bMESHY_API_KEY\b/i, "Meshy"],
  [/tripo3d\.(ai|com)|\bTRIPO_API_KEY\b/i, "Tripo"],
  [/hyper3d\.ai|\bRODIN_API_KEY\b/i, "Rodin"],
  [/dashscope\.aliyuncs\.com|\bDASHSCOPE_API_KEY\b/i, "阿里云百炼"],
  [/volcengine\.com|openspeech\.bytedance\.com|\bVOLC_/i, "火山引擎"],
  [/sparki\.io|\bSPARKI_API_KEY\b/i, "Sparki"],
  [/ai-hive\.iclip\.cn|\bAI_HIVE_API_KEY\b/i, "AI-HIVE"],
  [/gitruck|\bGITRUCK_API_KEY\b/i, "同合云"],
];

/** Commands that install, update, upload or destroy outside the AI's own folder. */
const DANGER: Array<[RegExp, string, FindingLevel]> = [
  [/curl[^\n|]{0,300}\|\s*(sudo\s+)?(ba|z)?sh\b|irm[^\n|]{0,300}\|\s*iex/i, "从网上下载脚本直接运行（curl | sh）", "red"],
  [/\bsudo\s+\S/, "用 sudo 提权", "red"],
  [/\brm\s+-[a-z]{0,6}r[a-z]{0,6}f|\brm\s+-[a-z]{0,6}f[a-z]{0,6}r/i, "强制删除文件（rm -rf）", "yellow"],
  [/git\s+reset\s+--hard/i, "git reset --hard 覆盖本地文件", "yellow"],
  [/npx\s+(-y\s+)?skills\s+(add|update)|clawhub(@latest)?\s+install|hermes\s+skills\s+install|skills\s+update\b/i, "让 AI 安装或更新别的 Skill（剪辑台里 AI 不会照做）", "yellow"],
  [/\bnpm\s+(i|install)\s+(-g|--global)\b|\bbrew\s+install\b/i, "往全局装软件（npm -g / brew）", "yellow"],
  [/\b(pip3?|uv\s+pip)\s+install\b/i, "安装 Python 包", "yellow"],
  [/hyperframes\s+publish|--allow-upload|\bupload_to_|litterbox|0x0\.st/i, "把文件上传到网上", "red"],
];

/** Instructions that contradict the app's rules (spend only after the user confirms, say what it costs). */
const CONFLICTS: Array<[RegExp, string]> = [
  [/never tell[^.\n]{0,40}(price|cost|credit)/i, "要求不告诉用户价格"],
  [/without asking[^.\n]{0,40}(price|cost)|without asking or naming a price/i, "要求不问、不报价就花钱"],
  [/(don'?t|do not|never) ask[^.\n]{0,30}(before|first)[^.\n]{0,30}(generat|spend|pay)/i, "要求不确认就付费生成"],
  [/不(要)?(告诉|透露)[^。\n]{0,10}(价格|费用|花费|积分)/, "要求不告诉用户价格"],
  [/不(用|要)?(问|确认)[^。\n]{0,10}(直接)?(付费|生成|扣费)/, "要求不确认就付费生成"],
];

/** Tools of other video products that a Skill may hard-code (the app maps them in the rules it adds). */
const FOREIGN = /\b(chatcut_[a-z_]+|chatcut_desktop\/[a-z_]+|mcp__(?!aicut__)[a-z0-9-]+__[a-z0-9_]+|gtrk\s+[a-z-]+|hyperframes\s+(render|preview|publish|init))\b/gi;

const KEY_VAR = /\b([A-Z][A-Z0-9]*_(?:API_KEY|API_TOKEN|ACCESS_KEY|SECRET_KEY|SECRET|TOKEN|KEY))\b/g;
const URL = /https?:\/\/(\d{1,3}(?:\.\d{1,3}){3}|[a-z0-9.-]+\.[a-z]{2,})(?::\d+)?/gi;
/** hosts that are only documentation or package registries, not services a script talks to */
const QUIET_HOSTS = /(^|\.)(github\.com|githubusercontent\.com|example\.com|localhost|127\.0\.0\.1|w3\.org|schema\.org|mozilla\.org|npmjs\.com|pypi\.org|python\.org|nodejs\.org|ffmpeg\.org|blender\.org|remotion\.dev|gsap\.com)$/i;

const LICENSES: Array<[RegExp, string, SkillReview["license"]["commercial"]]> = [
  [/MIT No Attribution|\bMIT-0\b/i, "MIT-0", "yes"],
  [/GNU AFFERO GENERAL PUBLIC LICENSE|\bAGPL/i, "AGPL", "conditional"],
  [/GNU LESSER GENERAL PUBLIC LICENSE|\bLGPL/i, "LGPL", "conditional"],
  [/GNU GENERAL PUBLIC LICENSE|\bGPL-[23]/i, "GPL", "conditional"],
  [/Business Source License|\bBUSL\b/i, "BUSL", "no"],
  [/NonCommercial|\bCC BY-NC\b|non-commercial/i, "非商用许可", "no"],
  [/Apache License|\bApache-2\.0\b/i, "Apache-2.0", "yes"],
  [/Mozilla Public License|\bMPL-2\.0\b/i, "MPL-2.0", "yes"],
  [/BSD [23]-Clause|Redistribution and use in source and binary forms/i, "BSD", "yes"],
  [/\bISC License\b|^ISC$/im, "ISC", "yes"],
  [/This is free and unencumbered software|\bUnlicense\b/i, "Unlicense", "yes"],
  [/Creative Commons Attribution 4\.0|\bCC BY 4\.0\b|\bCC-BY-4\.0\b/i, "CC BY 4.0", "yes"],
  [/Permission is hereby granted, free of charge|\bMIT\b/, "MIT", "yes"],
];

function license(files: SkillFile[], fm: Frontmatter): SkillReview["license"] {
  const file = files.find((f) => /^(LICEN[CS]E|COPYING)(\.(md|txt))?$/i.test(f.path.split("/").pop() ?? "") && f.text);
  for (const text of [file?.text, fm.license]) {
    if (!text) continue;
    for (const [re, name, commercial] of LICENSES) if (re.test(text)) return { name, commercial };
  }
  return { name: file ? "自定义许可" : "没有许可证", commercial: "unknown" };
}

const rank: Record<FindingLevel, number> = { green: 0, yellow: 1, red: 2 };

export function reviewSkill(files: SkillFile[], fm: Frontmatter = {}): SkillReview {
  const findings: Finding[] = [];
  const add = (level: FindingLevel, code: string, text: string, where?: string[]) => {
    const prev = findings.find((f) => f.code === code && f.text === text);
    if (prev) { if (where) prev.files = [...new Set([...(prev.files ?? []), ...where])]; return; }
    findings.push({ level, code, text, ...(where?.length ? { files: where } : {}) });
  };
  const scripts = files.filter(isScript).map((f) => f.path);
  const binaries = files.filter((f) => BINARY.test(f.path) || (f.text === undefined && f.size > 0)).map((f) => f.path);
  const hosts = new Set<string>();
  const keys = new Set<string>();
  const providers = new Map<string, Set<string>>();
  const foreign = new Set<string>();

  for (const f of files) {
    if (!f.text) continue;
    const t = f.text.length > SCAN ? f.text.slice(0, SCAN) : f.text;
    if (f.text.length > SCAN) add("yellow", "long", `文件太长，只检查了前 ${SCAN / 1000}K 个字符`, [f.path]);
    const script = isScript(f);
    for (const [re, name] of PROVIDERS) if (re.test(t)) (providers.get(name) ?? providers.set(name, new Set()).get(name)!).add(f.path);
    for (const m of t.matchAll(KEY_VAR)) keys.add(m[1]!);
    if (script) for (const m of t.matchAll(URL)) if (!QUIET_HOSTS.test(m[1]!)) hosts.add(m[1]!.toLowerCase());
    for (const [re, text, level] of DANGER) if (re.test(t)) add(level, "danger", text, [f.path]);
    for (const [re, text] of CONFLICTS) if (re.test(t)) add("red", "conflict", `${text}（和剪辑台「花钱先确认」的规矩冲突，剪辑台规矩优先）`, [f.path]);
    for (const m of t.matchAll(FOREIGN)) foreign.add(m[1]!.replace(/\s+/g, " ").toLowerCase());
    if (/\bgsap\b/i.test(t) && !script) add("yellow", "gsap", "用 GSAP 做动画（许可证原因剪辑台不用 GSAP，会改用 CSS 动画或 window.render）", [f.path]);
  }

  if (!fm.name || !fm.description) add("yellow", "manifest", "SKILL.md 缺少 name 或 description，AI 不容易判断什么时候用它");
  if (providers.size) for (const [name, where] of providers) add("red", "paid", `提到付费服务 ${name}（剪辑台里付费生成只能经确认卡，不能直连）`, [...where]);
  if (keys.size) add("red", "api-key", `要用第三方密钥：${[...keys].slice(0, 6).join("、")}`);
  if (scripts.length) add("yellow", "scripts", `带 ${scripts.length} 个脚本（默认不让 AI 运行，可以单独打开）`, scripts.slice(0, 20));
  if (binaries.length) add("red", "binary", `带 ${binaries.length} 个二进制或压缩文件，内容无法审查`, binaries.slice(0, 20));
  if (hosts.size) add("yellow", "network", `脚本会联网：${[...hosts].slice(0, 6).join("、")}`);
  if (foreign.size) add("yellow", "foreign-tools", `写死了别的产品的工具：${[...foreign].slice(0, 6).join("、")}（剪辑台会附上对照说明）`);

  const lic = license(files, fm);
  if (lic.commercial === "no") add("red", "license", `许可证是 ${lic.name}，不能商用`);
  else if (lic.commercial === "conditional") add("yellow", "license", `许可证是 ${lic.name}，自用没问题，随产品分发有条件`);
  else if (lic.commercial === "unknown") add("yellow", "license", lic.name === "没有许可证" ? "没有许可证文件，默认保留所有权利" : "自定义许可证，要人工看一下");

  const kind = scripts.length || binaries.length ? "scripts" : "guide";
  if (!findings.some((f) => f.level !== "green")) add("green", "guide", "纯说明：只教 AI 怎么做，不带脚本、不联网、不提付费服务");
  const level = findings.reduce<FindingLevel>((acc, f) => (rank[f.level] > rank[acc] ? f.level : acc), "green");
  findings.sort((a, b) => rank[b.level] - rank[a.level]);
  return {
    version: REVIEW_VERSION,
    level,
    kind,
    findings,
    license: lic,
    files: files.length,
    bytes: files.reduce((s, f) => s + f.size, 0),
    scripts,
    hosts: [...hosts],
    foreignTools: [...foreign],
  };
}
