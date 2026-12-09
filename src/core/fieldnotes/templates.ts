import type { z } from "zod";
import { BgParams, HudParams, bgHtml, hudHtml } from "./layers.ts";
import { SCENE_CSS, mergeStyles, sceneScript, shell } from "./page.ts";
import * as P from "./params.ts";
import { DARK_SCENES, SCENES, type SceneType } from "./scenes.ts";

/**
 * 「现场手记」 style: the layouts of the FDE 16:9 engine as parameterised graphics (`fn-<layout>`), plus its two
 * generated layers (`fn-bg`, `fn-hud`). Same shape as the registry in core/visuals/templates.ts, so an asset
 * keeps `{ template, params, style: "fieldnotes" }` and is rebuilt from it after an edit or for another size.
 */

export const STYLE_ID = "fieldnotes";

/** Canvas context the registry passes to `build` (core/visuals/html.ts makeCtx): only the size and length are used. */
export interface BuildCtx { W: number; H: number; duration: number }

export interface FieldnotesTemplate {
  id: string;
  name: string;
  hint: string;
  /** scene: a shot a person edits; layer: generated from the project (background, progress bar) */
  group: "scene" | "layer";
  params: z.ZodTypeAny;
  seconds: number;
  build: (params: never, ctx: BuildCtx) => { html: string };
}

const SCHEMAS: Record<SceneType, z.ZodTypeAny> = {
  opener: P.OpenerParams, toc: P.TocParams, chapter: P.ChapterParams, statement: P.StatementParams, quote: P.QuoteParams,
  bullets: P.BulletsParams, flow: P.FlowParams, compare: P.CompareParams, layers: P.LayersParams, chat: P.ChatParams,
  term: P.TermParams, number: P.NumberParams, bars: P.BarsParams, hub: P.HubParams, casefile: P.CasefileParams,
  loop: P.LoopParams, stamp: P.StampParams, timeline: P.TimelineParams, checklist: P.ChecklistParams, end: P.EndParams,
};

const INFO: Record<SceneType, [name: string, hint: string, seconds: number]> = {
  opener: ["开场", "片名、看点标签、漂浮关键词和「建议收藏」", 7],
  toc: ["目录", "全片结构：各部分卡片按旁白依次点亮", 6],
  chapter: ["章节卡", "进入新的一部分：大号编号、标题、进度点", 3],
  statement: ["大字结论", "一两句结论，可高亮几个字，配手绘图标", 5],
  quote: ["金句", "引用一句话，署名", 5],
  bullets: ["要点卡片", "三到五个要点并排出现，可写「要点：说明」", 7],
  flow: ["流程", "几个步骤横向串起来，光点在中间流动", 7],
  compare: ["对比", "左右两栏：旧做法 × / 新做法 ✓", 8],
  layers: ["分层", "立体叠放的几层，可点亮其中一层", 7],
  chat: ["对话", "手机聊天界面 + 右侧放大引用", 6],
  term: ["概念卡", "一个名词：英文、中文、释义和例子", 7],
  number: ["大数字", "一个数字滚动出现，配说明", 5],
  bars: ["柱状图", "几项真实数据比大小，注明来源", 7],
  hub: ["枢纽图", "多个来源汇到中间一处", 7],
  casefile: ["案例档案", "档案袋里的几行事实，可盖章", 8],
  loop: ["循环", "四步首尾相接的循环，光点绕圈", 7],
  stamp: ["印章", "一个词盖章强调，配一句说明", 4],
  timeline: ["时间线", "几个年份或阶段横向排开", 8],
  checklist: ["清单", "剪贴板上逐条打勾", 7],
  end: ["结尾", "自我介绍、要点回顾和关注提示", 8],
};

/** Night-background layouts (text is light); the background layer follows this. */
export const isDarkScene = (template: string) => DARK_SCENES.has(sceneType(template) ?? "");

export const sceneType = (template: string): SceneType | undefined => {
  const t = template.startsWith("fn-") ? template.slice(3) : "";
  return t in SCENES ? (t as SceneType) : undefined;
};

function buildScene(type: SceneType) {
  return (params: never, ctx: BuildCtx) => {
    const v = SCHEMAS[type].parse(params) as P.CommonParams & Record<string, unknown>;
    const fn = SCENES[type] as (v: unknown, x: { dur: number; hold: boolean }) => string;
    const body = `<div class="scene">${mergeStyles(fn(v, { dur: ctx.duration, hold: v.hold }))}</div>`;
    const script = sceneScript({ dur: ctx.duration, hold: v.hold, phase: v.phase, at: v.cam?.at ?? 0, of: v.cam?.of ?? 0 });
    return { html: shell({ size: { width: ctx.W, height: ctx.H }, css: SCENE_CSS, body, script }) };
  };
}

export const FIELDNOTES_TEMPLATES: FieldnotesTemplate[] = [
  ...(Object.keys(SCENES) as SceneType[]).map((type): FieldnotesTemplate => {
    const [name, hint, seconds] = INFO[type];
    return { id: `fn-${type}`, name: `现场手记·${name}`, hint, group: "scene", params: SCHEMAS[type], seconds, build: buildScene(type) };
  }),
  {
    id: "fn-bg", name: "现场手记·背景声纹", hint: "自动生成：纸面/夜色背景、漂移色块、网格颗粒和声纹圆", group: "layer", params: BgParams, seconds: 10,
    build: (params: never, ctx: BuildCtx) => ({ html: bgHtml(BgParams.parse(params), { width: ctx.W, height: ctx.H }) }),
  },
  {
    id: "fn-hud", name: "现场手记·章节进度", hint: "自动生成：栏目名、章节标签和分段进度条", group: "layer", params: HudParams, seconds: 10,
    build: (params: never, ctx: BuildCtx) => ({ html: hudHtml(HudParams.parse(params), { width: ctx.W, height: ctx.H }) }),
  },
];

export const fieldnotesTemplate = (id: string) => FIELDNOTES_TEMPLATES.find((t) => t.id === id);

/** HTML of a 「现场手记」 graphic for a canvas and length (seconds). */
export function buildFieldnotesHtml(template: string, params: unknown, size: { width: number; height: number }, seconds: number): string {
  const t = fieldnotesTemplate(template);
  if (!t) throw new Error(`没有这个现场手记模板：${template}`);
  return t.build(params as never, { W: size.width, H: size.height, duration: seconds }).html;
}

/** Validated params with defaults filled in (throws a readable error). */
export function parseFieldnotesParams(template: string, params: unknown): Record<string, unknown> {
  const t = fieldnotesTemplate(template);
  if (!t) throw new Error(`没有这个现场手记模板：${template}`);
  const r = t.params.safeParse(params);
  if (!r.success) throw new Error(`「${t.name}」参数不对：${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("；")}`);
  return r.data as Record<string, unknown>;
}
