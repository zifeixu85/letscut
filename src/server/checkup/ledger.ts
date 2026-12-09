import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { nanoid } from "nanoid";
import { z } from "zod";
import { AddedRule, BUILT_IN_RULES, lookForRules } from "../../core/checkup/ledger.ts";
import { DATA_ROOT } from "../config.ts";
import { registerTool } from "../tools.ts";
import { writeAtomic } from "../base/json-file.ts";

/** 错题本: rules added after a mistake, kept for every project (or one), next to the app's data. */

const FILE = join(DATA_ROOT, "checkup", "ledger.json");

export async function addedRules(projectId?: string): Promise<AddedRule[]> {
  if (!existsSync(FILE)) return [];
  const all = z.array(AddedRule).parse(JSON.parse(await readFile(FILE, "utf8")));
  return all.filter((r) => !r.projectId || r.projectId === projectId);
}

export async function addRule(input: Omit<AddedRule, "id" | "addedAt">): Promise<AddedRule> {
  const all = existsSync(FILE) ? z.array(AddedRule).parse(JSON.parse(await readFile(FILE, "utf8"))) : [];
  const same = all.find((r) => r.rule === input.rule && r.projectId === input.projectId);
  const rule = AddedRule.parse({ ...same, ...input, avoid: [...new Set([...(same?.avoid ?? []), ...input.avoid])], id: same?.id ?? `L-${nanoid(6)}`, addedAt: new Date().toISOString() });
  await mkdir(join(DATA_ROOT, "checkup"), { recursive: true });
  await writeAtomic(FILE, `${JSON.stringify([...all.filter((r) => r !== same), rule], null, 2)}\n`);
  return rule;
}

registerTool({
  name: "remember_mistake",
  title: "记进错题本",
  description: "When the user points out a mistake (or a check found one) that a rule should prevent from now on: keep it as a rule with its source, so it is checked every time. `avoid` = text that must never be on screen (wrong wording, a banned phrase): check_video then fails on it. A rule no text can show (e.g. a look) is kept too and given to you as a checklist item when you review the contact sheet. Do not add rules the user did not ask for or agree to.",
  input: z.object({
    projectId: z.string(),
    rule: z.string().min(2).max(120).describe("规则，用户的话"),
    source: z.string().min(2).max(400).describe("依据：用户原话（带日期）或体检条目"),
    avoid: z.array(z.string().min(1).max(60)).max(20).default([]),
    everywhere: z.boolean().default(true).describe("false = 只对这个项目"),
  }),
  handler: async (_ctx, i) => {
    const rule = await addRule({ rule: i.rule, source: i.source, avoid: i.avoid, ...(i.everywhere ? {} : { projectId: i.projectId }) });
    return { rule, checked: rule.avoid.length > 0 ? "出片体检会查屏幕上的字" : "没有能自动查的内容：看整片小样时会提醒你逐条看" };
  },
});

registerTool({
  name: "list_rules",
  title: "看错题本",
  description: "The rules every video is checked against: built-in ones (each with the check that fails on it and its source) and ones added after mistakes. lookFor = added rules you have to check by looking.",
  input: z.object({ projectId: z.string() }),
  handler: async (_ctx, i) => {
    const added = await addedRules(i.projectId);
    return { builtIn: BUILT_IN_RULES, added, lookFor: lookForRules(added) };
  },
});
