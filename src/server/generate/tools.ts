import { z } from "zod";
import { PRODUCT } from "../../core/product.ts";
import { describeParams } from "../../core/generate/models.ts";
import { activeTakes, checkSpend, clipsShowing, groupItems, pendingItems, pendingTotal, planStatus, spentOn, type GenItem, type GenPlan } from "../../core/generate/plan.ts";
import { alternatives, type Advice, type Offer } from "../../core/generate/recommend.ts";
import { readSettings, TOOL_WAIT_MS } from "../services.ts";
import { editorUrl, registerTool, type ToolContext } from "../tools.ts";
import { useTake } from "./approve.ts";
import { centerFor } from "./center.ts";
import { spentToday } from "./client.ts";
import { versionOf } from "./groups.ts";
import { card, propose, ProposeInput, ProposeItem, type Proposed } from "./propose.ts";
import { rerollItem, RerollMode } from "./reroll.ts";
import { voiceForAi } from "./voice-card.ts";

/**
 * The AI's generation tools. None of them spends: propose_generation (and the old generate_video / generate_image,
 * now one-item cards) puts a card in front of the user, and only the user's click on it — a page endpoint, not a
 * tool — starts the platform. wait_generation reads what happened.
 */

const yuan = (credits: number) => `≈${(credits / 10).toFixed(2)} 元`;

/** What the AI needs to know about a card (no top-level credits/assetId: costs are recorded by the runner). */
export function planForAi(plan: GenPlan) {
  return {
    planId: plan.id, status: planStatus(plan), title: plan.title, waiting: pendingTotal(plan), spent: spentOn(plan),
    items: plan.items.map((i) => ({
      id: i.id, label: i.label, kind: i.kind, model: i.model, params: i.kind === "voice" ? (i.voice ? voiceForAi(i.voice) : "") : describeParams(i.kind, i.params, i.music), creditsEach: i.credits, takes: i.takes, status: i.status,
      ...(i.voice ? { text: i.voice.text } : {}),
      ...(i.notes ? { notes: i.notes } : {}), ...(i.estimateError ? { estimateError: i.estimateError } : {}),
      ...(i.replace ? { replaces: i.replace.takeId ? "第一版已换进片段" : i.replace.skipped ?? "第一版好了会换进片段（片段没被改过的话）" } : {}),
      versions: i.results.map((t) => ({ n: t.n, status: t.status, ...(t.assetId ? { assetId: t.assetId } : {}), credits: t.billed ?? t.credits, ...(t.error ? { error: t.error } : {}) })),
    })),
  };
}

/** Why the item's model (or, when the AI named another, the recommended one first), and one or two others with prices. */
function advised(item: GenItem, advice: Advice | undefined) {
  const pick = advice?.pick;
  const kind = item.kind;
  if (!pick || item.status !== "pending" || kind === "voice") return {};
  const same = (o: Offer) => o.model === item.model && (item.kind !== "video" || o.tier === (item.stage ?? "draft"));
  const others = [...(same(pick) ? [] : [{ ...pick, why: `推荐：${pick.why}` }]), ...alternatives(advice!)].filter((o) => !same(o)).map((o) => ({
    model: o.model, name: o.name, params: describeParams(kind, o.params), creditsEach: o.credits, why: o.avoid ?? o.why,
  }));
  return { ...(same(pick) ? { why: pick.why } : {}), ...(others.length ? { others } : {}) };
}

async function proposedForAi(ctx: ToolContext, r: Proposed) {
  const plan = r.plan;
  const total = pendingTotal(plan);
  const s = await readSettings();
  const limit = checkSpend(total, { perCard: s.generationMaxPerCall, perDay: s.generationMaxPerDay, spentToday: await spentToday() });
  const unpriced = plan.items.filter((i) => i.status === "pending" && i.credits === null);
  const next = r.auto
    ? `用户在卡上给过这段对话的授权，已自动确认，正在生成（${plan.approvals.at(-1)?.total ?? 0} 积分）。需要结果时调用 wait_generation。`
    : r.shown
      ? `确认卡已出在编辑器右下角的「AI 生成」里，对话里也有一行（${total} 积分，${yuan(total)}）。不要在文字里再报价或问要不要生成，卡片就是确认。逐步确认模式：结束这一轮，用户在卡上确认后会自动发消息给你，再用 wait_generation 取结果。自由探索模式：不要停，先做不花钱的部分，需要这些素材时调用 wait_generation。`
      : `确认卡在编辑器里等用户确认（${total} 积分，${yuan(total)}）：请用户打开 ${editorUrl(plan.projectId, ctx.surface ?? "host")}，在右下角的「AI 生成」里点确认，然后调用 wait_generation。不要自己替用户确认。`;
  const base = planForAi(plan);
  return {
    ...base, items: base.items.map((i, k) => ({ ...i, ...advised(plan.items[k]!, r.advice[i.id]) })), shown: r.shown, merged: r.merged || undefined, total, yuan: yuan(total),
    ...(limit.ok ? {} : { blocked: limit.message }),
    ...(unpriced.length ? { warning: `${unpriced.map((i) => `「${i.label}」`).join("、")}估不出价格（${unpriced[0]!.estimateError ?? "平台没回应"}），用户没法确认：换模型或参数再提议` } : {}),
    ...(r.autoError ? { warning: `授权没能自动确认：${r.autoError}` } : {}),
    next,
  };
}

const ProjectId = z.string().describe("项目 id，如 prj_xxx");

registerTool({
  name: "propose_generation",
  title: "出生成确认卡",
  description: `The only way to make AI video, pictures or music through ${PRODUCT.platform.toolNameEn} (paid in credits, 1 元 = 10 积分). Music (kind music) is real generated music from the platform's music model (Suno): when the user asks for Suno, for AI-generated music or a tune in some style, put it on a card here; never answer that Suno is not connected or tell them to make it on a website themselves. A piece is instrumental unless it has lyrics; a song that sings (an MV, a theme song) sings the words in music.lyrics. No lyrics, no voice: humming too is written as lyrics (「嗯——」, 「啦啦啦」). Put EVERY item this request needs on one card: what it is for (label), kind, prompt, and optionally model / seconds / ratio / sound / first_frame / last_frame / references / takes / at. When you name no model the server recommends one (stage draft = a cheap model to judge framing and motion, final = the model for the finished video; set use so the user's record of kept versions counts) and says why, with one or two others; it fits the parameters to the model and prices each item. The user can switch models, or the whole card between draft and final, on the card. Nothing is spent here: the card appears under your reply (or, in a host app, in the editor) and only the user's click on it starts generation — you cannot approve it. Do not quote prices or ask "要不要生成" in text: the card is the question. 逐步确认: end your turn after proposing; the app sends you a message when the user confirms. 自由探索: keep doing the free work and call wait_generation when you need the results. Calling it again in the same turn adds to the same waiting card. Prompts: subject + action + setting + camera move + light/colour + texture, and no text in videos (captions and cards write the words). Cheaper: pictures first (about 1 credit each) to pick a look, then the chosen one as first_frame of a video; drafts before finals. Music (kind music, when list_generation_models offers it): prompt = style and mood (for a song also the voice: female / male lead, the language), music {duration, lyrics, instrumental, bpm, key, avoid, title}, place {start, end, volume, ending}; one request returns two pieces for one price. Lyrics: only words the user gave and may use, or your own original words; when the user names an existing song, never copy its lyrics: say in one sentence that its words are someone else's, then write original words in its style or ask for words they have the right to use. Write them the way the model sings them: section tags on their own lines ([Intro], [Verse], [Pre-Chorus], [Chorus], [Bridge], [Outro]), only words and tags (style goes in the prompt); short singable lines — Chinese 5–12 characters a line, everyday words, line ends that rhyme, numbers and English written as they are sung, no long clauses; a chorus that comes back the same. Fit the length to the duration, about 3–5 seconds a sung line plus the instrumental parts: 60 s ≈ one verse and one chorus (8–12 lines), 120 s ≈ verse–chorus twice, 180 s adds a bridge. Where it goes: in a film with narration or a talking head, say before the card that a sung piece clashes with the speech and suggest instrumental music or only the parts without speech; put it under the speech only when the user wants that (it is turned down like any music there). In a film without speech (an MV) the song is the sound: it is placed at full volume over the whole film or where the user said. Stills (first_frame, last_frame, references) must be timeline times, the project's image assets or pictures attached in the chat; the user sees every one on the card.`,
  input: ProposeInput,
  handler: async (ctx, i) => proposedForAi(ctx, await propose(centerFor(ctx.services), ctx, i)),
});

registerTool({
  name: "wait_generation",
  title: "等生成结果",
  description: "Wait for a generation card: until the user has decided every item and every approved version is finished, or `timeout` seconds. Returns each item's versions (assetId when done). status pending/partial = the user has not confirmed (yet); declined = the user chose not to generate: finish with existing footage or motion graphics and do not propose the same again.",
  input: z.object({ projectId: ProjectId, planId: z.string(), timeout: z.number().min(0).max(TOOL_WAIT_MS / 1000).default(600) }),
  handler: async (ctx, i) => {
    const c = centerFor(ctx.services);
    // back as soon as nothing is being made and the user has decided something: after 「先试 1 条」 the AI gets
    // the trial while the rest still waits for the user, instead of blocking its turn on that decision
    const settled = (p: GenPlan) => activeTakes(p).length === 0 && (pendingItems(p).length === 0 || p.approvals.length > 0);
    const plan = await c.waitFor(i.projectId, i.planId, settled, i.timeout * 1000);
    const status = planStatus(plan);
    const takes = plan.items.flatMap((it) => it.results);
    const failed = takes.filter((t) => t.status === "failed").length;
    const made = takes.filter((t) => t.status === "done").length;
    const next = status === "pending" ? "用户还没在卡上确认。逐步确认：结束这一轮等用户；自由探索：先做别的，过一会儿再 wait_generation，最后还没确认就在汇报里说卡还在等。"
      : status === "partial" ? "用户先确认了一部分（比如先试一条），剩下的还在等。已经好的可以先用；剩下的等用户在卡上决定。"
      : status === "running" ? "还在生成，过一会儿再调用 wait_generation。"
      : status === "declined" ? "用户选择不生成：用现有素材或动态图形完成，不要再提议同样的生成。"
      : plan.items.every((it) => it.kind === "voice")
        ? `配好了 ${made} 句${failed ? `，${failed} 句没配成（用户可以在卡上点重试）` : ""}：都在人声轨上卡上写的位置，assetId 见 versions。汇报时说用了谁的声音、花了多少。`
        : `生成好了 ${made} 版${failed ? `，${failed} 版失败（没有扣费，用户可以在卡上点重试）` : ""}：每一版的 assetId 见 versions，传了 at 的第一版已经放上时间线（视频默认静音）。想换成另一版用 use_generated_take。汇报时说花了多少积分。`;
    return { ...planForAi(plan), next };
  },
});

registerTool({
  name: "use_generated_take",
  title: "换成另一版",
  description: "Show another finished version of a generated item where it is on the timeline: the clip keeps its start, track, size, fill and mask and is shortened if the new version is shorter (free, one undoable change). The version's assetId comes from wait_generation; pass clipId to change one clip only.",
  input: z.object({ projectId: ProjectId, assetId: z.string().describe("the version's assetId"), clipId: z.string().optional() }),
  mutates: true,
  handler: async (ctx, i) => {
    const c = centerFor(ctx.services);
    const take = (await c.list(i.projectId)).flatMap((p) => p.items.flatMap((it) => it.results)).find((t) => t.assetId === i.assetId);
    if (!take) throw new Error("这个素材不是生成卡做出来的版本");
    return useTake(c, i.projectId, take.id, { clipId: i.clipId, author: ctx.author, turnId: ctx.turnId });
  },
});

registerTool({
  name: "reroll_generation",
  title: "重抽一版",
  description: "Another version of something already generated: paid like propose_generation — it puts a card in front of the user and spends nothing until the user approves it there. mode again = the same recipe; model = another model (model required); prompt = a changed prompt (the whole new prompt required); final = the same prompt on the final tier's recommended model (frame=true starts from this version's first frame, keeping its framing). The new versions join the same version group (v3, v4…). When the version is in one clip on the timeline (or clipId names one), the first new version replaces it there — unless the user changed that clip meanwhile. Switching versions is use_generated_take (free).",
  input: z.object({
    projectId: ProjectId,
    assetId: z.string().describe("a version's assetId (from wait_generation)"),
    mode: RerollMode,
    model: z.string().max(80).optional(),
    prompt: z.string().trim().min(2).max(2000).optional(),
    takes: z.number().int().min(1).max(4).default(1),
    clipId: z.string().optional(),
    frame: z.boolean().optional(),
  }),
  handler: async (ctx, i) => {
    if (i.mode === "model" && !i.model) throw new Error("换模型重抽要写 model（list_generation_models 里的代号）");
    if (i.mode === "prompt" && !i.prompt) throw new Error("改提示词重抽要写新的 prompt（整段，不是只写改的地方）");
    const c = centerFor(ctx.services);
    const plans = await c.list(i.projectId);
    const p = await ctx.services.store.get(i.projectId);
    const hit = versionOf(plans, p, i.assetId);
    if (!hit) throw new Error("这个素材不是生成卡做出来的版本");
    // the clip to swap into: the one named, or the only one showing this group
    const versions = new Set(groupItems(plans, hit.group).flatMap(({ item }) => item.results.map((t) => t.assetId)).filter((x): x is string => Boolean(x)));
    const showing = clipsShowing(p, versions);
    const clipId = i.clipId ?? (showing.length === 1 ? showing[0]!.clip.id : undefined);
    const item = await rerollItem(c, i.projectId, hit.group, { from: hit.takeId, mode: i.mode, model: i.model, prompt: i.prompt, takes: i.takes, clipId, frame: i.frame });
    return proposedForAi(ctx, await card(c, ctx, i.projectId, { title: `重抽：${item.label}` }, [item]));
  },
});

// ---------- the earlier tools, kept for hosts that still call them: each is a one-item card ----------

const Frame = z.union([z.string().min(1), z.number().min(0)]);
const Old = { estimateId: z.string().optional().describe("ignored (prices are on the card)"), take: z.number().int().min(1).max(20).optional().describe("ignored: each card makes new versions") };

registerTool({
  name: "generate_video",
  title: "AI 生成视频",
  description: "Same as propose_generation with one video item: shows a confirmation card and spends nothing until the user approves it there; then wait_generation. Prefer propose_generation, which puts several items on one card.",
  input: z.object({
    projectId: ProjectId, prompt: z.string().min(2).max(7000), label: z.string().max(40).optional(), model: z.string().optional(), resolution: z.string().optional(),
    duration: z.number().int().min(1).max(30).optional(), aspect_ratio: z.string().optional(), audio: z.boolean().optional(),
    first_frame: Frame.optional(), last_frame: Frame.optional(), at: z.number().min(0).optional(), stage: z.enum(["draft", "final"]).optional(), ...Old,
  }),
  handler: async (ctx, i) => {
    const item = ProposeItem.parse({ label: i.label ?? i.prompt.slice(0, 16), kind: "video", prompt: i.prompt, stage: i.stage, model: i.model, resolution: i.resolution, duration: i.duration, aspect_ratio: i.aspect_ratio, audio: i.audio, first_frame: i.first_frame, last_frame: i.last_frame, at: i.at });
    return proposedForAi(ctx, await propose(centerFor(ctx.services), ctx, { projectId: i.projectId, title: `AI 生成视频：${item.label}`, items: [item] }));
  },
});

registerTool({
  name: "generate_image",
  title: "AI 生成图片",
  description: "Same as propose_generation with one picture item: shows a confirmation card and spends nothing until the user approves it there; then wait_generation. Good for covers (text=true for Chinese words), B-roll stills, backgrounds for a cut-out speaker.",
  input: z.object({
    projectId: ProjectId, prompt: z.string().min(2).max(8000), label: z.string().max(40).optional(), model: z.string().optional(), size: z.string().optional(),
    resolution: z.string().optional(), quality: z.string().optional(), references: z.array(Frame).max(10).optional(), text: z.boolean().optional(), at: z.number().min(0).optional(), ...Old,
  }),
  handler: async (ctx, i) => {
    const item = ProposeItem.parse({ label: i.label ?? i.prompt.slice(0, 16), kind: "image", prompt: i.prompt, text: i.text, model: i.model, size: i.size, resolution: i.resolution, quality: i.quality, references: i.references, at: i.at });
    return proposedForAi(ctx, await propose(centerFor(ctx.services), ctx, { projectId: i.projectId, title: `AI 生成图片：${item.label}`, items: [item] }));
  },
});
