import { PRODUCT } from "../../core/product.ts";
import { nanoid } from "nanoid";
import { z } from "zod";
import { readAnchors } from "../../core/canvas/anchors.ts";
import { CANVAS_SECONDS, CanvasDraft, genCardSize, isDraft, nearestSeconds, placeGroup, readCanvas, refProblem, type CanvasItem } from "../../core/canvas/model.ts";
import { editorUrl, registerTool } from "../tools.ts";
import { CanvasGenAsk } from "./ask.ts";

import { quoteAsk } from "./quote.ts";

/**
 * 对话里用画布：看画布上有什么（canvas_get）、放几张文本卡（canvas_add_text）、
 * 准备一次生成（canvas_propose）。AI 不能替用户发：花积分的只在 应用窗口里由用户点，代码视频、文本也照样等用户点发送。
 * 用户说「先多看几种」「在画布上出」时走这里，不走时间线上的生成卡。
 */

const US = 1_000_000;
const ProjectId = z.string().describe("项目 id，如 prj_xxx");
const KIND_NAME: Record<CanvasItem["kind"], string> = { image: "图片", video: "视频", code: "代码视频", text: "文本", audio: "声音" };
const canvasUrl = (pid: string, surface: "app" | "host" = "app") => `${editorUrl(pid, surface)}&view=canvas`;

registerTool({
  name: "canvas_get",
  title: "看画布",
  description: "What is on the project's canvas (画布: the free board where the user tries many versions before putting the good ones in the storyboard or timeline): every card with id, kind (image / video / code = code video / text / audio), its words or file name, where it came from (from = the cards it was made from), which generation group it belongs to, whether it is still being made (pending) or failed (error), where it was used (used: 时间线 / 第 N 镜). Also the project's own assets (本片资产: 人物, 场景, 物品, 风格), pinned ones ride along every generation. Read it before canvas_propose to pick reference cards by id.",
  input: z.object({ projectId: ProjectId }),
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    const canvas = readCanvas(p.canvas);
    const name = (id?: string) => (id ? p.assets.find((a) => a.id === id) : undefined);
    const cards = Object.values(canvas.items).sort((a, b) => a.y - b.y || a.x - b.x).map((c) => {
      const a = name(c.media);
      return {
        id: c.id, kind: KIND_NAME[c.kind],
        ...(c.kind === "text" ? { text: (c.text ?? "").slice(0, 400) } : a ? { file: a.name, ...(a.duration ? { seconds: Math.round(a.duration / US * 10) / 10 } : {}) } : {}),
        ...(c.text && c.kind !== "text" ? { title: c.text.slice(0, 60) } : {}),
        ...(c.from.length ? { from: c.from } : {}), ...(c.group ? { group: c.group } : {}), ...(c.by === "ai" ? { by: "AI 做的" } : {}),
        ...(c.pending ? { pending: true } : {}), ...(c.error ? { error: c.error } : {}), ...(c.used?.length ? { used: c.used } : {}),
        ...(isDraft(c) ? { placeholder: `还没发：${c.draft!.prompt.slice(0, 80)}` } : {}),
      };
    });
    const groups = Object.values(canvas.groups).map((g) => ({ id: g.id, kind: KIND_NAME[g.kind], n: g.n, prompt: g.prompt.slice(0, 200), ...(g.credits ? { credits: g.credits } : {}) }));
    const assets = readAnchors(p).map((a) => ({ id: a.id, kind: a.kind, name: a.name, look: a.look, pictures: a.refAssetIds.length, ...(a.pinned ? { pinned: true } : {}) }));
    return { cards, groups, assets, open: canvasUrl(i.projectId, ctx.surface ?? "app") };
  },
});

registerTool({
  name: "canvas_add_text",
  title: "在画布上放文本卡",
  description: "Put one or more text cards on the canvas (free, one undoable change): ideas, lines of a script, prompts to try. near = a card id: the new cards go right of it, linked to it; otherwise below everything. Text cards can be references for canvas_propose (their words go into the request).",
  input: z.object({
    projectId: ProjectId,
    texts: z.array(z.string().trim().min(1).max(4000)).min(1).max(12),
    near: z.string().optional().describe("a card id to put them next to"),
  }),
  mutates: true,
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    const canvas = readCanvas(p.canvas);
    const near = i.near && canvas.items[i.near] ? [i.near] : [];
    const rects = placeGroup(canvas, near, i.texts.map(() => ({ w: 240, h: 88 })));
    const at = new Date().toISOString();
    const put = i.texts.map((text, k) => ({ id: `cv_${nanoid(8)}`, kind: "text" as const, ...rects[k]!, text, from: near, by: "ai" as const, at }));
    await ctx.services.store.edit(i.projectId, [{ type: "editCanvas", put }], { author: ctx.author, label: `画布：AI 放了 ${put.length} 张文本卡`, ...(ctx.turnId ? { turnId: ctx.turnId } : {}) });
    return { ids: put.map((c) => c.id) };
  },
});

const ProposeInput = CanvasGenAsk.omit({ expectTotal: true }).extend({
  projectId: ProjectId,
  kind: CanvasGenAsk.shape.kind.describe(`image / video (paid in credits, through ${PRODUCT.platform.toolNameEn}) · code = a code video (tokens and this computer only) · text`),
  refs: z.array(z.string()).max(16).default([]).describe("card ids used as references (from canvas_get): pictures, text cards; for a video the first picture is the first frame, the second the last frame"),
  anchors: z.array(z.string()).max(16).default([]).describe("asset ids (本片资产) to keep the same; pinned ones ride along anyway"),
  prompt: z.string().trim().min(1).max(2000).describe("what to make, in the user's language"),
  seconds: z.number().min(1).max(600).optional().describe(`video / code video length: ${CANVAS_SECONDS.join(", ")} seconds (others are moved to the nearest)`),
  note: z.string().max(200).optional().describe("one line for the user: why this way"),
});

registerTool({
  name: "canvas_propose",
  title: "在画布上准备一次生成",
  description: `Prepare one generation on the canvas — it does NOT start it. It puts a placeholder card on the canvas (right of the reference cards, linked to them) holding the kind, prompt, references, count, ratio, seconds and model; when the user clicks it, the generate bar opens filled in with the price on the send key, and the user clicks send themself (paid kinds only inside the ${PRODUCT.name} window). The results land on the placeholder. Several calls put several placeholders. Use it when the user wants to try several versions, says 先多看几种 / 在画布上, or picked cards on the canvas. count 1 or 2. Not for the timeline: there use propose_generation. Do not quote the price in text or ask whether to generate: the send key is the question. After this, tell the user it is ready on the canvas and end the turn; read the results later with canvas_get.`,
  input: ProposeInput,
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    const canvas = readCanvas(p.canvas);
    const missing = i.refs.filter((id) => !canvas.items[id]);
    if (missing.length) throw new Error(`画布上没有这些卡：${missing.join("、")}（先 canvas_get）`);
    const unusable = i.refs.flatMap((id) => { const why = refProblem(i.kind, canvas.items[id]!); return why ? [`${id}：${why}`] : []; });
    const known = new Set(readAnchors(p).map((a) => a.id));
    const strangers = i.anchors.filter((id) => !known.has(id));
    if (strangers.length) throw new Error(`本片资产里没有：${strangers.join("、")}`);
    const { projectId, note, seconds: asked, ...rest } = i;
    const seconds = asked === undefined ? undefined : nearestSeconds(asked);
    const ask = CanvasGenAsk.parse({ ...rest, prompt: i.prompt, ...(seconds ? { seconds } : {}) });
    const quote = await quoteAsk(ctx.services, projectId, ask);
    // a placeholder card the user opens and sends (like TapNow, the card first, the bar next to it)
    const size = genCardSize(ask.kind, ask.aspect);
    const [rect] = placeGroup(canvas, ask.refs, [size]);
    const card: CanvasItem = {
      id: `cv_${nanoid(8)}`, kind: ask.kind, ...rect!, from: ask.refs, by: "ai", at: new Date().toISOString(),
      draft: CanvasDraft.parse({ prompt: ask.prompt, anchors: ask.anchors, count: ask.count, aspect: ask.aspect, seconds: ask.seconds, ...(ask.model ? { model: ask.model } : {}), ...(note ? { note } : {}) }),
    };
    await ctx.services.store.edit(projectId, [{ type: "editCanvas", put: [card] }], { author: ctx.author, label: `画布：AI 准备了一张${KIND_NAME[ask.kind]}占位`, ...(ctx.turnId ? { turnId: ctx.turnId } : {}) });
    return {
      placeholder: card.id,
      ...("total" in quote ? { price: quote.total === 0 ? "只花 token，不花积分" : quote.total === null ? "暂时估不出价" : `${quote.total} 积分` } : { problem: quote.error }),
      ...(unusable.length ? { notUsed: unusable } : {}),
      ...(asked !== undefined && seconds !== asked ? { seconds: `${seconds} 秒（画布只有 ${CANVAS_SECONDS.join("、")} 秒，跟用户说的时候照这个说）` } : {}),
      next: `已在画布上放了一张占位卡：用户点它，生成框打开、价钱在发送键上，自己点发送才开始。没开画布的话请用户打开 ${canvasUrl(projectId, ctx.surface ?? "app")}。不要在文字里报价或问要不要生成。`,
    };
  },
});
