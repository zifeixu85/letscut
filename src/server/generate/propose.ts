import { nanoid } from "nanoid";
import { z } from "zod";
import { fitParams, type ModelInfo } from "../../core/generate/models.ts";
import { checkSpend, GenKind, GenStage, GenUse, lyricsOf, MusicParams, musicProblem, MusicPlace, pendingTotal, planStatus, type GenerationItem, type GenFrame, type GenItem, type GenPlan } from "../../core/generate/plan.ts";
import { hasSpeech, SUNG_UNDER_SPEECH } from "../../core/generate/sung.ts";
import { recommend, type Advice, type Records } from "../../core/generate/recommend.ts";
import { projectDuration, type Project } from "../../core/model.ts";
import { readSettings } from "../services.ts";
import type { ToolContext } from "../tools.ts";
import { allowanceState } from "./allowance.ts";
import { approve, needsEyes } from "./approve.ts";
import { MAX_WAITING, type GenerationCenter } from "./center.ts";
import { estimateCredits, generationModels, saveFrame, spentToday, type GenerationModels } from "./client.ts";
import { musicHooks } from "./kinds.ts";
import { generationRecords } from "./records.ts";

/**
 * The AI's side of the gate: it can only propose. Each item gets a model (the recommendation for its kind, stage and
 * need when the AI named none: ../../core/generate/recommend.ts) and parameters that fit that model, its stills
 * saved, and a price. Items proposed in the same turn join one card, so the user sees one total. Nothing is spent
 * here — unless the user granted an allowance for this conversation that covers the card, which then counts as the
 * user's approval (never for pictures of the user's footage or overseas models: those the user looks at first).
 */

const Frame = z.union([z.string().min(1).max(4096), z.number().min(0).max(86_400)]).describe("a timeline time in seconds (that frame of the edit), or the path of a picture that is an image asset of the project or was attached in the chat");

export const ProposeItem = z.object({
  label: z.string().trim().min(1).max(40).describe("what it is for, a few words, e.g. 「00:03 深夜城市空镜」「封面」「片尾配乐」"),
  kind: GenKind,
  prompt: z.string().trim().min(2).max(2000),
  stage: GenStage.default("draft").describe("draft = a cheap model to judge framing and motion first; final = the good model for the finished video"),
  use: GenUse.optional().describe("what it shows: people (写实人物) · product (产品特写) · scenery (风景、城市空镜) · animation (动画、插画); the user's record of kept versions is counted per model and need"),
  text: z.boolean().optional().describe("a picture that shows words (cover, poster): picks the model that writes Chinese well"),
  model: z.string().max(80).optional().describe("model key from list_generation_models; omit to get the recommendation for this kind, stage and need"),
  resolution: z.string().max(16).optional(),
  duration: z.number().int().min(1).max(30).optional().describe("video seconds (snapped to what the model allows)"),
  aspect_ratio: z.string().max(16).optional().describe("video ratio; default: the canvas"),
  audio: z.boolean().optional().describe("video with its own sound (off by default: B-roll plays under the speech)"),
  size: z.string().max(24).optional().describe("picture ratio like 9:16 or pixels like 1024x1536; default: the canvas"),
  quality: z.string().max(16).optional(),
  first_frame: Frame.optional(),
  last_frame: Frame.optional(),
  references: z.array(Frame).max(4).optional().describe("pictures to keep a person, product or style"),
  music: MusicParams.optional().describe("kind music: duration (10–360 s, default the video's length within 60–360), lyrics (the words a song sings, up to 5000 characters, with section tags like [Verse] [Chorus]; none = instrumental), instrumental (default: true without lyrics, false with them), bpm, key, avoid, title"),
  place: MusicPlace.optional().describe("kind music: where the first piece goes on the music track (start, end, volume default 0.6, ending speech | end)"),
  takes: z.number().int().min(1).max(4).default(1).describe("requests to make at once (each is paid; a music request may return two pieces)"),
  at: z.number().min(0).max(86_400).optional().describe("place the first finished version over the edit at this timeline time (seconds), filling the frame"),
  volume: z.number().min(0).max(4).optional().describe("volume of a placed video (default 0)"),
});
export type ProposeItem = z.infer<typeof ProposeItem>;

export const ProposeInput = z.object({
  projectId: z.string(),
  title: z.string().trim().min(1).max(40).describe("one line for the card, e.g. 「开头两段配空镜 + 封面」"),
  note: z.string().trim().max(140).optional().describe("why, in one sentence"),
  items: z.array(ProposeItem).min(1).max(20),
});
export type ProposeInput = z.infer<typeof ProposeInput>;

const KIND_NAME = { video: "视频", image: "图片", music: "音乐" } as const;

async function buildItem(project: Project, projectDir: string, catalog: GenerationModels, records: Records, i: ProposeItem): Promise<{ item: GenItem; advice: Advice }> {
  const kinds = catalog[i.kind];
  if (i.kind === "music" && !musicHooks()) throw new Error("AI 音乐还没接上，这一条先不能出卡");
  if (!kinds.enabled) throw new Error(`平台还没给这个账号开通${KIND_NAME[i.kind]}生成`);
  const problem = i.kind === "music" ? musicProblem(i.label, i.prompt, i.music) : null;
  if (problem) throw new Error(`${problem}，改好再出卡`);
  const notes: string[] = [];
  const want = { resolution: i.resolution, duration: i.duration, aspect_ratio: i.aspect_ratio, audio: i.audio, size: i.size, quality: i.quality };
  const frames = i.first_frame !== undefined || i.last_frame !== undefined;
  const advice = recommend({ kind: i.kind, stage: i.stage, params: want, stills: frames || Boolean(i.references?.length), frames, text: i.text, use: i.use }, kinds.models, { canvas: project.settings, purpose: kinds.default, records });
  const recommended = advice.pick?.model ?? kinds.default ?? i.kind;
  let model = i.model ?? recommended;
  let info: ModelInfo | undefined = kinds.models.find((m) => m.key === model);
  if (!info && catalog.canChoose) {
    notes.push(`这个账号没有 ${model}，改用 ${kinds.models.find((m) => m.key === recommended)?.name ?? recommended}`);
    model = recommended;
    info = kinds.models.find((m) => m.key === model);
  }
  const base = {
    id: `gi_${nanoid(8)}`, label: i.label, kind: i.kind, prompt: i.prompt, model, takes: i.takes, credits: null, status: "pending" as const, results: [],
    ...(i.kind === "video" ? { stage: i.stage } : {}), ...(i.use ? { use: i.use } : {}), ...(i.kind === "image" && i.text ? { text: true } : {}),
  };
  if (i.kind === "music") {
    // the whole video by default, within what a music model makes; sung when it has lyrics, instrumental otherwise
    const seconds = Math.round(projectDuration(project) / 1e6);
    const lyrics = lyricsOf(i.music);
    const music = { ...i.music, ...(lyrics ? { lyrics } : { lyrics: undefined }), duration: i.music?.duration ?? Math.min(360, Math.max(60, seconds || 60)), instrumental: i.music?.instrumental ?? !lyrics };
    if (lyrics && hasSpeech(project) && i.place?.volume === undefined) notes.push(SUNG_UNDER_SPEECH);
    const item: GenItem = { ...base, params: {}, music, ...(i.place ? { place: i.place } : {}), ...(notes.length ? { notes } : {}) };
    try { item.credits = await estimateCredits("music", model, {}, { music }); } catch (e) { item.estimateError = e instanceof Error ? e.message : String(e); }
    return { item, advice };
  }
  if (i.kind === "video" && frames && info?.modes && !info.modes.includes("image")) throw new Error(`${info.name} 不能用首尾帧生成，换一个模型`);
  if (i.kind === "video" && i.last_frame !== undefined && i.first_frame === undefined) throw new Error("只给尾帧不行：要先有首帧");
  const fit = fitParams(info, i.kind, want, project.settings, i.stage);
  notes.push(...fit.notes);
  // one still at a time: each is read whole to check and copy it
  const still = (f: string | number): Promise<GenFrame> => saveFrame(project, f, projectDir);
  const first = i.kind === "video" && i.first_frame !== undefined ? await still(i.first_frame) : undefined;
  const last = i.kind === "video" && i.last_frame !== undefined ? await still(i.last_frame) : undefined;
  const references: GenFrame[] = [];
  if (i.kind === "image") for (const r of i.references ?? []) references.push(await still(r));
  const item: GenerationItem = {
    ...base, params: fit.params,
    ...(first ? { first } : {}), ...(last ? { last } : {}), ...(references.length ? { references } : {}),
    ...(i.at !== undefined ? { at: i.at } : {}), ...(i.volume !== undefined ? { volume: i.volume } : {}), ...(notes.length ? { notes } : {}),
  };
  try {
    item.credits = await estimateCredits(item.kind, item.model, item.params, { first: Boolean(first), last: Boolean(last), references: references.length, promptChars: item.prompt.length });
  } catch (e) {
    item.estimateError = e instanceof Error ? e.message : String(e);
  }
  return { item, advice };
}

export interface Proposed {
  plan: GenPlan;
  shown: boolean;
  merged: boolean;
  auto: boolean;
  autoError?: string;
  /** the recommendation each new item was made with, by item id (what else would do, for the AI's report) */
  advice: Record<string, Advice>;
}

/** The AI's turn may add another card: no more than MAX_WAITING wait for the user at once. */
function openCard(plans: readonly GenPlan[], ctx: ToolContext): GenPlan | undefined {
  const open = ctx.turnId ? plans.find((p) => p.turnId === ctx.turnId && planStatus(p) === "pending") : undefined;
  if (!open && plans.filter((p) => planStatus(p) === "pending").length >= MAX_WAITING) {
    throw new Error(`已经有 ${MAX_WAITING} 张生成卡在等用户确认：请用户先处理这些卡，再出新的`);
  }
  return open;
}

/** Make the card (or add to this turn's card that is still waiting), show it, and apply the user's allowance. */
export async function propose(c: GenerationCenter, ctx: ToolContext, input: ProposeInput): Promise<Proposed> {
  const project = await c.services.store.get(input.projectId);
  openCard(await c.list(project.id), ctx);
  const catalog = await generationModels();
  // the user's record only orders the offers: a card is still made when it cannot be read
  const records = await generationRecords(c).catch(() => ({}));
  const items: GenItem[] = [];
  const advice: Record<string, Advice> = {};
  for (const i of input.items) {
    const built = await buildItem(project, c.services.store.projectDir(project.id), catalog, records, i);
    items.push(built.item);
    advice[built.item.id] = built.advice;
  }
  return card(c, ctx, project.id, { title: input.title, note: input.note }, items, advice);
}

/**
 * Put items in front of the user: on this turn's card while it still waits, else on a new one, shown under the AI's
 * reply (or listed in the editor for a host app); the user's allowance for this conversation may approve it.
 */
export async function card(c: GenerationCenter, ctx: ToolContext, projectId: string, meta: { title: string; note?: string }, items: GenItem[], advice: Record<string, Advice> = {}): Promise<Proposed> {
  const open = openCard(await c.list(projectId), ctx);
  let plan: GenPlan;
  if (open) {
    plan = (await c.update(projectId, open.id, (p) => { p.items.push(...items); if (meta.note && !p.note) p.note = meta.note; })).plan;
  } else {
    plan = await c.create({
      id: `gp_${nanoid(10)}`, projectId, title: meta.title, ...(meta.note ? { note: meta.note } : {}), createdAt: new Date().toISOString(),
      by: ctx.author, ...(ctx.turnId ? { turnId: ctx.turnId } : {}), surface: ctx.surface ?? "host", items, approvals: [],
    });
  }
  // the card goes under the AI's reply in the editor's chat; in a host app (Codex) the editor lists waiting cards
  const shown = ctx.surface === "app" && (open ? Boolean(c.hub) : (c.hub?.attach(projectId, { generation: { planId: plan.id } }, ctx.turnId) ?? false));
  const r: Proposed = { plan, shown, merged: Boolean(open), auto: false, advice };
  // the user's allowance for this conversation covers the whole card: approved on the user's earlier word
  const waiting = plan.items.filter((i) => i.status === "pending");
  const chatId = c.hub ? (await c.hub.history(projectId).catch(() => ({ id: undefined }))).id : undefined;
  const left = allowanceState(projectId, chatId)?.left ?? 0;
  const total = pendingTotal(plan);
  if (left > 0 && total <= left && waiting.every((i) => i.credits !== null && !needsEyes(i))) {
    const s = await readSettings();
    if (checkSpend(total, { perCard: s.generationMaxPerCall, perDay: s.generationMaxPerDay, spentToday: await spentToday() }).ok) {
      try {
        r.plan = await approve(c, projectId, plan.id, { items: waiting.map((i) => ({ id: i.id, credits: i.credits! })), expectTotal: total }, "allowance", chatId);
        r.auto = true;
      } catch (e) {
        r.autoError = e instanceof Error ? e.message : String(e);
      }
    }
  }
  return r;
}
