import { z } from "zod";
import { usdToUnits } from "../../../core/keys/units.ts";
import { VendorError, type AdapterContext, type CatalogEntry, type VendorAdapter, type VoiceListing } from "../types.ts";
import { blob, bytesOf, call, checked, EXT, fromDataUrl, refused, request, str, type Refine, type Vendor } from "./common.ts";

/**
 * ElevenLabs with the user's own key: 配音 with its built-in and the user's own voices, and instant voice cloning,
 * ported from the platform (ai-platform app/speech.py _eleven_body / _eleven_speech / _eleven_voices / probe,
 * app/voice_clones.py _eleven_add / _eleven_delete). The key goes as `xi-api-key` (never a bearer token) to
 * api.elevenlabs.io only. ElevenLabs is abroad: the text and any recording leave the country (cross_border).
 */

const API = "https://api.elevenlabs.io";
const V: Vendor = { name: "ElevenLabs", hosts: ["api.elevenlabs.io"], site: "elevenlabs.io 的 API Keys 页面" };
const auth = (ctx: AdapterContext) => ({ "xi-api-key": ctx.key.key });

/**
 * US$ per 10,000 characters, a Chinese character counting 1: app/media_catalog.py SPEECH_MODELS route prices (ElevenLabs'
 * API list, $0.08 / $0.04 per 1,000 characters on every plan, checked on its back office 2026-11-05: ELEVEN_COST_KEY note).
 */
const PER_10K_USD: Record<string, number> = { "eleven-multilingual-v2": 0.8, "eleven-flash-v2.5": 0.4, "eleven-v3": 0.8, "eleven-v4": 0.8 };
/** instant cloning is part of a paid ElevenLabs plan: nothing extra per voice (media_catalog.py ELEVEN_SPEC clone_credits 0) */
const CLONE_USD = 0;

// what each model takes of how a line is read (media_catalog.py ELEVEN_*_DELIVERY, ElevenLabs' docs and the platform's tests)
const V2_DELIVERY = ["stability", "similarity", "style", "speaker_boost", "speed", "context", "seed"];
const FLASH_DELIVERY = ["stability", "similarity", "speed", "context", "seed"];
const V3_DELIVERY = ["stability", "tags", "seed"];
const V4_DELIVERY = ["stability", "similarity", "context", "tags", "seed"];
const V2_LANGUAGES = ["en", "ja", "zh", "de", "hi", "fr", "ko", "pt", "it", "es", "id", "nl", "tr", "fil", "pl", "sv", "bg", "ro", "ar", "cs", "el", "fi", "hr", "ms", "sk", "da", "ta", "uk", "ru"];
const V3_LANGUAGES = ["af", "ar", "hy", "as", "ast", "az", "be", "bn", "bs", "bg", "my", "yue", "ca", "ceb", "ny", "hr", "cs", "da", "nl", "en", "et", "fil", "fi", "fr", "gl", "ka", "de", "el", "gu", "ha",
  "he", "hi", "hu", "is", "id", "ga", "it", "ja", "jv", "kn", "kk", "ky", "ko", "lv", "ln", "lt", "lb", "mk", "ms", "ml", "mt", "zh", "mi", "mr", "mn", "ne", "no", "oc", "or", "ps", "fa", "pl", "pt",
  "pa", "ro", "ru", "sr", "sd", "sk", "sl", "so", "es", "sw", "sv", "tg", "ta", "te", "th", "tr", "uk", "ur", "uz", "vi", "cy", "yo"];
const V4_LANGUAGES = ["af", "am", "ar", "as", "ast", "az", "be", "bg", "bn", "bs", "ca", "ceb", "ckb", "cs", "cy", "da", "de", "el", "en", "es", "et", "fa", "ff", "fi", "fil", "fr", "ga", "gl", "gu",
  "ha", "he", "hi", "hr", "hu", "hy", "id", "is", "it", "ja", "jv", "ka", "kam", "kk", "kn", "ko", "ky", "lb", "lg", "ln", "lo", "lt", "lv", "mi", "mk", "ml", "mn", "mr", "ms", "mt", "my", "ne", "nl",
  "no", "ny", "oc", "or", "pa", "pl", "ps", "pt", "ro", "ru", "sd", "sk", "sl", "sn", "so", "sr", "sv", "sw", "ta", "te", "tg", "th", "tr", "uk", "ur", "uz", "vi", "wo", "yo", "yue", "zh", "zu"];

interface SpeechModel { key: string; name: string; intro: string; upstream: string; languages: string[]; delivery: string[]; languageCode: boolean }
// keys as the platform has them (app/media_catalog.py SPEECH_MODELS): the app's voice ids and notes name them
const MODELS: SpeechModel[] = [
  { key: "eleven-multilingual-v2", name: "ElevenLabs Multilingual v2", intro: "自然度高，29 种语言；境外服务，文字会出境", upstream: "eleven_multilingual_v2", languages: V2_LANGUAGES, delivery: V2_DELIVERY, languageCode: false },
  { key: "eleven-flash-v2.5", name: "ElevenLabs Flash v2.5", intro: "快、便宜一半，32 种语言；境外服务，文字会出境", upstream: "eleven_flash_v2_5", languages: [...V2_LANGUAGES, "hu", "no", "vi"], delivery: FLASH_DELIVERY, languageCode: true },
  { key: "eleven-v3", name: "ElevenLabs v3", intro: "最有表现力，70 多种语言，能写音频标签；境外服务，文字会出境", upstream: "eleven_v3", languages: V3_LANGUAGES, delivery: V3_DELIVERY, languageCode: true },
  { key: "eleven-v4", name: "ElevenLabs v4", intro: "质量最高，90 多种语言，能写音频标签；境外服务，文字会出境", upstream: "eleven_v4", languages: V4_LANGUAGES, delivery: V4_DELIVERY, languageCode: true },
];
const MAX_INPUT = 3000;
const MAX_AUDIO = 20 * 1024 * 1024;
const VOICE_ID = /^[\w-]{4,120}$/;

function catalog(): CatalogEntry[] {
  return MODELS.map((m) => ({
    key: m.key, kind: "speech", display_name: m.name, vendor: "ElevenLabs", intro: m.intro, per_10k_chars: usdToUnits(PER_10K_USD[m.key] ?? 0), han_weight: 1,
    languages: m.languages, max_input_chars: MAX_INPUT, cross_border: true, cloning: true, clone_credits: usdToUnits(CLONE_USD), delivery: m.delivery,
  }));
}

const modelOf = (key: unknown): SpeechModel => {
  const m = MODELS.find((x) => x.key === key);
  if (!m) throw new VendorError(`ElevenLabs 这里没有「${String(key)}」这个配音模型`, "not_supported", 400);
  return m;
};

/** ElevenLabs' own words for a refusal: {detail: {status, message}}. */
const refine: Refine = (status, data, said) => {
  const d = (data as { detail?: unknown } | null)?.detail;
  const s = d && typeof d === "object" ? String((d as { status?: unknown }).status ?? "") : "";
  if (s === "quota_exceeded") return new VendorError("ElevenLabs 这个月的额度用完了：去 elevenlabs.io 升级套餐或加购额度（这次没有扣费）", "insufficient_balance", status);
  if (s === "invalid_api_key") return new VendorError(`ElevenLabs 的 Key 无效或已作废：去 ${V.site} 重新复制一把`, "invalid_key", status);
  if (s === "missing_permissions") return new VendorError(`这把 ElevenLabs Key 没有这项权限：在 ${V.site} 给它打开 Text to Speech 和 Voices`, "not_supported", status);
  if (s === "voice_not_found") return new VendorError("这个声音在 ElevenLabs 那边已经没有了：换一个声音", "voice_not_found", status);
  if (s === "too_many_concurrent_requests" || s === "system_busy") return new VendorError("ElevenLabs 现在忙（同时的请求太多）：等几秒再试", "rate_limited", 429);
  if (/instant.?voice.?clon/i.test(`${s} ${said}`)) return new VendorError("你的 ElevenLabs 套餐不能即时复刻声音：升级到 Starter 或以上再试", "not_supported", status);
  if (s === "voice_limit_reached") return new VendorError("ElevenLabs 账号里的自定义声音满了：先删掉不用的再复刻", "failed", status);
  return undefined;
};

/** How a line may be read (接入协议 4.4g 读法), checked as the platform checks it. */
const Reading = z.object({
  voice_settings: z.object({ stability: z.number().min(0).max(1), similarity: z.number().min(0).max(1), style: z.number().min(0).max(1), speaker_boost: z.boolean() }).partial().strict().optional(),
  previous_text: z.string().max(1000).optional(), next_text: z.string().max(1000).optional(),
  seed: z.number().int().min(0).max(4_294_967_295).optional(), speed: z.number().min(0.5).max(2).optional(), language: z.string().regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/).optional(),
});
const SETTINGS = { stability: "stability", similarity: "similarity_boost", style: "style", speaker_boost: "use_speaker_boost" } as const;

/** app/speech.py _eleven_body: the text as it is (audio tags too), and only what the model takes of how to read it. */
function speechBody(m: SpeechModel, text: string, body: Record<string, unknown>): Record<string, unknown> {
  const r = Reading.safeParse(body);
  if (!r.success) throw new VendorError("读法参数不对（voice_settings 0–1，前后句最多 1000 字，seed 是整数）", "not_supported", 400);
  const takes = new Set(m.delivery);
  const asked = r.data.voice_settings ?? {};
  const settings = Object.fromEntries(Object.entries(SETTINGS).flatMap(([ours, theirs]) => (takes.has(ours) && asked[ours as keyof typeof asked] !== undefined ? [[theirs, asked[ours as keyof typeof asked]]] : [])));
  // its speed range is 0.7–1.2 (the platform's request takes 0.5–2)
  const speed = takes.has("speed") ? { speed: Math.min(1.2, Math.max(0.7, r.data.speed ?? 1)) } : {};
  const voiceSettings = { ...settings, ...speed };
  return {
    text, model_id: m.upstream,
    ...(Object.keys(voiceSettings).length ? { voice_settings: voiceSettings } : {}),
    ...(m.languageCode && r.data.language ? { language_code: r.data.language.split("-")[0]!.toLowerCase() } : {}),
    ...(takes.has("context") && r.data.previous_text ? { previous_text: r.data.previous_text } : {}),
    ...(takes.has("context") && r.data.next_text ? { next_text: r.data.next_text } : {}),
    ...(takes.has("seed") && r.data.seed !== undefined ? { seed: r.data.seed } : {}),
  };
}

async function speech(body: Record<string, unknown>, ctx: AdapterContext): Promise<{ audio: Buffer; format: "mp3"; usd: number }> {
  const m = modelOf(body.model);
  const text = str(body, "input");
  if (!text?.trim()) throw new VendorError("没有要读的文字", "not_supported", 400);
  if ([...text].length > MAX_INPUT) throw new VendorError(`这句超过 ${MAX_INPUT} 个字，请拆短`, "not_supported", 400);
  const voice = str(body, "voice");
  if (!voice || !VOICE_ID.test(voice)) throw new VendorError("这个声音不是 ElevenLabs 的：请重新选声音", "voice_not_found", 400);
  const res = await request(V, ctx, `${API}/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`, {
    headers: { ...auth(ctx), Accept: "audio/mpeg" }, json: speechBody(m, text, body), timeoutMs: 120_000,
  });
  if (!res.ok) throw await refused(V, ctx, res, refine);
  const audio = await bytesOf(V, res, MAX_AUDIO);
  if (audio.length < 64) throw new VendorError("ElevenLabs 返回的声音是空的：再试一次", "failed");
  // billed by the characters of the line (a Chinese character is 1); the lines around are not billed
  return { audio, format: "mp3", usd: ([...text].length * (PER_10K_USD[m.key] ?? 0)) / 10_000 };
}

const Voice = z.object({
  voice_id: z.string().regex(VOICE_ID), name: z.string().nullish(), category: z.string().nullish(),
  labels: z.record(z.string(), z.unknown()).nullish(), preview_url: z.string().nullish(),
});
const VoiceList = z.object({ voices: z.array(z.unknown()).default([]) });

/** The account's own voices (cloned, designed) first, then ElevenLabs' premade ones (app/speech.py _eleven_voices). */
async function voices(_model: string, ctx: AdapterContext): Promise<VoiceListing[]> {
  const list = (type: "personal" | "default") => call(V, ctx, `${API}/v2/voices?voice_type=${type}&page_size=100`, { headers: auth(ctx) }, VoiceList, refine);
  const [own, premade] = await Promise.all([list("personal"), list("default")]);
  const read = (raw: unknown[], cloned: boolean): VoiceListing[] => raw.flatMap((x) => {
    const r = Voice.safeParse(x);
    if (!r.success || (!cloned && r.data.category !== "premade")) return [];
    const v = r.data;
    const label = (k: string) => (typeof v.labels?.[k] === "string" ? (v.labels[k] as string).slice(0, 40) : undefined);
    const gender = label("gender");
    const language = cloned ? label("language")?.slice(0, 20) : undefined;
    return [{
      id: v.voice_id, name: (v.name ?? v.voice_id).slice(0, 80), language: language || "multi", kind: cloned ? "cloned" : "builtin",
      tags: ["accent", "age", "descriptive", "description", "use_case"].flatMap((k) => label(k) ?? []).slice(0, 3),
      ...(gender === "male" || gender === "female" ? { gender } : {}),
      ...(v.preview_url?.startsWith("https://") ? { preview_url: v.preview_url } : {}),
    }];
  });
  return [...read(own.voices, true), ...read(premade.voices, false)];
}

/**
 * Instant voice cloning (app/voice_clones.py _eleven_add): the recording as `files`. The voice is named by the label the
 * user gave it (it is their own account, they will see it there too); who the person is (`owner`) is never sent.
 */
async function clone(body: Record<string, unknown>, ctx: AdapterContext): Promise<{ id: string; name: string; model: string; usd: number }> {
  const m = modelOf(body.model);
  const name = str(body, "name")?.trim();
  if (!name || [...name].length > 40) throw new VendorError("给这个声音起个名字（不超过 40 个字）", "not_supported", 400);
  const { bytes, type } = fromDataUrl(body.audio, "录音", ["audio/wav", "audio/mpeg", "audio/mp4"], MAX_AUDIO);
  const language = str(body, "language")?.split("-")[0]?.toLowerCase();
  const form = new FormData();
  form.append("name", name);
  form.append("remove_background_noise", body.remove_background_noise === true ? "true" : "false");
  if (language && /^[a-z]{2,3}$/.test(language)) form.append("labels", JSON.stringify({ language }));
  form.append("files", blob(bytes, type), `sample.${EXT[type] ?? "wav"}`);
  const made = await call(V, ctx, `${API}/v1/voices/add`, { headers: auth(ctx), form, timeoutMs: 180_000 },
    z.object({ voice_id: z.string().regex(VOICE_ID), requires_verification: z.boolean().nullish() }), refine);
  return { id: made.voice_id, name, model: m.key, usd: CLONE_USD };
}

/** A voice gone here already, or not one of this account's, is `voice_not_found`: the router then asks the next service. */
async function deleteVoice(id: string, ctx: AdapterContext): Promise<void> {
  // aicut_… is a voice this app named at MiniMax (minimax.ts): never ElevenLabs', so it is not sent here
  if (!VOICE_ID.test(id) || id.startsWith("aicut_")) throw new VendorError("ElevenLabs 那边没有这个声音", "voice_not_found", 404);
  const res = await request(V, ctx, `${API}/v1/voices/${encodeURIComponent(id)}`, { method: "DELETE", headers: auth(ctx) });
  if (res.ok) return;
  if ([400, 404, 422].includes(res.status)) throw new VendorError("ElevenLabs 那边没有这个声音", "voice_not_found", 404);
  throw await refused(V, ctx, res, refine);
}

/** The account's plan (free); a key that may not read the account is checked on the model list (app/speech.py probe). */
async function check(ctx: AdapterContext) {
  return checked(async () => {
    try {
      await call(V, ctx, `${API}/v1/user/subscription`, { headers: auth(ctx) }, z.object({ tier: z.string().nullish() }), refine);
    } catch (e) {
      if (!(e instanceof VendorError && e.code === "not_supported")) throw e;
      await call(V, ctx, `${API}/v1/models`, { headers: auth(ctx) }, z.array(z.unknown()), refine);
    }
    return MODELS.map((m) => m.key);
  });
}

export const elevenlabs: VendorAdapter = {
  id: "elevenlabs",
  name: "ElevenLabs",
  caps: ["speech", "clone"],
  keyHelp: "登录 elevenlabs.io，在 Developers › API Keys 新建一把，打开 Text to Speech 和 Voices 权限；复刻声音要 Starter 或以上套餐。服务在境外，配音的文字和复刻的录音会出境",
  verified: false,
  check,
  catalog,
  speech,
  voices,
  clone,
  deleteVoice,
};
