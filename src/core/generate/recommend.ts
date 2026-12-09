import { DRAFT_VIDEO, FINAL_VIDEO, fitParams, OVERSEAS, TEXT_IMAGE, type ModelInfo } from "./models.ts";
import { USE_NAME, type GenKind, type GenParams, type GenStage, type GenUse } from "./plan.ts";

/**
 * Which model for an item, and what else would do. Shared by the server
 * (the model a proposal gets when the AI names none, and the alternatives the AI is told about) and the card's model
 * picker. Every offer is a model at a resolution, fitted to the item (seconds, ratio, sound) and priced from the
 * platform's own table. What a model is good at is not claimed until a side-by-side test or the user's record says
 * so: the notes below are the platform's facts. Defaults (10-29): drafts 万相 3.0 480p, finals Seedance 2.5
 * 720p, pictures GPT Image 2.5 Flare 1K medium, pictures with Chinese text Seedream 5.0 Pro, and nothing overseas is
 * proposed when stills of the user's footage go with the item. A model the user has kept far more often moves up.
 */

export type Tier = GenStage;

interface Note { tier: Tier | "both"; pitch: string; fast?: boolean }

/** The platform's facts about each model, in a line that the tags (seconds, sound, 境外, 快) do not already say. */
export const MODEL_NOTES: Readonly<Record<string, Note>> = {
  "seedance-2.5": { tier: "final", pitch: "定稿档默认用它，最高 1080p" },
  "seedance-2.0": { tier: "final", pitch: "Seedance 上一代，比 2.5 便宜约三分之一" },
  "seedance-2.0-fast": { tier: "draft", pitch: "Seedance 2.0 的快速档，比 2.0 便宜约四成", fast: true },
  "seedance-2.0-mini": { tier: "draft", pitch: "平台标注适合草稿、广告变体、试提示词" },
  "wan3.0": { tier: "both", pitch: "国内模型，任意画幅都能出；草稿和定稿可以用同一个模型，换分辨率就行" },
  "wan3.0-prime": { tier: "final", pitch: "万相 3.0 的高速版，出片快很多", fast: true },
  "kling-v3": { tier: "final", pitch: "可灵 V3" },
  "kling-o3": { tier: "final", pitch: "可灵 O3，有声比 V3 便宜" },
  "minimax-h3": { tier: "final", pitch: "MiniMax H3 标准版，最高 2K" },
  "minimax-h3-max": { tier: "draft", pitch: "MiniMax H3 的 Max 档" },
  "minimax-h3-max-turbo": { tier: "draft", pitch: "每秒最便宜的一档", fast: true },
  "veo-3.1-lite": { tier: "draft", pitch: "720p 里最便宜，只有横竖两种画幅" },
  "veo-3.1-fast": { tier: "final", pitch: "比 Veo 3.1 Lite 画质好，只有横竖两种画幅" },
  "evolink-image": { tier: "both", pitch: "通用生图，1K 中等一张不到 1 积分" },
  "gpt-image-2.5-sunburst": { tier: "final", pitch: "OpenAI 官方通道，改图更精细，出图更慢" },
  "seedream-5-pro": { tier: "both", pitch: "中文字和排版好，适合封面、海报" },
  "suno-v6": { tier: "both", pitch: "经 EvoLink 的 Suno：按描述出纯音乐，给了歌词就按歌词唱" },
  "suno-v6-wild": { tier: "both", pitch: "同 Suno V6，时长更接近要求" },
};

export const tierOf = (model: string): Tier | "both" => MODEL_NOTES[model]?.tier ?? "final";

export interface UseRecord { made: number; used: number }
/** versions made and versions on a timeline now, overall and per need */
export interface Tally extends UseRecord { by?: Partial<Record<GenUse, UseRecord>> }
/** The user's record with a model; for video also per tier it was made in (a kept draft says little about a final). */
export interface ModelRecord extends Tally { tiers?: Partial<Record<Tier, Tally>> }
export type Records = Record<string, ModelRecord>;

export interface Offer {
  model: string;
  name: string;
  tier: Tier;
  params: GenParams;
  /** one version at these parameters, from the platform's price table; null when the table does not say */
  credits: number | null;
  /** pictures are billed by tokens: the price is about this */
  approx?: boolean;
  /** short facts: 「2–30 秒」「有声不加价」「平台默认」「境外」「快」「商用待确认」 */
  tags: string[];
  /** why it is offered, in a line */
  why: string;
  /** what was adjusted to fit the item (seconds, ratio) */
  notes: string[];
  overseas?: boolean;
  /** the user's record with it: for this need when there is one, else overall */
  record?: UseRecord & { use?: GenUse };
  /** why it is not proposed for this item (it is still offered: the user may choose it) */
  avoid?: string;
}

export interface Need {
  kind: GenKind;
  stage: Tier;
  /** the item's parameters so far (seconds, ratio, sound, size…) */
  params: GenParams;
  /** stills of the user's footage go with it (first / last frame, references) */
  stills?: boolean;
  /** a first or last frame: the model must make video from a picture */
  frames?: boolean;
  /** a picture with words */
  text?: boolean;
  use?: GenUse;
}

/** pick: the recommendation; video: the other offers of each tier; pictures and music: the other models */
export interface Advice { pick: Offer | null; draft: Offer[]; final: Offer[]; other: Offer[] }

export interface AdviceContext {
  canvas: { width: number; height: number };
  /** the account's default model for the kind */
  purpose?: string | null;
  records?: Readonly<Records>;
}

const valuesOf = (m: ModelInfo, name: string) => m.params?.find((p) => p.name === name)?.values ?? [];
const secondsOf = (m: ModelInfo) => valuesOf(m, "duration").filter((v): v is number => typeof v === "number").sort((a, b) => a - b);
const hasSound = (m: ModelInfo) => Boolean(m.params?.some((p) => p.name === "audio"));
/** 480p < 768p < 1080p < 1.5K < 2K */
const pixels = (r: string) => (/k$/i.test(r) ? parseFloat(r) * 1000 : parseFloat(r)) || 0;
const resolutionsOf = (m: ModelInfo) => valuesOf(m, "resolution").filter((v): v is string => typeof v === "string").sort((a, b) => pixels(a) - pixels(b));

/** The platform's price for one version at these parameters (video: per second × seconds; pictures: per tier or picture; music: per request). */
export function priceOf(m: ModelInfo, kind: GenKind, p: GenParams): { credits: number | null; approx?: boolean } {
  if (kind === "video") {
    const table = m.creditsPerSecond ?? {};
    const res = String(p.resolution ?? "");
    const perSecond = table[`${res}·${Boolean(p.audio)}`] ?? table[res];
    return perSecond !== undefined && p.duration ? { credits: Math.round(perSecond * p.duration * 100) / 100 } : { credits: null };
  }
  if (kind === "image") {
    const each = m.creditsPerTier?.[`${p.resolution}·${p.quality}`] ?? m.creditsPerTier?.[String(p.resolution)] ?? m.creditsPerImage;
    return each !== undefined ? { credits: each, approx: true } : { credits: null };
  }
  return m.creditsPerCall !== undefined ? { credits: m.creditsPerCall } : { credits: null };
}

function tagsOf(m: ModelInfo, kind: GenKind, purpose: string | null | undefined): string[] {
  const tags: string[] = [];
  if (kind === "video") {
    const s = secondsOf(m);
    if (s.length) tags.push(s.length > 1 && s.at(-1)! - s[0]! + 1 === s.length ? `${s[0]}–${s.at(-1)} 秒` : `只有 ${s.join(" / ")} 秒`);
    if (hasSound(m)) tags.push(Object.keys(m.creditsPerSecond ?? {}).some((k) => k.includes("·")) ? "有声加价" : "有声不加价");
    else if (m.params) tags.push("不带声音");
  }
  if (kind === "music") {
    if (m.outputsPerCall && m.outputsPerCall > 1) tags.push(`一次 ${m.outputsPerCall} 首`);
    if (m.exactDuration === false) tags.push("时长只是参考");
    if (m.commercial === true) tags.push("可商用");
  }
  if (m.key === purpose) tags.push("平台默认");
  if (OVERSEAS.has(m.key)) tags.push("境外");
  if (MODEL_NOTES[m.key]?.fast) tags.push("快");
  if (m.commercial === null) tags.push("商用待确认");
  if (m.commercial === false) tags.push("仅个人");
  return tags;
}

/** Why a model is not proposed for this item. */
function avoidFor(m: ModelInfo, need: Need): string | undefined {
  if (need.stills && OVERSEAS.has(m.key)) return "用到你的画面时不推荐：画面会出境";
  if (need.kind !== "video") return undefined;
  if (need.frames && m.modes && !m.modes.includes("image")) return "不能用首尾帧";
  const longest = secondsOf(m).at(-1);
  if (need.params.duration && longest !== undefined && need.params.duration > longest) return `最长只能 ${longest} 秒`;
  if (need.params.audio && m.params && !hasSound(m)) return "不能带声音";
  return undefined;
}

/** The record an offer goes by: for video the one of its tier, for this need when there is one. */
function recordFor(r: ModelRecord | undefined, use: GenUse | undefined, tier?: Tier): Offer["record"] {
  const t: Tally | undefined = tier ? r?.tiers?.[tier] : r;
  const forUse = use ? t?.by?.[use] : undefined;
  if (forUse?.made) return { made: forUse.made, used: forUse.used, use };
  return t?.made ? { made: t.made, used: t.used } : undefined;
}

/** share of versions the user kept, once a model has been tried three times */
export const keepRate = (o: Pick<Offer, "record">): number | null => (o.record && o.record.made >= 3 ? o.record.used / o.record.made : null);

/** 「空镜用它做过 6 版，留下 4 版」 */
export const recordText = (r: NonNullable<Offer["record"]>): string => `${r.use ? `${USE_NAME[r.use]}` : ""}用它做过 ${r.made} 版，留下 ${r.used} 版`;

function offer(m: ModelInfo, need: Need, tier: Tier, resolution: string | undefined, ctx: AdviceContext): Offer {
  const fit = need.kind === "music" ? { params: {}, notes: [] } : fitParams(m, need.kind, { ...need.params, ...(resolution ? { resolution } : {}) }, ctx.canvas, tier);
  const price = priceOf(m, need.kind, fit.params);
  const record = recordFor(ctx.records?.[m.key], need.use, need.kind === "video" ? tier : undefined);
  const avoid = avoidFor(m, need);
  return {
    model: m.key, name: m.name, tier, params: fit.params, credits: price.credits, ...(price.approx ? { approx: true } : {}),
    tags: tagsOf(m, need.kind, ctx.purpose), why: MODEL_NOTES[m.key]?.pitch ?? m.intro ?? "", notes: fit.notes,
    ...(OVERSEAS.has(m.key) ? { overseas: true } : {}), ...(record ? { record } : {}), ...(avoid ? { avoid } : {}),
  };
}

const usable = (o: Offer) => !o.avoid;
/** cheapest first; one the price table does not cover goes last (the card asks the platform when it is chosen) */
const byPrice = (a: Offer, b: Offer) => (a.credits ?? Infinity) - (b.credits ?? Infinity);

/** Usable before the rest; within each, models the user kept (3 in 5) first and rarely kept (1 in 5) last; otherwise `base`. */
function rank(list: Offer[], base: (a: Offer, b: Offer) => number): Offer[] {
  const group = (o: Offer) => { const r = keepRate(o); return r === null ? 1 : r >= 0.6 ? 0 : r <= 0.2 ? 2 : 1; };
  return [...list].sort((a, b) => Number(!usable(a)) - Number(!usable(b)) || group(a) - group(b) || base(a, b));
}

/**
 * The model for an item and the others the card offers. Video drafts are each model at its lowest resolution, cheapest
 * first; finals at 720p (or the model's default), the chosen default first and then by price. The stage's default is the
 * pick unless it cannot do the item, or the user kept another model's versions far more often (7 in 10, after three).
 */
export function recommend(need: Need, models: readonly ModelInfo[], ctx: AdviceContext): Advice {
  const own = models.filter((m) => m.kind === need.kind);
  if (!own.length) return { pick: null, draft: [], final: [], other: [] };
  if (need.kind !== "video") {
    // pictures and music: one offer per model at the item's settings; the stage does not change the model
    const all = rank(own.map((m) => offer(m, need, tierOf(m.key) === "final" ? "final" : "draft", undefined, ctx)), () => 0);
    const text = need.kind === "image" && need.text ? all.find((o) => o.model === TEXT_IMAGE && usable(o)) : undefined;
    const def = all.find((o) => o.model === ctx.purpose && usable(o));
    const pick = text ?? def ?? all[0]!;
    const why = text ? `带中文字的图：${pick.why}` : pick.why;
    return { pick: { ...pick, why }, draft: [], final: [], other: all.filter((o) => o !== pick) };
  }
  const draft: Offer[] = [];
  const final: Offer[] = [];
  for (const m of own) {
    const tier = tierOf(m.key);
    // a draft at the model's lowest resolution, a final at 720p (or the model's default)
    const res = resolutionsOf(m);
    if (tier !== "final") draft.push(offer(m, need, "draft", res[0], ctx));
    if (tier !== "draft") {
      const given = m.params?.find((p) => p.name === "resolution")?.default;
      final.push(offer(m, need, "final", res.find((r) => r.toLowerCase() === FINAL_VIDEO.resolution) ?? (typeof given === "string" ? given : res.at(-1)), ctx));
    }
  }
  const drafts = rank(draft, byPrice);
  const finals = rank(final, (a, b) => Number(b.model === FINAL_VIDEO.model) - Number(a.model === FINAL_VIDEO.model) || byPrice(a, b));
  const list = need.stage === "draft" ? drafts : finals;
  const def = list.find((o) => o.model === (need.stage === "draft" ? DRAFT_VIDEO : FINAL_VIDEO).model);
  let pick = def && usable(def) ? def : list.find(usable) ?? list[0] ?? null;
  const liked = list.filter((o) => usable(o) && (keepRate(o) ?? 0) >= 0.7).sort((a, b) => keepRate(b)! - keepRate(a)!)[0];
  if (pick && liked && liked !== pick && (keepRate(pick) ?? 0) <= keepRate(liked)! - 0.3) pick = liked;
  if (!pick) return { pick: null, draft: drafts, final: finals, other: [] };
  const lead = pick === liked ? `你${recordText(pick.record!)}`
    : pick !== def ? `${def ? `${def.name} 不行（${def.avoid}）` : "默认的模型这个账号没有"}，换成${need.stage === "draft" ? "草稿档里能做的最便宜的" : "定稿档里能做的第一个"}`
    : need.stage === "draft" ? "草稿档：先便宜地看构图和动作，满意了再换定稿档" : "定稿档：成片用";
  const low = pick === def && keepRate(pick) !== null && keepRate(pick)! <= 0.2 ? `（你${recordText(pick.record!)}，可以换一个试试）` : "";
  const shown = { ...pick, why: `${lead}${low}。${pick.why}`.replace(/。$/, "") };
  return { pick: shown, draft: drafts.filter((o) => o !== pick), final: finals.filter((o) => o !== pick), other: [] };
}

/** One or two other offers for the AI's report: a cheaper one of the same tier, and the other tier's first. */
export function alternatives(a: Advice): Offer[] {
  const pick = a.pick;
  if (!pick) return [];
  if (!a.draft.length && !a.final.length) return a.other.filter(usable).slice(0, 2);
  const same = pick.tier === "draft" ? a.draft : a.final;
  const cheaper = same.filter((o) => usable(o) && o.credits !== null && pick.credits !== null && o.credits < pick.credits).sort(byPrice)[0];
  const across = (pick.tier === "draft" ? a.final : a.draft).find(usable);
  return [cheaper, across].filter((o): o is Offer => Boolean(o));
}
