/**
 * A video Skill as the app keeps it: a SKILL.md folder (templates, references, maybe scripts) installed by the user
 * into the app's own library (src/server/skills/library.ts). Pure helpers shared by the server, the settings page
 * and the tests.
 */

/** Where an installed Skill came from, pinned so an update is a visible change. */
export interface SkillSource {
  kind: "github" | "folder";
  /** GitHub page of the Skill's folder, or the local folder it was copied from */
  url: string;
  /** the commit it was taken from (GitHub only) */
  commit?: string;
}

/** One Skill in the library index (`skills/index.json`). */
export interface SkillEntry {
  id: string;
  name: string;
  description: string;
  source: SkillSource;
  installedAt: string;
  /** the AI sees it only when on; third-party Skills arrive off until the user has read the review */
  enabled: boolean;
  /** may the AI run the scripts it ships (off by default) */
  scripts: boolean;
  /** sha256 over every file, taken at install; a mismatch later turns the Skill off */
  hash: string;
  review: SkillReview;
  /** set when the files changed on disk after install */
  tampered?: boolean;
  /** when the AI may use it once on: see SkillMode (unset = "named") */
  mode?: SkillMode;
}

/**
 * 点名才用 ("named"): the built-in chat reads it only in a turn whose message @-names it (read_skill refuses
 * otherwise). 自动用 ("auto"): the AI may pick it whenever the work matches. Skills used without asking
 * changed things the user could not see, so new ones are named-only.
 */
export type SkillMode = "named" | "auto";
export const skillMode = (s: Pick<SkillEntry, "mode">): SkillMode => s.mode ?? "named";

export type FindingLevel = "red" | "yellow" | "green";

export interface Finding {
  level: FindingLevel;
  /** stable id for the UI and tests, e.g. "api-key" */
  code: string;
  /** one sentence for the user */
  text: string;
  /** files it was seen in (relative) */
  files?: string[];
}

export interface SkillReview {
  /** which review rules produced it (REVIEW_VERSION in review.ts) */
  version?: number;
  level: FindingLevel;
  /** 纯说明 / 带脚本 */
  kind: "guide" | "scripts";
  findings: Finding[];
  license: { name: string; commercial: "yes" | "conditional" | "no" | "unknown" };
  files: number;
  bytes: number;
  scripts: string[];
  /** hosts the scripts reach */
  hosts: string[];
  /** other products' tool names the text calls (e.g. chatcut_*) */
  foreignTools: string[];
}

/** The SKILL.md header (YAML front matter); only the plain fields a Skill needs. */
export interface Frontmatter {
  name?: string;
  description?: string;
  license?: string;
  [key: string]: string | undefined;
}

const unquote = (v: string) => {
  const t = v.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1).replace(/\\"/g, '"').replace(/''/g, "'");
  return t;
};

/**
 * Split SKILL.md into its front matter and body. Handles `key: value`, quoted values, folded (`>`) and literal (`|`)
 * blocks and plain values continued on indented lines; nested maps (metadata:) are skipped.
 */
export function parseSkillMd(text: string): { data: Frontmatter; body: string } {
  const src = text.replace(/^﻿/, "").replace(/\r\n/g, "\n");
  const m = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(src);
  if (!m) return { data: {}, body: src };
  const data: Frontmatter = {};
  const lines = m[1]!.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z0-9_-]+):(.*)$/.exec(lines[i]!);
    if (!kv) continue;
    const key = kv[1]!;
    const rest = kv[2]!.trim();
    const block: string[] = [];
    while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]!) || lines[i + 1] === "")) block.push(lines[++i]!);
    if (rest === ">" || rest === ">-" || rest === "|" || rest === "|-") {
      const body = block.map((l) => l.trim());
      data[key] = rest.startsWith(">") ? body.filter(Boolean).join(" ") : body.join("\n").trim();
    } else if (rest === "") {
      // a nested map (metadata:) or an empty value: not a plain field
      if (!block.some((l) => /^\s+[A-Za-z0-9_-]+:/.test(l))) data[key] = block.map((l) => l.trim()).filter(Boolean).join(" ") || undefined;
    } else {
      data[key] = unquote([rest, ...block.map((l) => l.trim()).filter(Boolean)].join(" "));
    }
  }
  return { data, body: src.slice(m[0].length) };
}

/** A path inside a Skill folder: relative, forward slashes, no `..`, nothing hidden at the top that isn't a dotfile. */
export function safeRelPath(p: string): string | null {
  if (!p || p.includes("\\") || p.includes("\0") || p.startsWith("/") || /^[A-Za-z]:/.test(p)) return null;
  const parts = p.split("/").filter((x) => x !== "" && x !== ".");
  if (!parts.length || parts.some((x) => x === "..")) return null;
  return parts.join("/");
}

/** Library id: the Skill's name as a slug, unique against `taken`. */
export function skillId(name: string, taken: Iterable<string> = []): string {
  const base = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "skill";
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
}

/**
 * A Skill's name or description as it may appear in what the AI reads every turn: one line, no brackets that look
 * like the app's own rule headers, capped (they come from untrusted SKILL.md text).
 */
export function cleanLine(s: string | undefined, max: number): string {
  return (s ?? "").replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/[［］【】〔〕「」]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/** Install limits: a Skill is a few text files, not a repository. */
export const LIMITS = { files: 500, bytes: 20 * 1024 * 1024, fileBytes: 5 * 1024 * 1024 } as const;
