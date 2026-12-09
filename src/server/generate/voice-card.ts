import { PRODUCT } from "../../core/product.ts";
import { nanoid } from "nanoid";
import { isVoiceItem, pendingTotal, planStatus, type GenItem, type GenVoice, type VoiceItem } from "../../core/generate/plan.ts";
import type { ToolContext } from "../tools.ts";
import { centerFor, type GenerationCenter } from "./center.ts";
import { TONES } from "../voices/delivery.ts";
import { NeedsCard, voiceHooks, type VoiceAsk, type VoiceQuote, type VoiceUse } from "./kinds.ts";
import { card, type Proposed } from "./propose.ts";

/**
 * Paid voices on the generation card (配音确认卡): a line create_voiceover was asked to read
 * with a voice that costs money (我的声音, the platform's MiniMax / ElevenLabs) goes on the card of the turn, priced, and
 * is read only once the user confirms it in the app window — or the conversation's 「自动确认额度」 covers it. A free
 * voice (the Mac's) and a line read before (its cache) are read at once, as always. The voiceover code
 * (src/server/audio-gen.ts) registers how to quote and read a line (kinds.ts VoiceHooks).
 */

/** 我的声音 is paid in 元; the card and the allowance count in 积分 (1 元 = 10 积分, the platform's rate). */
export const CREDITS_PER_YUAN = 10;

/** What a quote costs on the card, in its units. */
export const quoteCredits = (q: VoiceQuote): number => (q.cached || !q.paid ? 0 : q.yuan !== undefined ? Math.round(q.yuan * CREDITS_PER_YUAN * 100) / 100 : q.credits ?? 0);

/** the tone the line is read in, as its name (「平稳讲解」) */
const toneOf = (delivery: VoiceAsk["delivery"]): string | undefined => {
  const tone = delivery?.tone;
  return typeof tone === "string" && tone in TONES ? TONES[tone as keyof typeof TONES].label : undefined;
};

const lineOf = (ask: VoiceAsk, q: VoiceQuote): GenVoice => ({
  text: ask.text, voiceName: q.voiceName, start: ask.start,
  ...(ask.voice ? { voice: ask.voice } : {}), ...(ask.replaceClipId ? { replaceClipId: ask.replaceClipId } : {}),
  ...(ask.lang ? { lang: ask.lang } : {}), ...(ask.rate !== undefined ? { rate: ask.rate } : {}),
  ...(ask.delivery ? { delivery: ask.delivery } : {}), ...(toneOf(ask.delivery) ? { tone: toneOf(ask.delivery) } : {}),
  ...(ask.readings?.length ? { readings: ask.readings } : {}),
  ...(q.cached ? { cached: true } : {}), ...(q.yuan !== undefined ? { yuan: q.yuan } : {}), ...(q.seconds !== undefined ? { seconds: q.seconds } : {}),
});

/** The tool's input again, from a line on the card. */
export const askOf = (projectId: string, item: VoiceItem): VoiceAsk => {
  const v = item.voice;
  return {
    projectId, text: v.text, start: v.start, label: item.label,
    ...(v.voice ? { voice: v.voice } : {}), ...(v.replaceClipId ? { replaceClipId: v.replaceClipId } : {}),
    ...(v.lang ? { lang: v.lang } : {}), ...(v.rate !== undefined ? { rate: v.rate } : {}),
    ...(v.delivery ? { delivery: v.delivery } : {}), ...(v.readings?.length ? { readings: v.readings } : {}),
  };
};

const hooks = () => {
  const h = voiceHooks();
  if (!h) throw new Error("配音还没接上生成卡");
  return h;
};

/** The card's item for a line, priced now. */
export async function voiceItem(c: GenerationCenter, ask: VoiceAsk, quote?: VoiceQuote): Promise<VoiceItem> {
  const q = quote ?? await hooks().quote(c.services, ask);
  const label = ask.label?.trim() || ask.text.replace(/\s+/g, " ").slice(0, 16);
  return {
    id: `gi_${nanoid(8)}`, label, kind: "voice", prompt: ask.text, model: q.voiceName, params: {}, takes: 1,
    credits: quoteCredits(q), status: "pending", results: [], voice: lineOf(ask, q),
  };
}

/**
 * Put paid lines on the card of this turn (one card per turn, like pictures: the user sees them together). Returns the card
 * as propose does: shown under the AI's reply, and approved at once when the conversation's allowance covers it.
 */
export async function proposeVoice(c: GenerationCenter, ctx: ToolContext, projectId: string, asks: Array<{ ask: VoiceAsk; quote?: VoiceQuote }>): Promise<Proposed> {
  const items: GenItem[] = [];
  for (const { ask, quote } of asks) items.push(await voiceItem(c, ask, quote));
  const title = items.length === 1 ? `配音：${items[0]!.label}` : `配音：${items.length} 句`;
  const r = await card(c, ctx, projectId, { title }, items);
  // lines added to this turn's card: it says how many (a card of pictures keeps its own title)
  const lines = r.plan.items.filter((i) => i.kind === "voice").length;
  if (!r.merged || lines < 2 || lines !== r.plan.items.length) return r;
  const { plan } = await c.update(projectId, r.plan.id, (p) => { p.title = `配音：${lines} 句`; });
  return { ...r, plan };
}

/** Price a line on the card again before it is approved (the cache may have it by now, or the text was changed there). */
export async function repriceVoice(c: GenerationCenter, projectId: string, item: GenItem, text?: string): Promise<void> {
  if (!isVoiceItem(item)) return;
  if (text?.trim() && text.trim() !== item.voice.text) {
    item.voice = { ...item.voice, text: text.trim() };
    item.prompt = item.voice.text;
  }
  try {
    const q = await hooks().quote(c.services, askOf(projectId, item));
    item.credits = quoteCredits(q);
    item.voice = { ...lineOf(askOf(projectId, item), q) };
    item.estimateError = undefined;
  } catch (e) {
    item.credits = null;
    item.estimateError = e instanceof Error ? e.message : String(e);
  }
}

/** What the AI is told about a line on the card. */
export const voiceForAi = (v: GenVoice): string =>
  `${v.voiceName} · 放在 ${v.replaceClipId ? `片段 ${v.replaceClipId}` : `${v.start} 秒`}${v.cached ? " · 读过，不收费" : v.yuan !== undefined ? ` · 约 ¥${v.yuan}` : ""}`;

/** What create_voiceover answers when a line went on a card instead of being read. */
export interface VoiceCardAnswer {
  card: true;
  planId: string;
  status: string;
  title: string;
  lines: Array<{ label: string; text: string; voice: string; start: number; replaceClipId?: string; credits: number | null; yuan?: number; cached?: boolean; status: string }>;
  /** what the card waits for, in its units (积分; 我的声音 at 1 元 = 10 积分) */
  total: number;
  auto: boolean;
  warning?: string;
  next: string;
}

/**
 * A gate for a caller that reads by itself (the storyboard's test voice): null when it may read now — a click in the window, a free voice. A line read before also
 * goes on a card here (priced 0): the caller would read it through speak(), which could synthesize when the cache is
 * gone. A caller that can read from the quoted file uses readOrCard.
 */
export async function voiceCardFor(ctx: ToolContext, ask: VoiceAsk): Promise<VoiceCardAnswer | null> {
  if (ctx.window) return null;
  const q = await hooks().quote(ctx.services, ask);
  return q.paid ? cardFor(ctx, ask, q) : null;
}

/**
 * The gate create_voiceover goes through (src/server/audio-gen.ts): read now, or put the line on a card. Read now: a
 * click in the window (as confirmed); a free voice, with exactly the voice that was priced; a line read before, only
 * from the cached file the price was based on — when that file is gone the line goes on a card, never synthesized
 * (「读过」的判断和「不出卡直接读」必须是同一个来源).
 */
export async function readOrCard<T>(ctx: ToolContext, ask: VoiceAsk, read: (use?: VoiceUse) => Promise<T>): Promise<T | VoiceCardAnswer> {
  // the click in the window is the confirmation: no price to ask first
  if (ctx.window) return read();
  const q = await hooks().quote(ctx.services, ask);
  if (!q.paid) return read(q.voiceId ? { voiceId: q.voiceId, voiceName: q.voiceName } : {});
  if (!q.cached || !q.file) return cardFor(ctx, ask, { ...q, cached: false });
  try {
    return await read({ file: q.file, voiceName: q.voiceName, ...(q.voiceId ? { voiceId: q.voiceId } : {}) });
  } catch (e) {
    if (e instanceof NeedsCard) return cardFor(ctx, ask, { ...q, cached: false });
    throw e;
  }
}

/** The line on this turn's card, as the AI is told about it. */
async function cardFor(ctx: ToolContext, ask: VoiceAsk, q: VoiceQuote): Promise<VoiceCardAnswer> {
  const r = await proposeVoice(centerFor(ctx.services), ctx, ask.projectId, [{ ask, quote: q }]);
  const plan = r.plan;
  const lines = plan.items.filter(isVoiceItem).map((i) => ({
    label: i.label, text: i.voice.text, voice: i.voice.voiceName, start: i.voice.start, status: i.status, credits: i.credits,
    ...(i.voice.replaceClipId ? { replaceClipId: i.voice.replaceClipId } : {}), ...(i.voice.yuan !== undefined ? { yuan: i.voice.yuan } : {}), ...(i.voice.cached ? { cached: true } : {}),
  }));
  const total = pendingTotal(plan);
  const next = r.auto
    ? "用户给过这段对话的自动确认额度，已经确认，正在配音。要用这几句时调用 wait_generation（planId 见上），配好后它们在人声轨上。"
    : r.shown
      ? `这句用的是花钱的声音，已出确认卡（在你的回复下面和右下角的「AI 生成」里），用户在 ${PRODUCT.name} 窗口里点确认后才配。在回复里说一句「出了配音卡，确认后才配」，不要说已经配好，也不要换成别的工具或声音绕过这张卡。逐步确认模式：结束这一轮等用户确认；自由探索模式：先做不花钱的部分，需要这几句时调用 wait_generation。`
      : `这句用的是花钱的声音，已出确认卡：请用户在 ${PRODUCT.name} 窗口的右下角「AI 生成」里确认，确认后才配，然后调用 wait_generation。不要说已经配好，也不要换成别的工具或声音绕过这张卡。`;
  return {
    card: true, planId: plan.id, status: planStatus(plan), title: plan.title, lines, total, auto: r.auto, next,
    ...(r.autoError ? { warning: `自动确认没成功：${r.autoError}` } : {}),
  };
}
