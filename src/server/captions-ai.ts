import { z } from "zod";
import { CAPTION_FONTS, CAPTION_TEMPLATES, followsTemplateFont, langName, LANGUAGES, SCRIPTS } from "../core/captions.ts";
import { projectDuration, type Clip } from "../core/model.ts";
import { timelineFrames } from "./graphics.ts";
import type { Services } from "./services.ts";
import { runStructured } from "./structured.ts";
import { registerTool } from "./tools.ts";
import { placementRule, safeCaptionY } from "../core/safe-area.ts";
import { keptKind } from "./base/tasks/kept.ts";

const CHUNK = 60;

/** the kept task as the Job the callers hand back */
const jobOf = (services: Services, view: { id: string }) => services.jobs.get(view.id)!;
const sec = (us: number) => Math.round(us / 10_000) / 100;

const captionClips = async (services: Services, projectId: string): Promise<Clip[]> =>
  (await services.store.get(projectId)).tracks.filter((t) => t.kind === "caption").flatMap((t) => t.clips).filter((c) => c.text);

async function translateCaptions(services: Services, i: { projectId: string; lang: string; onlyMissing: boolean }, report: (x: number, message?: string) => void) {
  const { projectId, lang, onlyMissing } = i;
  const p = await services.store.get(projectId);
  const all = await captionClips(services, projectId);
  const todo = all.filter((c) => !onlyMissing || !c.translations?.[lang]);
  if (!todo.length) return { translated: 0 };
  let done = 0;
  for (let i = 0; i < todo.length; i += CHUNK) {
    const chunk = todo.slice(i, i + CHUNK);
    report(done / todo.length, `正在翻译 ${done}/${todo.length}`);
    const prompt = [
      `把下面这些短视频口播字幕从${langName(p.settings.sourceLang) === "原文" ? "中文" : langName(p.settings.sourceLang)}翻译成${langName(lang)}（语言代码 ${lang}）。`,
      "要求：口语化、简短，适合做字幕，一行不要太长；保留数字、专有名词和品牌名；不要加解释或引号；每条按 id 对应返回。",
      lang === "ar" ? "阿拉伯语使用现代标准阿拉伯语（MSA）。" : "",
      p.memory.length ? `项目偏好：${p.memory.join("；")}` : "",
      `视频主题：${p.name}`,
      "字幕（JSON）：",
      JSON.stringify(chunk.map((c) => ({ id: c.id, text: c.text }))),
    ].filter(Boolean).join("\n");
    const out = await runStructured(prompt, z.object({ items: z.array(z.object({ id: z.string(), text: z.string() })) }), { usage: { projectDir: services.store.projectDir(projectId), label: "字幕翻译" } });
    const valid = new Set(chunk.map((c) => c.id));
    const items = out.items.filter((x) => valid.has(x.id) && x.text.trim()).map((x) => ({ clipId: x.id, text: x.text.trim() }));
    await services.store.edit(projectId, [{ type: "setCaptionTranslations", lang, items }], { author: "system", label: `字幕翻译（${langName(lang)}）` });
    done += chunk.length;
  }
  return { translated: done };
}

const TRANSLATE = keptKind<{ projectId: string; lang: string; onlyMissing: boolean }>({ key: "captions.translate", kind: "translate", run: (services, ctx) => translateCaptions(services as Services, ctx.input, (x, m) => ctx.report(x, m)) });

/** Translate every caption line into `lang` with the local agent, in chunks, as a background job. */
export function translateCaptionsJob(services: Services, projectId: string, lang: string, onlyMissing = true) {
  return jobOf(services, TRANSLATE.start(services, { topic: projectId, label: `翻译字幕：${langName(lang)}`, input: { projectId, lang, onlyMissing } }));
}

async function pickKeywords(services: Services, i: { projectId: string; quiet?: boolean }, report: (x: number, message?: string) => void) {
  const { projectId, quiet } = i;
  const p = await services.store.get(projectId);
  const all = await captionClips(services, projectId);
  let done = 0;
  for (let i = 0; i < all.length; i += CHUNK) {
    const chunk = all.slice(i, i + CHUNK);
    report(done / Math.max(1, all.length), `正在分析 ${done}/${all.length}`);
    const prompt = [
      "你在给短视频口播字幕标「重点」：观众扫一眼就能抓住的关键信息，会被换色、放大或加底色强调。",
      "为每条字幕挑 0–2 个重点词。优先：数字和数据（3 倍、50%、第一）、结论和结果、对比或转折后的关键词、核心概念和专有名词、金句里最有力的词。",
      "不选：连接词、语气词、代词、泛泛的形容词。大约一半的字幕可以不选；同一个词不要每行都选。",
      "每个重点词必须是该条字幕原文里连续出现的一段文字，长度 1–6 个字。",
      `视频主题：${p.name}${p.memory.length ? `；用户偏好：${p.memory.join("；")}` : ""}`,
      JSON.stringify(chunk.map((c) => ({ id: c.id, text: c.text, now: c.keywords ?? [] }))),
    ].join("\n");
    const out = await runStructured(prompt, z.object({ items: z.array(z.object({ id: z.string(), keywords: z.array(z.string()).max(2) })) }), { usage: { projectDir: services.store.projectDir(projectId), label: "标重点词" } });
    if (quiet && (await services.meta(projectId)).emphasis === "off") return { analyzed: done, stopped: true };
    const valid = new Set(chunk.map((c) => c.id));
    await services.store.edit(projectId, [{ type: "setCaptionKeywords", items: out.items.filter((x) => valid.has(x.id)).map((x) => ({ clipId: x.id, keywords: x.keywords })) }], { author: "system", label: "AI 标记重点词" });
    done += chunk.length;
  }
  return { analyzed: done };
}

const KEYWORDS = keptKind<{ projectId: string; quiet?: boolean }>({ key: "captions.keywords", kind: "keywords", run: (services, ctx) => pickKeywords(services as Services, ctx.input, (x, m) => ctx.report(x, m)) });

/**
 * Let the local agent pick 0–2 emphasis words per caption line (the key points of the content). `quiet` is the
 * automatic background refinement of the default emphasis: it stops if the user turned emphasis off meanwhile.
 */
export function pickKeywordsJob(services: Services, projectId: string, opts: { quiet?: boolean } = {}) {
  return jobOf(services, KEYWORDS.start(services, { topic: projectId, label: opts.quiet ? "AI 优化重点" : "AI 挑选重点词", input: { projectId, ...(opts.quiet ? { quiet: true } : {}) }, ...(opts.quiet ? { quiet: true } : {}) }));
}

export const CaptionAdvice = z.object({
  picks: z.array(z.object({ id: z.string(), reason: z.string() })).min(1).max(3),
  /** bottom edge of the caption block, as a fraction of the frame height */
  position: z.number().min(0.1).max(0.95),
  positionReason: z.string(),
  burnedInSubtitles: z.boolean(),
  keywords: z.boolean(),
});
export type CaptionAdvice = z.infer<typeof CaptionAdvice>;

async function recommendCaptions(services: Services, i: { projectId: string }, report: (x: number, message?: string) => void) {
  const { projectId } = i;
  const p = await services.store.get(projectId);
  const caps = await captionClips(services, projectId);
  if (!caps.length) throw new Error("还没有字幕，先识别文字并生成字幕");
  report(0.1, "正在看画面");
  const total = projectDuration(p) / 1e6;
  const times = [0.15, 0.4, 0.65, 0.88].map((k) => Math.round(total * k * 10) / 10);
  const frames = (await timelineFrames(p, times)).filter((f) => f.data);
  report(0.3, "正在分析内容和画面");
  const sample = caps.map((c) => c.text).join(" ").slice(0, 1400);
  const { width, height } = p.settings;
  const prompt = [
    "你是短视频字幕设计师。根据视频内容和画面，为这条视频推荐最合适的字幕模板，并给出字幕位置。",
    `视频：「${p.name}」，${width}×${height}（${height > width ? "竖屏短视频" : width > height ? "横屏视频" : "方形"}），时长 ${Math.round(total)} 秒，当前模板 ${p.settings.captionTemplate}。`,
    p.memory.length ? `用户偏好：${p.memory.join("；")}` : "",
    `口播文字节选：${sample}`,
    `可选模板（id：名称：特点）：${TEMPLATE_LIST}`,
    "判断依据：内容类型和语气（知识讲解、口播观点、访谈、Vlog、产品种草、娱乐搞笑、情绪故事、电影感）、平台和画幅、画面明暗与杂乱程度（背景亮或杂就选带底条/粗描边的）、用户偏好。",
    `随附 ${frames.length} 张不带字幕的画面截图（时间 ${frames.map((f) => `${f.time}s`).join("、")}）。字幕位置 position 是字幕块底边占画面高度的比例（0.8 表示离底部 20%）：避开人脸、手势、产品和画面里已有的文字；${placementRule({ width, height })}。`,
    "如果画面里已经有烧录的字幕（burnedInSubtitles=true），推荐能盖住它的底条类模板，或把位置移开。keywords 表示这条视频是否值得标重点词。",
    "picks 给 1–3 个模板 id（按推荐程度排序），reason 用一句中文说明为什么适合（不超过 24 个字）；positionReason 一句话说明位置。",
  ].filter(Boolean).join("\n");
  const advice = await runStructured(prompt, CaptionAdvice, { images: frames.map((f) => Buffer.from(f.data, "base64")), usage: { projectDir: services.store.projectDir(projectId), label: "字幕模板建议" } });
  const valid = new Set(CAPTION_TEMPLATES.map((t) => t.id));
  const picks = advice.picks.filter((x) => valid.has(x.id));
  if (!picks.length) throw new Error("AI 没有给出可用的模板");
  return { ...advice, picks, position: safeCaptionY({ width, height }, advice.position) };
}

const RECOMMEND = keptKind<{ projectId: string }>({ key: "captions.recommend", kind: "recommend", run: (services, ctx) => recommendCaptions(services as Services, ctx.input, (x, m) => ctx.report(x, m)) });

/**
 * AI template advice: the local agent reads the transcript and looks at a few frames (without captions), then
 * recommends templates for this video and a caption position that keeps faces and on-screen text clear.
 */
export function recommendCaptionsJob(services: Services, projectId: string) {
  return jobOf(services, RECOMMEND.start(services, { topic: projectId, label: "AI 推荐字幕模板", input: { projectId } }));
}

const ProjectId = z.string();
const TEMPLATE_LIST = CAPTION_TEMPLATES.map((t) => `${t.id}（${t.name}：${t.hint}）`).join("；");
const LANG_LIST = LANGUAGES.map((l) => `${l.code}=${l.name}`).join("，");
const FONT_LIST = CAPTION_FONTS.map((f) => `"${f.family}"（${f.name}）`).join("，");

registerTool({
  name: "get_captions",
  title: "读取字幕",
  description: "List caption lines with ids, timeline times (s), text, keywords and translations, plus the current template and displayed languages.",
  input: z.object({ projectId: ProjectId }),
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    const caps = p.tracks.filter((t) => t.kind === "caption").flatMap((t) => t.clips);
    return { template: p.settings.captionTemplate, lines: p.settings.captionLines, secondScale: p.settings.captionSecondScale ?? 0.62, fonts: { font: p.settings.captionStyle.font, ...p.settings.captionStyle.fonts }, sourceLang: p.settings.sourceLang, captions: caps.map((c) => ({ id: c.id, start: sec(c.start), end: sec(c.start + c.duration), text: c.text, keywords: c.keywords, translations: c.translations })) };
  },
});

registerTool({
  name: "set_caption_template",
  title: "字幕模板",
  description: `Switch the caption template, font and/or which languages are shown (top line first; "src" = original text, or a language code; max 2 lines, e.g. ["src","en"] for bilingual, ["en","de"] for English over German, ["ar"] for Arabic only; secondScale sizes the second line). font is for Chinese lines; fonts gives other writing systems their own (latin covers English, German, French, Vietnamese, Russian…). Choosing a template resets the font to the template's; pass font to override it ("auto" = template font; system fonts only apply when installed). Templates: ${TEMPLATE_LIST}. Fonts: ${FONT_LIST}.`,
  input: z.object({
    projectId: ProjectId, template: z.string().optional(), font: z.string().optional(), lines: z.array(z.string()).max(2).optional(),
    fonts: z.record(z.enum(SCRIPTS), z.string()).optional().describe("a font for other writing systems' lines, e.g. { latin: … } for English and German lines; \"auto\" = the template's"),
    secondScale: z.number().min(0.3).max(1).optional().describe("the second line's size against the first (default 0.62)"),
  }),
  mutates: true,
  handler: async (ctx, i) => {
    const ops = [] as Array<Record<string, unknown>>;
    if (i.template) ops.push({ type: "setCaptionTemplate", id: i.template });
    if (i.font) ops.push({ type: "setCaptionStyle", style: { font: i.font } });
    if (i.fonts) {
      const current = (await ctx.services.store.get(i.projectId)).settings.captionStyle.fonts ?? {};
      const fonts = Object.fromEntries(Object.entries({ ...current, ...i.fonts }).filter(([, f]) => !followsTemplateFont(f)));
      ops.push({ type: "setCaptionStyle", style: { fonts } });
    }
    if (i.lines) ops.push({ type: "updateSettings", patch: { captionLines: i.lines } });
    if (i.secondScale !== undefined) ops.push({ type: "updateSettings", patch: { captionSecondScale: i.secondScale } });
    if (!ops.length) return { message: "没有变化" };
    const r = await ctx.services.store.edit(i.projectId, ops as never, { author: ctx.author, label: "字幕模板与语言", turnId: ctx.turnId });
    return { version: r.project.version };
  },
});

registerTool({
  name: "set_caption_translations",
  title: "写入字幕译文",
  description: `Store your own translations of caption lines (get ids from get_captions). Translate concisely for subtitles. RTL languages (ar, he, fa, ur) are laid out right-to-left automatically. Then call set_caption_template with lines to display them. Languages: ${LANG_LIST}.`,
  input: z.object({ projectId: ProjectId, lang: z.string(), items: z.array(z.object({ clipId: z.string(), text: z.string() })).min(1) }),
  mutates: true,
  handler: async (ctx, i) => {
    const r = await ctx.services.store.edit(i.projectId, [{ type: "setCaptionTranslations", lang: i.lang, items: i.items }], { author: ctx.author, label: `字幕翻译（${langName(i.lang)}）`, turnId: ctx.turnId });
    return { version: r.project.version, translated: i.items.length };
  },
});

registerTool({
  name: "set_caption_keywords",
  title: "设置重点词",
  description: "Mark 0–2 emphasis words per caption line (exact substrings of the caption text); the template colours and enlarges them.",
  input: z.object({ projectId: ProjectId, items: z.array(z.object({ clipId: z.string(), keywords: z.array(z.string()).max(4) })).min(1) }),
  mutates: true,
  handler: async (ctx, i) => {
    const r = await ctx.services.store.edit(i.projectId, [{ type: "setCaptionKeywords", items: i.items }], { author: ctx.author, label: "设置字幕重点词", turnId: ctx.turnId });
    return { version: r.project.version };
  },
});
