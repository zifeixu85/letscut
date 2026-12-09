import { existsSync } from "node:fs";
import { z } from "zod";
import { ruleCardText } from "../../core/brand/rulecard.ts";
import { TOOL_WAIT_MS } from "../services.ts";
import { registerTool } from "../tools.ts";
import { listRuleCards, measureReference, readRuleCard } from "./reference.ts";
import { readProjectFacts, writeProjectFacts } from "./store.ts";
import { requestPath } from "../base/request-path.ts";

/** The AI's side of 参考视频变数字: measure a reference into a rule card, read the card a project follows. */

registerTool({
  name: "measure_reference",
  title: "量参考视频",
  description: "When the user gives a reference video (「照这个感觉做」): measure it into numbers instead of describing it — main colours (hex and share), caption line height and place, colour and outline, shot lengths and opening rhythm, big text and sound hits per minute, loudness, the first frame. Saved as a rule card; use=true makes this project follow it (the editor's AI and 分镜台 read it, the 出片体检 compares loudness). Follow the card's numbers, never 「像这个」. The video is only read. Runs on this Mac, costs nothing, takes seconds.",
  input: z.object({ projectId: z.string(), path: requestPath(z.string().min(1)), name: z.string().max(40).optional(), use: z.boolean().default(true) }),
  handler: async (ctx, i) => {
    if (!existsSync(i.path)) throw new Error("找不到这个参考视频");
    const job = ctx.services.jobs.start(i.projectId, "analyze", "量参考视频", async (report) => {
      const card = await measureReference(i.path, { name: i.name, onProgress: report });
      if (i.use) await writeProjectFacts(ctx.services.store, i.projectId, { ...(await readProjectFacts(ctx.services.store, i.projectId)), ruleCard: card.id });
      return { id: card.id, text: ruleCardText(card), card: { ...card, cuts: { ...card.cuts, lengths: card.cuts.lengths.slice(0, 60) } }, used: i.use };
    });
    return ctx.services.jobs.settle(job.id, TOOL_WAIT_MS);
  },
});

registerTool({
  name: "read_rule_card",
  title: "看规则卡",
  description: "The rule card this project follows (or one by id): the reference video's numbers and the one sentence to follow. Without a card, lists the measured ones to choose from.",
  input: z.object({ projectId: z.string(), id: z.string().optional() }),
  handler: async (ctx, i) => {
    const id = i.id ?? (await readProjectFacts(ctx.services.store, i.projectId)).ruleCard;
    if (!id) return { card: null, cards: await listRuleCards(), next: "这个项目还没有规则卡：用户给了参考视频就用 measure_reference 量。" };
    const card = await readRuleCard(id);
    return { text: ruleCardText(card), card };
  },
});
