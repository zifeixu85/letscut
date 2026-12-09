import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { usdToUnits } from "../../../core/keys/units.ts";
import { VendorError, type AdapterContext, type CatalogEntry, type Region, type VendorAdapter, type VoiceListing } from "../types.ts";
import { blob, call, checked, cnyToUsd, EXT, fromDataUrl, num, parsed, str, type Vendor } from "./common.ts";

/**
 * MiniMax with the user's own key: 配音 (speech-2.8) with its system voices and the user's cloned ones, and voice
 * cloning, ported from the platform (ai-platform app/speech.py MiniMax parts, app/voice_clones.py _minimax_make).
 * China (api.minimaxi.com) and international (api.minimax.io) are separate accounts with separate keys: a key goes
 * only to its own region's host, as a bearer token. MiniMax answers HTTP 200 with its own code in base_resp, so
 * every answer is checked for that first. Video (H3) is on EvoLink here, not this adapter.
 */

const BASE: Record<Region, string> = { cn: "https://api.minimaxi.com", intl: "https://api.minimax.io" };
const regionOf = (ctx: AdapterContext): Region => ctx.key.region ?? "cn";
const vendor = (r: Region): Vendor => ({ name: r === "intl" ? "MiniMax 国际版" : "MiniMax", hosts: [new URL(BASE[r]).hostname], site: r === "intl" ? "minimax.io 的 API Keys 页面" : "MiniMax 开放平台的接口密钥页面" });

// ---------- prices ----------

/** cn: app/media_catalog.py SPEECH_MODELS route prices, 元 per 10,000 billed characters (a Chinese character counts 2) */
const CN_PER_10K_CNY: Record<string, number> = { "speech-2.8-hd": 3.5, "speech-2.8-turbo": 2.0 };
/** cn: app/voice_clones.py COST_CNY — a cloned voice costs 9.9 元, due on its first read */
const CN_CLONE_CNY = 9.9;
/**
 * intl: not in the platform (it has no international MiniMax account). minimax.io's pay-as-you-go list as last known —
 * HD US$100 and Turbo US$60 per million characters, US$3 a cloned voice — to be checked on its price page before this
 * adapter is marked verified.
 */
const INTL_PER_10K_USD: Record<string, number> = { "speech-2.8-hd": 1.0, "speech-2.8-turbo": 0.6 };
const INTL_CLONE_USD = 3;

const per10kUsd = (r: Region, model: string): number => (r === "intl" ? INTL_PER_10K_USD[model] ?? 0 : cnyToUsd(CN_PER_10K_CNY[model] ?? 0));
const cloneUsd = (r: Region): number => (r === "intl" ? INTL_CLONE_USD : cnyToUsd(CN_CLONE_CNY));

// ---------- models, languages, voices (app/media_catalog.py SPEECH_SPEC, app/speech.py) ----------

const MODELS = [
  { key: "speech-2.8-hd", name: "MiniMax Speech 2.8 HD", intro: "音质优先：40 种语言，系统音色和复刻的声音；按字符计价，汉字算 2 个", upstream: "speech-2.8-hd" },
  { key: "speech-2.8-turbo", name: "MiniMax Speech 2.8 Turbo", intro: "速度优先、更便宜：40 种语言；按字符计价，汉字算 2 个", upstream: "speech-2.8-turbo" },
];
/** BCP 47 language -> MiniMax `language_boost` */
const BOOST: Record<string, string> = {
  zh: "Chinese", yue: "Chinese,Yue", en: "English", ar: "Arabic", ru: "Russian", es: "Spanish", fr: "French", pt: "Portuguese", de: "German", tr: "Turkish", nl: "Dutch",
  uk: "Ukrainian", vi: "Vietnamese", id: "Indonesian", ja: "Japanese", it: "Italian", ko: "Korean", th: "Thai", pl: "Polish", ro: "Romanian", el: "Greek", cs: "Czech",
  fi: "Finnish", hi: "Hindi", bg: "Bulgarian", da: "Danish", he: "Hebrew", ms: "Malay", fa: "Persian", sk: "Slovak", sv: "Swedish", hr: "Croatian", fil: "Filipino",
  hu: "Hungarian", nb: "Norwegian", no: "Norwegian", sl: "Slovenian", ca: "Catalan", nn: "Nynorsk", ta: "Tamil", af: "Afrikaans",
};
const LANGUAGES = Object.keys(BOOST).filter((l) => l !== "no");
/** a system voice's language from its ID prefix (English_Graceful_Lady); older ones by name: 汉字 = zh, else en */
const VOICE_LANGUAGE: Record<string, string> = {
  english: "en", "chinese (mandarin)": "zh", cantonese: "yue", japanese: "ja", korean: "ko", spanish: "es", portuguese: "pt", french: "fr", german: "de", italian: "it",
  russian: "ru", arabic: "ar", turkish: "tr", dutch: "nl", ukrainian: "uk", vietnamese: "vi", indonesian: "id", thai: "th", polish: "pl", romanian: "ro", greek: "el",
  czech: "cs", finnish: "fi", hindi: "hi",
};
/** cartoons, a robot, Santa: tagged so a product's voice-over can leave them out */
const CHARACTER_VOICES = new Set(["santa_claus", "grinch", "rudolph", "arnold", "cartoon_pig", "robot_armor"]);
const HAN = /\p{Script=Han}/u;
const billed = (s: string) => [...s].reduce((n, ch) => n + (HAN.test(ch) ? 2 : 1), 0);
const MAX_INPUT = 3000;
/** the read that keeps a cloned voice: MiniMax deletes one not formally called within 7 days (app/voice_clones.py) */
const FIRST_LINE = { zh: "你好，这是我的声音。", en: "Hello, this is my voice." };
const LOOKUP_WAITS = [0, 2000, 5000];
/** our clones: `aicut_f<recording file id>_<random>`, so deleting the voice can delete its recording there too */
const OURS = /^aicut_f(\d{1,20})_[0-9a-f]{8}$/;

function catalog(region: Region = "cn"): CatalogEntry[] {
  return MODELS.map((m) => ({
    key: m.key, kind: "speech", display_name: m.name, vendor: "MiniMax", intro: m.intro, per_10k_chars: usdToUnits(per10kUsd(region, m.key)), han_weight: 2,
    languages: LANGUAGES, max_input_chars: MAX_INPUT, cross_border: region === "intl", cloning: true, clone_credits: usdToUnits(cloneUsd(region)), delivery: ["speed"],
  }));
}

const modelOf = (key: unknown) => {
  const m = MODELS.find((x) => x.key === key);
  if (!m) throw new VendorError(`MiniMax 这里没有「${String(key)}」这个配音模型`, "not_supported", 400);
  return m;
};

// ---------- MiniMax's own answers (base_resp.status_code; app/speech.py minimax_checked, voice_clones.py CLONE_REFUSALS) ----------

type Doing = "speech" | "clone" | "delete";
function minimaxError(v: Vendor, code: number, doing: Doing): VendorError {
  if (code === 1004 || code === 2049) return new VendorError(`${v.name} 的 Key 无效或已作废：去 ${v.site} 重新复制一把`, "invalid_key", 401);
  if (code === 1008) return new VendorError(`${v.name} 账户余额不足：充值后再试（这次没有扣费）`, "insufficient_balance", 402);
  if (code === 1002 || code === 1039) return new VendorError(`${v.name} 限速了：等 20 秒再试（这次没有扣费）`, "rate_limited", 429);
  if (doing === "clone") {
    if (code === 1040 || code === 2051 || code === 20132) return new VendorError("录音没有通过 MiniMax 的检查：换一段清晰、没有明显噪音的录音", "failed", 400);
    if (code === 2037) return new VendorError("MiniMax 说这段录音的时长不合要求（要 10 秒到 5 分钟）", "failed", 400);
    if (code === 2038) return new VendorError(`你的 ${v.name} 账号还没有开通复刻：先在 MiniMax 完成实名或企业认证`, "not_supported", 403);
    if (code === 2052) return new VendorError(`${v.name} 账号里复刻的声音满了：先删掉不用的`, "failed", 409);
    if (code === 2053) return new VendorError(`${v.name} 复刻的额度不够：充值后再试`, "insufficient_balance", 402);
  }
  if ([2042, 2043, 2054, 20132].includes(code) || (doing === "delete" && code === 2013)) return new VendorError("这个声音在 MiniMax 那边没有了（或这个模型读不了它）：换一个声音", "voice_not_found", 404);
  if ([1026, 1027, 1042, 2013].includes(code)) return new VendorError(`MiniMax 不接受这段文字（${code}）：检查内容、去掉不认识的字符再试`, "failed", 400);
  return new VendorError(`${v.name} 出错了（${code}）：稍后再试`, "failed");
}

const Base = z.object({ base_resp: z.object({ status_code: z.number().optional() }).nullish() });

/** A MiniMax call: the answer, or its base_resp failure as ours. */
async function mm<T>(ctx: AdapterContext, path: string, send: { json?: unknown; form?: FormData }, schema: z.ZodType<T>, doing: Doing, timeoutMs = 30_000): Promise<T> {
  const r = regionOf(ctx);
  const v = vendor(r);
  const raw = await call(v, ctx, `${BASE[r]}${path}`, { headers: { Authorization: `Bearer ${ctx.key.key}` }, ...send, timeoutMs, maxBytes: 48 * 1024 * 1024 }, z.unknown());
  const code = parsed(v, Base, raw).base_resp?.status_code ?? 0;
  if (code !== 0) throw minimaxError(v, code, doing);
  return parsed(v, schema, raw);
}

// ---------- voices ----------

const SystemVoice = z.object({ voice_id: z.string().min(1).max(120), voice_name: z.string().nullish(), description: z.array(z.unknown()).nullish() });
const ClonedVoice = z.object({ voice_id: z.string().min(1).max(256), created_time: z.string().nullish() });
const Voices = z.object({ system_voice: z.array(z.unknown()).nullish(), voice_cloning: z.array(z.unknown()).nullish() });

const listOf = <T>(schema: z.ZodType<T>, raw: unknown[] | null | undefined): T[] => (raw ?? []).flatMap((x) => { const r = schema.safeParse(x); return r.success ? [r.data] : []; });

/** Some system voice ids end in a space ("Santa_Claus "): shown trimmed, sent as MiniMax spells them. Kept an hour. */
const spellings = new Map<string, { at: number; map: Map<string, string> }>();
const account = (ctx: AdapterContext) => createHash("sha256").update(`${regionOf(ctx)}|${ctx.key.key}`).digest("hex").slice(0, 16);

async function systemVoices(ctx: AdapterContext) {
  const list = listOf(SystemVoice, (await mm(ctx, "/v1/get_voice", { json: { voice_type: "system" } }, Voices, "speech")).system_voice);
  spellings.set(account(ctx), { at: Date.now(), map: new Map(list.map((v) => [v.voice_id.trim(), v.voice_id])) });
  return list;
}

async function spelled(ctx: AdapterContext, voice: string): Promise<string> {
  if (OURS.test(voice)) return voice;
  let kept = spellings.get(account(ctx));
  if (!kept || Date.now() - kept.at > 3600_000) { await systemVoices(ctx).catch(() => []); kept = spellings.get(account(ctx)); }
  return kept?.map.get(voice) ?? voice;
}

async function voices(_model: string, ctx: AdapterContext): Promise<VoiceListing[]> {
  const [system, cloned] = await Promise.all([systemVoices(ctx), mm(ctx, "/v1/get_voice", { json: { voice_type: "voice_cloning" } }, Voices, "speech")]);
  const own = listOf(ClonedVoice, cloned.voice_cloning).map((v): VoiceListing => ({
    id: v.voice_id, name: OURS.test(v.voice_id) ? `复刻的声音${v.created_time ? ` ${v.created_time.slice(0, 10)}` : ""}` : v.voice_id.slice(0, 80), language: "multi", kind: "cloned", tags: [],
  }));
  const builtin = system.map((v): VoiceListing => {
    const id = v.voice_id.trim();
    const name = (v.voice_name ?? id).slice(0, 80);
    const prefix = id.includes("_") ? id.split("_")[0]!.toLowerCase() : "";
    const tags = (v.description ?? []).filter((t): t is string => typeof t === "string").map((t) => t.slice(0, 40)).slice(0, 3);
    return { id, name, language: VOICE_LANGUAGE[prefix] ?? (HAN.test(name) ? "zh" : "en"), kind: "builtin", tags: CHARACTER_VOICES.has(id.toLowerCase()) ? ["角色音", ...tags].slice(0, 4) : tags };
  });
  return [...own, ...builtin];
}

// ---------- speech ----------

const Spoken = z.object({ data: z.object({ audio: z.string().nullish() }).nullish(), extra_info: z.object({ usage_characters: z.number().nullish() }).nullish() });

const boostOf = (language: string | undefined) => (language ? BOOST[language.split("-")[0]!.toLowerCase()] ?? "auto" : "auto");

/** app/speech.py: /v1/t2a_v2, the audio as hex. */
async function read(ctx: AdapterContext, upstream: string, text: string, voice: string, boost: string, speed: number, format: "mp3" | "wav", timeoutMs: number) {
  const r = await mm(ctx, "/v1/t2a_v2", { json: {
    model: upstream, text, stream: false, output_format: "hex", language_boost: boost,
    voice_setting: { voice_id: voice, speed, vol: 1, pitch: 0 }, audio_setting: { sample_rate: 32000, bitrate: 128000, format, channel: 1 },
  } }, Spoken, "speech", timeoutMs);
  const hex = r.data?.audio ?? "";
  const audio = /^(?:[0-9a-f]{2})+$/i.test(hex) ? Buffer.from(hex, "hex") : Buffer.alloc(0);
  return { audio, billed: r.extra_info?.usage_characters ?? undefined };
}

async function speech(body: Record<string, unknown>, ctx: AdapterContext): Promise<{ audio: Buffer; format: "mp3" | "wav"; usd: number }> {
  const m = modelOf(body.model);
  const text = str(body, "input");
  if (!text?.trim()) throw new VendorError("没有要读的文字", "not_supported", 400);
  if ([...text].length > MAX_INPUT) throw new VendorError(`这句超过 ${MAX_INPUT} 个字，请拆短`, "not_supported", 400);
  const voice = str(body, "voice");
  if (!voice || voice.length > 256) throw new VendorError("请先选一个 MiniMax 的声音", "voice_not_found", 400);
  const speed = num(body, "speed") ?? 1;
  if (speed < 0.5 || speed > 2) throw new VendorError("语速要在 0.5–2 之间", "not_supported", 400);
  const format = body.response_format === "wav" ? "wav" : "mp3";
  const r = await read(ctx, m.upstream, text, await spelled(ctx, voice), boostOf(str(body, "language")), speed, format, 120_000);
  if (r.audio.length < 64) throw new VendorError("MiniMax 返回的声音是空的：再试一次", "failed");
  // MiniMax's own count when it gives one, else ours (汉字 2)
  return { audio: r.audio, format, usd: ((r.billed ?? billed(text)) * per10kUsd(regionOf(ctx), m.key)) / 10_000 };
}

// ---------- cloning (app/voice_clones.py _minimax_make): upload, clone, read once ----------

const flagged = (a: { input_sensitive?: unknown; input_sensitive_type?: unknown }) => {
  const s = a.input_sensitive;
  return Boolean(s && typeof s === "object" ? (s as { type?: unknown }).type : s || a.input_sensitive_type);
};

/**
 * After a first read that failed, whether it happened all the same (MiniMax lists a cloned voice only once read, and a
 * read voice is charged): `read`, `notRead` (MiniMax answered at least once and the voice was not there), or `unknown`
 * (no lookup got an answer). `unknown` must not pass for 「not read」: the voice may be charged.
 */
export type ReadCheck = "read" | "notRead" | "unknown";

/** Said when a clone may have been charged but MiniMax cannot be asked now: the voice is kept, not deleted. */
export const MAYBE_CHARGED = "复刻可能已经完成并扣费，但现在查不到 MiniMax：稍后在配音中心刷新看看，不要重复复刻";

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function wasRead(ctx: AdapterContext, voiceId: string): Promise<ReadCheck> {
  let answered = false;
  for (const wait of LOOKUP_WAITS) {
    await new Promise((done) => setTimeout(done, wait));
    let r: z.infer<typeof Voices>;
    try {
      r = await mm(ctx, "/v1/get_voice", { json: { voice_type: "voice_cloning" } }, Voices, "speech");
    } catch (e) {
      // one lookup that failed decides nothing: the next one is tried, and none answering is `unknown`
      console.warn(`MiniMax 复刻 ${voiceId}：查声音列表失败：${why(e)}`);
      continue;
    }
    answered = true;
    if (listOf(ClonedVoice, r.voice_cloning).some((v) => v.voice_id === voiceId)) return "read";
  }
  return answered ? "notRead" : "unknown";
}

/**
 * A voice that did not come to be: it and its recording deleted there. Best effort: the user was already told the
 * clone failed and nothing was charged, and MiniMax drops a voice never read within 7 days; a delete that fails is
 * logged with its id so it can be found and removed by hand.
 */
async function undo(ctx: AdapterContext, voiceId: string, fileId: number): Promise<void> {
  await mm(ctx, "/v1/delete_voice", { json: { voice_type: "voice_cloning", voice_id: voiceId } }, z.unknown(), "delete")
    .catch((e: unknown) => console.warn(`MiniMax 复刻没成，删声音 ${voiceId} 失败（没读过的声音 MiniMax 7 天内会清掉）：${why(e)}`));
  await mm(ctx, "/v1/files/delete", { json: { file_id: fileId, purpose: "voice_clone" } }, z.unknown(), "delete")
    .catch((e: unknown) => console.warn(`MiniMax 复刻没成，删录音文件 ${fileId}（声音 ${voiceId}）失败：${why(e)}`));
}

async function clone(body: Record<string, unknown>, ctx: AdapterContext): Promise<{ id: string; name: string; model: string; usd: number }> {
  const m = modelOf(body.model);
  const name = str(body, "name")?.trim();
  if (!name || [...name].length > 40) throw new VendorError("给这个声音起个名字（不超过 40 个字）", "not_supported", 400);
  const { bytes, type } = fromDataUrl(body.audio, "录音", ["audio/wav", "audio/mpeg", "audio/mp4"], 20 * 1024 * 1024);
  const short = str(body, "language")?.split("-")[0]?.toLowerCase() ?? "";
  const boost = boostOf(short);
  const form = new FormData();
  form.append("purpose", "voice_clone");
  form.append("file", blob(bytes, type), `aicut.${EXT[type] ?? "wav"}`);
  const up = await mm(ctx, "/v1/files/upload", { form }, z.object({ file: z.object({ file_id: z.number().int().positive() }) }), "clone", 180_000);
  const fileId = up.file.file_id;
  // a file id past 2^53 would be read wrong here and could not be cloned or deleted by it
  if (!Number.isSafeInteger(fileId)) throw new VendorError("MiniMax 返回的文件号这里读不准：录音已经传上去了，请在 MiniMax 控制台删掉它", "failed");
  const voiceId = `aicut_f${fileId}_${randomBytes(4).toString("hex")}`;
  try {
    const made = await mm(ctx, "/v1/voice_clone", { json: {
      file_id: fileId, voice_id: voiceId, need_noise_reduction: body.remove_background_noise === true, need_volume_normalization: true, language_boost: boost,
    } }, z.object({ input_sensitive: z.unknown().optional(), input_sensitive_type: z.unknown().optional() }), "clone", 180_000);
    if (flagged(made)) throw new VendorError("录音没有通过 MiniMax 的审核：换一段录音", "failed", 400);
    // only /v1/t2a_v2 counts as the formal call that keeps the voice (and makes it due)
    // a first read that failed is not the end: wasRead asks MiniMax whether it happened all the same
    const first = await read(ctx, m.upstream, FIRST_LINE[short === "" || short === "zh" || short === "yue" ? "zh" : "en"], voiceId, boost, 1, "mp3", 60_000).catch(() => null);
    if (!first?.audio.length) {
      const seen = await wasRead(ctx, voiceId);
      if (seen === "unknown") throw new VendorError(MAYBE_CHARGED, "maybe_charged");
      if (seen === "notRead") throw new VendorError("MiniMax 读不出这个声音（没有扣费）：换一段录音再试", "failed");
    }
  } catch (e) {
    // a voice that may have been charged is kept: deleting it would throw away what the user may have paid for
    if (!(e instanceof VendorError && e.code === "maybe_charged")) await undo(ctx, voiceId, fileId);
    throw e;
  }
  return { id: voiceId, name, model: m.key, usd: cloneUsd(regionOf(ctx)) };
}

/**
 * The voice, and for one this app made its recording too. Not this account's voice: `voice_not_found`. The voice is
 * what matters; a recording that will not go is logged with its id and said in the answer, not thrown.
 */
async function deleteVoice(id: string, ctx: AdapterContext): Promise<void | { warning: string }> {
  if (!/^[A-Za-z][\w-]{6,254}[A-Za-z0-9]$/.test(id)) throw new VendorError("MiniMax 那边没有这个声音", "voice_not_found", 404);
  await mm(ctx, "/v1/delete_voice", { json: { voice_type: "voice_cloning", voice_id: id } }, z.unknown(), "delete");
  const file = OURS.exec(id);
  if (!file) return;
  try {
    await mm(ctx, "/v1/files/delete", { json: { file_id: Number(file[1]), purpose: "voice_clone" } }, z.unknown(), "delete");
  } catch (e) {
    console.warn(`MiniMax 删了声音 ${id}，录音文件 ${file[1]} 没删掉：${why(e)}`);
    return { warning: "声音删了，录音文件没删掉：可以在 MiniMax 控制台的文件管理里删" };
  }
}

/** The system voice list (free) proves the key. */
async function check(ctx: AdapterContext) {
  return checked(async () => {
    await systemVoices(ctx);
    return MODELS.map((m) => m.key);
  });
}

export const minimax: VendorAdapter = {
  id: "minimax",
  name: "MiniMax",
  caps: ["speech", "clone"],
  regions: ["cn", "intl"],
  keyHelp: "国内版在 MiniMax 开放平台的接口密钥页创建；国际版在 minimax.io 的 API Keys 页创建。两个是不同的账号，Key 不通用；复刻声音要先完成实名认证",
  verified: false,
  check,
  catalog,
  speech,
  voices,
  clone,
  deleteVoice,
};
