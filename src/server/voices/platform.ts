import { createHash } from "node:crypto";
import { z } from "zod";
import { PRODUCT } from "../../core/product.ts";
import { checkSpend, type SpendLimits } from "../../core/generate/plan.ts";
import { call, countSpend, PlatformError, spentToday } from "../generate/client.ts";
import { readSettings } from "../services.ts";
import { paidMode, refusePaidInDev, sayStandIn, standInSeconds, standInWav } from "../dev-ai.ts";
import { BASIC, type DeliveryCap } from "./delivery.ts";
import { baseLang, MaybeCharged, type SynthesizeInput, type VoiceInfo, type VoiceProvider } from "./types.ts";
import { EDITION } from "../../core/edition/index.ts";
import { formatCost } from "../../core/keys/units.ts";
import { AppError } from "../base/app-error.ts";
import { serverLang, wordsOf } from "../base/words.ts";

/**
 * 配音 through the AI platform (接入协议 4.4g, purpose `speech`): the services' built-in voices — MiniMax in China,
 * ElevenLabs abroad — read each line and return the audio at once. The platform holds the accounts; the app picks a
 * voice (per market in 多语言台) and pays per character in platform credits, counted against 「设置 › 云端生成」's limits
 * like every other platform spend. Voices belong to a model, so a voice id here is `<model>::<voice>`.
 *
 * Cloning (接入协议 v1.17 4.4g, platform 20261102.1): a
 * model the platform lists with `cloning: true` clones from a recording — `POST /v1/audio/voices` with `model`,
 * `consent`, `owner`, `relation` — and the voice (`vc_…`) is listed first, as `kind: "cloned"`, under every model of
 * that service, for this customer only (at most `voices_per_client`); `DELETE /v1/audio/voices/{id}` removes it at the
 * service too. The user picks the service: a voice works only with the one that made it, so the same person cloned at
 * two services is two voices. A service the platform opens later shows up by itself. One abroad (`cross_border`) gets
 * the recording and later the text, which the clone form says.
 */

export interface SpeechModel {
  /** model code, or "speech" (the purpose) for an account that may not choose */
  key: string;
  name: string;
  /** the service behind it (MiniMax, ElevenLabs); the model's own name when the platform cannot tell */
  vendor: string;
  /** credits per 10 000 characters */
  perTenK: number;
  /** how many characters one Chinese character counts as (MiniMax 2, ElevenLabs 1) */
  hanWeight: number;
  /** base languages the model speaks (`en`, `ar`, `fil`…); empty = not stated */
  languages: string[];
  /** longest text one call takes */
  maxInput: number;
  /** the service is outside China: the text leaves the country */
  crossBorder: boolean;
  /** voices can be cloned for this model */
  cloning: boolean;
  /** credits one clone costs (the platform decides; 0 = free) */
  cloneCredits: number;
  /** cloned voices one customer may keep */
  voicesPerClient: number | null;
  /** what the model can be told about reading a line (voice-delivery.md); not listed = a speed only */
  delivery: DeliveryCap[];
}

export interface PlatformDeps {
  call: typeof call;
  countSpend: typeof countSpend;
  limits: () => Promise<SpendLimits>;
}

const SEP = "::";
/** with own keys (the build for other people, docs/keys.md) the voices come from the user's ElevenLabs / MiniMax key */
const OWN = EDITION === "share";
export const NOT_OPEN = OWN ? "还没有能配音的 Key：在「设置 › 我的 Key」里填 ElevenLabs 或 MiniMax" : `${PRODUCT.platform.nameZh}还没有开通配音（语音合成）：开通后这里就能选各国的声音`;
/** models that work out the language themselves and take no `language` (ElevenLabs Multilingual v2) */
const NO_LANGUAGE = new Set(["eleven-multilingual-v2"]);

const text = z.string().nullish();
const Entry = z.object({
  key: z.string().min(1).max(80).nullish(), id: text, kind: text, label: text, display_name: text, vendor: text,
  per_10k_chars: z.number().nonnegative().nullish(), han_weight: z.number().positive().nullish(), languages: z.array(z.string()).nullish(),
  max_input_chars: z.number().int().positive().nullish(), cross_border: z.boolean().nullish(),
  cloning: z.boolean().nullish(), clone_credits: z.number().nonnegative().nullish(), voices_per_client: z.number().int().positive().nullish(),
  delivery: z.array(z.string()).nullish(),
});
type Entry = z.infer<typeof Entry>;
const Listing = z.object({ choice: z.boolean().default(false), models: z.array(z.unknown()).default([]), data: z.array(z.unknown()).default([]) });
const Voice = z.object({
  id: z.string().min(1).max(200), name: z.string().max(120).nullish(), language: z.string().max(20).nullish(), gender: text,
  tags: z.array(z.string()).nullish(), preview_url: text, kind: text,
});
const Speech = z.object({ audio: z.string().min(1), format: text });
const Cloned = z.object({ id: z.string().min(1).max(200), name: z.string().max(120).nullish(), model: text, requires_verification: z.boolean().nullish() });
/** the platform keeps a voice's name to 40 characters */
const CLONE_NAME = 40;
/** a clone takes seconds to a couple of minutes: an unanswered or unfinished one is asked about again (same client_ref) */
const CLONE_ASKS = 4;

const entries = (list: unknown[]): Entry[] => list.flatMap((x) => { const r = Entry.safeParse(x); return r.success ? [r.data] : []; });
const toModel = (x: Entry, key: string): SpeechModel => ({
  key, name: x.display_name ?? x.label ?? key, vendor: x.vendor ?? x.display_name ?? x.label ?? key, perTenK: x.per_10k_chars ?? 0, hanWeight: x.han_weight ?? 1,
  languages: (x.languages ?? []).map(baseLang), maxInput: x.max_input_chars ?? 3000, crossBorder: x.cross_border ?? false,
  cloning: x.cloning ?? false, cloneCredits: x.clone_credits ?? 0, voicesPerClient: x.voices_per_client ?? null,
  delivery: x.delivery ? x.delivery.filter((c): c is DeliveryCap => CAPS.has(c)) : [...BASIC],
});
const CAPS = new Set<string>(["stability", "similarity", "style", "speaker_boost", "speed", "context", "tags", "seed"] satisfies DeliveryCap[]);
/** the model a new voice is cloned with, per service: the platform keeps it usable with all of that service's models */
const CLONE_FIRST = ["eleven-multilingual-v2", "eleven-v3", "speech-2.8-hd"];

const byVendor = (list: readonly SpeechModel[]): SpeechModel[][] => [...new Set(list.map((m) => m.vendor))].map((v) => list.filter((m) => m.vendor === v));

/** What cloning with one service means: `models` are that service's, the one that clones first. */
function cloneNote(models: readonly SpeechModel[], choice: boolean): string {
  const m = models[0]!;
  return `用一段 30 秒到 5 分钟的录音复刻（${models.map((x) => x.name).join("、")} 都能用这个声音）。${m.crossBorder ? `${m.vendor} 在境外：录音和之后配音的文字都会出境。` : ""}声音只属于你的平台账号${m.voicesPerClient ? `，最多存 ${m.voicesPerClient} 个` : ""}；${m.cloneCredits ? `复刻一次 ${m.cloneCredits} 积分` : "复刻不扣积分"}，配音按字数扣。${choice ? "换一家是重新复刻一次，两家的声音不互通。" : ""}`;
}

const HAN = /\p{Script=Han}/u;
/** Characters as the platform bills them: letters, kana, punctuation and spaces 1 each, a Chinese character `hanWeight`. */
export const billedChars = (s: string, hanWeight: number) => [...s].reduce((n, ch) => n + (HAN.test(ch) ? hanWeight : 1), 0);
/** What one line costs: billed characters × the model's price, up to the next 0.01 credit (the platform's rounding). */
export const lineCredits = (s: string, perTenK: number, hanWeight = 1) => Math.ceil(((billedChars(s, hanWeight) * perTenK) / 10_000) * 100) / 100;

export const splitVoice = (id: string): { model: string; voice: string } => {
  const at = id.indexOf(SEP);
  if (at <= 0) throw new AppError("voices.server.notPlatformVoice");
  return { model: id.slice(0, at), voice: id.slice(at + SEP.length) };
};

/** The request fields for how a line is read (接入协议 4.4g; voice_settings, context and seed per voice-delivery.md). */
function reading(s: SynthesizeInput["settings"], ctx: SynthesizeInput["context"]): Record<string, unknown> {
  const voiceSettings = Object.fromEntries(Object.entries({ stability: s?.stability, similarity: s?.similarity, style: s?.style, speaker_boost: s?.speakerBoost }).filter(([, v]) => v !== undefined));
  return {
    ...(s?.speed !== undefined ? { speed: s.speed } : {}),
    ...(Object.keys(voiceSettings).length ? { voice_settings: voiceSettings } : {}),
    ...(ctx?.previous ? { previous_text: ctx.previous } : {}),
    ...(ctx?.next ? { next_text: ctx.next } : {}),
    ...(s?.seed !== undefined ? { seed: s.seed } : {}),
  };
}

const sha = (...parts: Array<string | number>) => { const h = createHash("sha1"); for (const p of parts) h.update(String(p)).update("|"); return h.digest("hex").slice(0, 20); };
/**
 * no answer, a clone not finished when we stopped asking, or an own-key clone whose service could not be asked whether
 * it was charged (maybe_charged, src/server/keys/vendors/minimax.ts): the charge may still come
 */
const quiet = (e: unknown) => e instanceof PlatformError && ["timeout", "unreachable", "clone_in_progress", "maybe_charged"].includes(e.code);

async function settingsLimits(): Promise<SpendLimits> {
  const s = await readSettings();
  return { perCard: s.generationMaxPerCall, perDay: s.generationMaxPerDay, spentToday: await spentToday() };
}

export function platformVoice(deps: PlatformDeps = { call, countSpend, limits: settingsLimits }): VoiceProvider & { models(): Promise<SpeechModel[]> } {
  let cache: { at: number; models: SpeechModel[] } | null = null;
  const models = async (): Promise<SpeechModel[]> => {
    if (cache && Date.now() - cache.at < 5 * 60_000) return cache.models;
    const m = Listing.parse(await deps.call<unknown>("GET", "/v1/models", undefined, { retries: 2 }));
    const listed = m.choice ? entries(m.models).filter((x) => x.kind === "speech" && x.key).map((x) => toModel(x, x.key!)) : [];
    const purpose = entries(m.data).find((x) => x.id === "speech");
    const value = listed.length || !purpose ? listed : [toModel(purpose, "speech")];
    // an empty answer is asked again next time instead of being kept for five minutes: when the platform key was
    // not readable for a moment, the app fell back to own keys, got no voices, and said 配音 was not open until the
    // cache ran out (a real export at 20:04)
    cache = value.length ? { at: Date.now(), models: value } : null;
    return value;
  };
  const model = async (key: string) => {
    const m = (await models()).find((x) => x.key === key);
    if (!m) throw new AppError("voices.server.modelGone", { key });
    return m;
  };
  // spend is counted before the call and given back when the platform refused or failed it (nothing was charged); no
  // answer at all keeps it counted, and the caller is told it may have been charged
  const spend = async <T>(ref: string, credits: number, service: string, run: () => Promise<T>): Promise<T> => {
    if (credits > 0) {
      const limit = checkSpend(credits, await deps.limits());
      if (!limit.ok) throw new Error(`${OWN ? "配音要花钱" : "配音要花平台积分"}：${limit.message}`);
      await deps.countSpend(ref, credits);
    }
    try { return await run(); } catch (e) {
      if (credits > 0 && quiet(e)) throw new MaybeCharged((e as Error).message, { credits, service, ref, unsure: true }, { cause: e });
      if (credits > 0) await deps.countSpend(ref, credits, true);
      if (e instanceof PlatformError && e.code === "over_budget") throw new PlatformError(wordsOf(serverLang(), "voices.server.priceChanged"), e.code, e.status, e.details, { key: "voices.server.priceChanged" });
      throw e;
    }
  };

  const cloners = async () => (await models()).filter((m) => m.cloning).sort((a, b) => (CLONE_FIRST.indexOf(a.key) + 1 || 99) - (CLONE_FIRST.indexOf(b.key) + 1 || 99));
  const listed = async (m: SpeechModel) => {
    const r = z.object({ voices: z.array(z.unknown()).default([]) }).parse(await deps.call<unknown>("GET", `/v1/audio/voices?model=${encodeURIComponent(m.key)}`, undefined, { retries: 2 }));
    return r.voices.flatMap((raw) => { const v = Voice.safeParse(raw); return v.success ? [v.data] : []; });
  };
  /** A customer's voices, whichever service made them: the platform counts them together (`voices_per_client`). */
  const clonedKept = async (firsts: readonly SpeechModel[]) => {
    const lists = await Promise.all(firsts.map((m) => listed(m).catch(() => [])));
    return new Set(lists.flat().filter((v) => v.kind === "cloned").map((v) => v.id)).size;
  };
  /** Why a service cannot make another voice now. The platform has the last word (409 `voice_limit`), so voices it will not list stop nothing. */
  const cloneBlocked = async (m: SpeechModel, kept: number): Promise<string | undefined> => {
    if (m.cloneCredits > 0 && !checkSpend(m.cloneCredits, await deps.limits()).ok) return `要 ${m.cloneCredits} 积分，超过「设置 › 云端生成」的上限`;
    return m.voicesPerClient && kept >= m.voicesPerClient ? `已经存了 ${kept} 个声音，删掉一个才能再复刻` : undefined;
  };
  const groupOf = (m: SpeechModel, cloned = false) => [cloned ? `我复刻的声音 · ${m.name}` : m.name, ...(m.perTenK ? [`${OWN ? formatCost(m.perTenK, "keys") : `约 ${m.perTenK} 积分`}/万字`] : []), ...(m.crossBorder ? ["境外"] : [])].join(" · ");

  return {
    id: "platform",
    name: OWN ? "我的 Key 配音" : "平台配音",
    vendor: OWN ? "我的 Key" : PRODUCT.platform.nameZh,
    local: false,
    blurb: OWN ? "用你自己在 ElevenLabs、MiniMax 的账号配音，按字数由服务商直接收费，算进「设置 › 我的 Key」的每日上限。只把要读的文字发给服务商。" : `通过${PRODUCT.platform.nameZh}用 MiniMax（国内）、ElevenLabs（境外，文字会出境）的内置音色，每个市场都有本地声音。按字数扣平台积分，算进「设置 › 云端生成」的每日上限；服务商账号在平台上，这里不用填密钥。`,
    models,
    async status() {
      try {
        return (await models()).length ? { ready: true } : { ready: false, detail: NOT_OPEN };
      } catch (e) {
        return { ready: false, detail: e instanceof Error ? e.message : String(e) };
      }
    },
    async abroad(voiceId) {
      return (await model(splitVoice(voiceId).model)).crossBorder;
    },
    async delivery(voiceId) {
      return (await model(splitVoice(voiceId).model)).delivery;
    },
    async canClone() {
      const all = byVendor(await cloners().catch(() => []));
      if (all.length < 2) return all[0] ? cloneNote(all[0], false) : null;
      return `用一段 30 秒到 5 分钟的录音复刻，可以选 ${all.map((models) => models[0]!.vendor).join("、")}。声音只属于你的平台账号，配音按字数扣。`;
    },
    async cloneVendors() {
      const all = byVendor(await cloners());
      const kept = await clonedKept(all.map((models) => models[0]!));
      return Promise.all(all.map(async (models) => {
        const m = models[0]!;
        const blocked = await cloneBlocked(m, kept);
        return { name: m.vendor, credits: m.cloneCredits, abroad: m.crossBorder, note: cloneNote(models, all.length > 1), ...(blocked ? { blocked } : {}) };
      }));
    },
    async voices() {
      const out: VoiceInfo[] = [];
      for (const m of await models()) {
        for (const v of await listed(m)) {
          const cloned = v.kind === "cloned";
          // a cloned voice speaks whatever its model speaks: the language the platform gives is the recording's
          // (zh, en-US…), and kept as the locale it hid the voice in every other language (2026-11-24, a Spanish demo)
          const locale = cloned ? "multi" : v.language || "multi";
          out.push({
            id: `${m.key}${SEP}${v.id}`, name: v.name || v.id, locale, provider: "platform", tags: cloned ? [...new Set(["复刻", ...(v.tags ?? [])])] : v.tags ?? [], group: groupOf(m, cloned),
            ...(cloned ? { cloned: true } : {}),
            ...(m.crossBorder ? { abroad: true } : {}),
            ...(locale === "multi" && m.languages.length ? { speaks: m.languages } : {}),
            ...(v.gender === "female" || v.gender === "male" ? { gender: v.gender } : {}),
            ...(v.preview_url?.startsWith("https://") ? { previewUrl: v.preview_url } : {}),
          });
        }
      }
      return out;
    },
    async price(voiceId, text) {
      const m = await model(splitVoice(voiceId).model);
      return lineCredits(text, m.perTenK, m.hanWeight);
    },
    async synthesize(input) {
      // a dev data folder reads a stand-in unless paid voices were switched on there: before the price is counted
      if (paidMode() === "fake") {
        sayStandIn();
        return { data: standInWav(standInSeconds(input.text)), ext: "wav", standIn: true };
      }
      const { model: key, voice } = splitVoice(input.voiceId);
      const m = await model(key);
      if (m.languages.length && !m.languages.includes(baseLang(input.lang))) throw new AppError("voices.server.wrongLanguage", { name: m.name, lang: input.lang });
      if ([...input.text].length > m.maxInput) throw new AppError("voices.server.lineTooLong", { max: m.maxInput });
      const credits = lineCredits(input.text, m.perTenK, m.hanWeight);
      const how = reading(input.settings, input.context);
      // a retry of the same line within 30 minutes gets the platform's earlier audio free (client_ref); the price and
      // how it is read are part of the name because the platform refuses the same name with other parameters
      const ref = `dub:${sha(key, voice, input.lang, input.text, credits, ...(Object.keys(how).length ? [JSON.stringify(how)] : []))}`;
      // max_credits stops a price change since the listing (a little headroom, so a character counted differently
      // does not refuse every line)
      const r = await spend(ref, credits, key, async () => Speech.parse(await deps.call<unknown>("POST", "/v1/audio/speech", {
        model: key, input: input.text, voice, ...(NO_LANGUAGE.has(key) ? {} : { language: input.lang }), response_format: "mp3", ...how,
        client_ref: ref, ...(credits > 0 ? { max_credits: Math.ceil(credits * 110 + 1) / 100 } : {}),
      }, { timeoutMs: 120_000, retries: 3 })));
      const data = Buffer.from(r.audio.replace(/^data:[^,]*,/, ""), "base64");
      // the platform answered, so this was charged; the daily limit keeps it too
      if (data.length < 64) throw credits > 0 ? new MaybeCharged("平台返回的声音是空的", { credits, service: key, ref, unsure: true }) : new PlatformError("平台返回的声音是空的", "no_result");
      return { data, ext: r.format === "wav" ? "wav" : "mp3", ...(credits > 0 ? { credits, service: key, ref } : {}) };
    },
    async clone(input) {
      refusePaidInDev("复刻声音");
      const all = await cloners();
      if (!all.length) throw new AppError("voices.server.noPlatformClone");
      const m = all.find((x) => x.vendor === input.vendor);
      if (!m) throw new AppError("voices.server.clonerGone", { vendor: input.vendor });
      const name = [...input.name.trim()].slice(0, CLONE_NAME).join("");
      const sample = createHash("sha1").update(input.sample).digest("hex");
      const refOf = (round: number) => `clone:${sha(m.key, name, input.lang, input.consent.owner, sample, ...(round ? [round] : []))}`;
      // the same recording, name and owner is the same clone: a resend returns the voice already made, never a second
      // one. Once that voice is deleted the platform makes and charges a new one, which needs a ref of its own
      let round = 0;
      while (input.retired?.includes(refOf(round))) round++;
      const ref = refOf(round);
      const ext = input.sampleName.split(".").pop()?.toLowerCase() ?? "wav";
      const body = {
        model: m.key, name, language: input.lang, audio: `data:audio/${ext === "mp3" ? "mpeg" : ext === "m4a" ? "mp4" : "wav"};base64,${input.sample.toString("base64")}`,
        consent: true, owner: input.consent.owner, relation: input.consent.relation, client_ref: ref, ...(m.cloneCredits > 0 ? { max_credits: m.cloneCredits } : {}),
      };
      const r = await spend(ref, m.cloneCredits, m.key, async () => {
        for (let ask = 1; ; ask++) {
          try {
            return Cloned.parse(await deps.call<unknown>("POST", "/v1/audio/voices", body, { timeoutMs: 180_000, retries: 1 }));
          } catch (e) {
            // still cloning (or no answer in time): ask again with the same client_ref after a moment
            const again = e instanceof PlatformError && (e.code === "clone_in_progress" || e.code === "timeout");
            if (!again || ask >= CLONE_ASKS) throw e instanceof PlatformError && e.code === "clone_in_progress" ? new PlatformError("平台还在复刻这个声音：过一两分钟再点一次「复刻声音」，不会重复复刻", e.code, e.status, e.details) : e;
            const said = Number(e.details?.retry_after);
            await new Promise((done) => setTimeout(done, Math.min(30, Math.max(1, Number.isFinite(said) ? said : 10)) * 1000));
          }
        }
      });
      // the voice is listed under the model the platform made it with
      const made = (await models()).find((x) => x.key === r.model) ?? m;
      return {
        id: `${made.key}${SEP}${r.id}`, name: r.name || name, locale: "multi", provider: "platform", cloned: true, group: groupOf(made, true),
        tags: ["复刻", ...(r.requires_verification ? ["待验证"] : [])], ...(made.crossBorder ? { abroad: true } : {}), ...(made.languages.length ? { speaks: made.languages } : {}),
        ...(m.cloneCredits > 0 ? { charge: { credits: m.cloneCredits, service: made.key, ref } } : {}),
      };
    },
    async removeVoice(voiceId) {
      const { voice } = splitVoice(voiceId);
      try {
        await deps.call<unknown>("DELETE", `/v1/audio/voices/${encodeURIComponent(voice)}`, undefined, { retries: 1 });
      } catch (e) {
        // already gone at the platform: only the record here is left to remove
        if (!(e instanceof PlatformError && e.code === "voice_not_found")) throw e;
      }
    },
  };
}
