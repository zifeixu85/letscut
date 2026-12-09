import { z } from "zod";
import { PRODUCT } from "../core/product.ts";
import { costOf, paidUsd, spendName, unsureOf } from "../core/usage-cost.ts";
import { registerTool } from "./tools.ts";
import { usageSummary, type UsageSummary } from "./usage.ts";

/** A video's ledger as the AI reads it: the same figures as the inspector's 「AI 消耗」. */
function report(project: string, u: UsageSummary) {
  const cost = costOf(u.spend, paidUsd(u));
  const maybeCharged = unsureOf(u.spend);
  const a = u.agent;
  return {
    project,
    since: u.since,
    apiUsd: cost.apiUsd,
    credits: cost.credits,
    billedYuan: cost.yuan,
    ...(maybeCharged ? { maybeCharged } : {}),
    spend: u.spend.map((l) => {
      const { credits, yuan } = costOf([l]);
      return { service: spendName(l), count: l.count, ...(l.seconds ? { seconds: l.seconds } : {}), credits, yuan };
    }),
    tokens: { total: a.input + a.output, input: a.input, cached: a.cached, output: a.output, turns: a.turns, models: a.models },
  };
}

registerTool({
  name: "get_project_cost",
  title: "查看花费",
  description: `这条视频到现在的成本，读它自己的账本。回答「这条视频花了多少」时用它，不要自己估算：API 费用和积分分开报，不要相加，也不要换算成元。apiUsd 是用户用自己的 Key 真正付给在线服务的美元，通常是 0。本机 Codex、Claude Code 走用户自己的订阅，它们的 token 在 tokens 里，不是钱，不要换算成金额。credits 是积分总数：${PRODUCT.platform.nameZh}扣的积分，加上直接按元付的部分（1 元 = 10 积分）。billedYuan 是其中直接按元付的部分，只作明细。maybeCharged 是总数里服务没有确认的部分（请求超时）：要说出来，并说以平台账单为准。spend 是每个服务和模型的次数、秒数、积分和其中按元付的部分。tokens 按模型列，单独说。since 是账本开始的时间。一批共用的花费（比如给混剪台素材打标签）记在这一批里，不在这里。`,
  input: z.object({ projectId: z.string().describe("项目 id，如 prj_xxx") }),
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    return report(p.name, await usageSummary(ctx.services.store.projectDir(i.projectId)));
  },
});
