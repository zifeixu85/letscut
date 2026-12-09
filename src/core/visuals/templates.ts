import type { z } from "zod";
import type { AssetVisual } from "../model.ts";
import { ChapterParams, EmphasisParams, ListParams, LowerThirdParams, TitleParams, chapterCard, emphasisCard, listCard, lowerThird, titleCard } from "./cards.ts";
import { CHART_BUILDERS, ChartParams, notShares, type ChartKind } from "./charts.ts";
import { makeCtx } from "./html.ts";
import type { Size } from "./layout.ts";
import { themeById } from "./themes.ts";

/**
 * Registry of parameterised graphics. An asset keeps `{ template, params, style }` so it can be rebuilt for
 * any output size, restyled, or edited later; the HTML is a pure function of those and the canvas.
 */

export interface TemplateInfo {
  id: string;
  name: string;
  /** what it is good for, shown on hover */
  hint: string;
  group: "chart" | "card";
  params: z.ZodTypeAny;
  /** default seconds on screen */
  seconds: number;
  build: (params: never, ctx: ReturnType<typeof makeCtx>) => { html: string };
}

const chart = (id: ChartKind, name: string, hint: string, seconds: number): TemplateInfo => ({ id, name, hint, group: "chart", params: ChartParams, seconds, build: CHART_BUILDERS[id] as TemplateInfo["build"] });

export const TEMPLATES: TemplateInfo[] = [
  chart("counter", "大数字", "一个关键数字滚动出现：用户量、金额、百分比", 4.5),
  chart("bar", "柱状图", "几项数据比大小：各渠道、各年份、各产品", 5.5),
  chart("line", "折线图", "随时间的变化趋势：增长、下降、波动", 5.5),
  chart("donut", "环形图", "占比：百分之多少、几成、份额构成", 5),
  chart("compare", "前后对比", "两三个数字对照：从 A 到 B、提升几倍", 5),
  chart("timeline", "时间线", "几个年份或阶段依次出现：发展历程、步骤", 6),
  { id: "title", name: "标题卡", hint: "片头大标题、主题句", group: "card", params: TitleParams, seconds: 3.5, build: titleCard as TemplateInfo["build"] },
  { id: "lowerthird", name: "人名条", hint: "人物姓名与身份，出现在下方一侧", group: "card", params: LowerThirdParams, seconds: 4, build: lowerThird as TemplateInfo["build"] },
  { id: "chapter", name: "章节卡", hint: "进入新段落：编号 + 小标题", group: "card", params: ChapterParams, seconds: 3, build: chapterCard as TemplateInfo["build"] },
  { id: "emphasis", name: "重点金句", hint: "把一句关键话放大强调，可高亮几个字", group: "card", params: EmphasisParams, seconds: 3.5, build: emphasisCard as TemplateInfo["build"] },
  { id: "list", name: "要点列表", hint: "第一、第二、第三：要点逐条出现", group: "card", params: ListParams, seconds: 6, build: listCard as TemplateInfo["build"] },
];

export const templateInfo = (id: string) => TEMPLATES.find((t) => t.id === id);

/** Validate params for a template (throws a readable error). */
export function parseVisualParams(template: string, params: unknown): Record<string, unknown> {
  const t = templateInfo(template);
  if (!t) throw new Error(`没有这个图形模板：${template}（可用：${TEMPLATES.map((x) => x.id).join("、")}）`);
  const r = t.params.safeParse(params);
  if (!r.success) throw new Error(`「${t.name}」参数不对：${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("；")}`);
  return r.data as Record<string, unknown>;
}

/**
 * The spec as it should be drawn, with the reason when it was changed: percentages that do not add up to about
 * 100 (a multiple-choice question) are compared with bars, not stacked in a ring.
 */
export function honestSpec(v: AssetVisual): { spec: AssetVisual; note?: string } {
  if (v.template === "donut") {
    const r = ChartParams.safeParse(v.params);
    if (r.success && notShares(r.data)) {
      const sum = r.data.items.reduce((s, i) => s + i.value, 0);
      return { spec: { ...v, template: "bar" }, note: `这几个百分比加起来是 ${Math.round(sum)}%，不是占比，改用柱状图` };
    }
  }
  return { spec: v };
}

/** HTML of a parameterised graphic for a canvas size and duration (seconds). */
export function buildVisualHtml(v: AssetVisual, size: Size, seconds: number): string {
  const t = templateInfo(v.template);
  if (!t) throw new Error(`没有这个图形模板：${v.template}`);
  const ctx = makeCtx(size, seconds, themeById(v.style));
  return t.build(t.params.parse(v.params) as never, ctx).html;
}

/** One-line description of a graphic for lists and hover titles. */
export function visualLabel(v: AssetVisual): string {
  const t = templateInfo(v.template);
  const p = v.params as { title?: string; text?: string; name?: string; items?: Array<{ label: string; value: number }> };
  const what = p.title || p.text || p.name || p.items?.map((i) => i.label).join("、") || "";
  return `${t?.name ?? v.template}${what ? `：${what}` : ""}`;
}
