import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { nanoid } from "nanoid";
import { CACHE_DIR } from "./config.ts";
import { STAND_IN_MARK, standInKey } from "./dev-ai.ts";
import { NeedsCard } from "./generate/kinds.ts";
import { FFMPEG, FFPROBE } from "./media.ts";
import { run } from "./process.ts";
import { readSettings } from "./services.ts";
import { prepare, withoutTags, type Delivery, type LineContext } from "./voices/delivery.ts";
import { sharedVoices } from "./voices/index.ts";
import { listVoices, macosProvider } from "./voices/macos.ts";
import { splitVoice } from "./voices/platform.ts";
import { readWithToolkit, toolkitState } from "./voices/toolkit.ts";

/**
 * Voiceover for 剪辑台 (AI 配音, 口播稿) and 混剪台: a thin layer over the app's voice hub (src/server/voices,
 * 配音中心). Voices: the user's own cloned voice (`clone:<profile>`, the local voice toolkit), the free offline
 * macOS voices (by name), and 平台's voices (`platform:<model>::<voice>`, paid in credits within
 * 「设置 › 云端生成」's daily limit). Every voice is cached by text, so the same line is never paid for twice.
 */

export { listVoices } from "./voices/macos.ts";
export { limiter, retryableSpeakError } from "./voices/toolkit.ts";

export interface VoiceOption {
  /** `clone:<profile>` for a cloned voice, otherwise the macOS voice name */
  id: string;
  name: string;
  kind: "clone" | "system";
  lang: string;
  /** services the cloned voice is available on, best first */
  providers?: Array<{ id: string; label: string; model?: string; perMinute?: number }>;
  consent?: string;
  speed?: number;
}

export interface VoiceSetup {
  voices: VoiceOption[];
  /** the voice used when none is named; a platform voice picked in 设置 › 配音 is not among `voices` */
  defaultId: string;
  provider?: string;
  /** state of the local voice toolkit */
  toolkit: { found: boolean; key: boolean; dir?: string; detail?: string };
}

const CLONE = /^clone:(.+)$/;
const PLATFORM = /^platform:(.+::.+)$/;

export async function voiceSetup(): Promise<VoiceSetup> {
  const settings = await readSettings();
  const system: VoiceOption[] = (await listVoices()).map((v) => ({ id: v.name, name: v.name, kind: "system", lang: v.lang }));
  const kit = await toolkitState();
  const usable: VoiceOption[] = kit.key ? kit.voices : [];
  const voices = [...usable, ...system];
  // the user's own voice is the default once it can be used; a platform voice only when picked in 设置 › 配音
  const wanted = settings.voiceDefault && (voices.some((v) => v.id === settings.voiceDefault) || PLATFORM.test(settings.voiceDefault)) ? settings.voiceDefault : undefined;
  const defaultId = wanted ?? usable.find((v) => v.id === kit.defaultVoice)?.id ?? usable[0]?.id ?? system.find((v) => v.lang === "zh_CN")?.id ?? system[0]?.id ?? "";
  const def = voices.find((v) => v.id === defaultId);
  const provider = def?.kind === "clone" ? (def.providers!.find((p) => p.id === settings.voiceProvider) ?? def.providers![0])!.id : undefined;
  return { voices, defaultId, provider, toolkit: { found: kit.found, key: kit.key, dir: kit.dir, detail: kit.detail } };
}

export interface Spoken {
  file: string;
  seconds: number;
  voice: string;
  voiceName: string;
  /** 我的声音's service (minimax / cosyvoice), or the platform model */
  provider?: string;
  costYuan?: number;
  /** platform credits charged (平台配音) */
  credits?: number;
  /** read by the dev stand-in (src/server/dev-ai.ts): a quiet tone, nothing charged; voiceName ends in 「（开发替身）」 */
  standIn?: true;
}

export interface SpeakOptions {
  /** a voice id (default: the user's choice in settings), a profile name ("lin"), a display name or a macOS voice name */
  voice?: string;
  /** 我的声音's service */
  provider?: string;
  /** words per minute; macOS voices only */
  rate?: number;
  dir?: string;
  /** BCP 47 language of the text, for platform voices (default zh-CN) */
  lang?: string;
  /**
   * how to read it (the AI's tone and numbers, delivery.ts); a voice gets what its model takes. Not cached apart from
   * the text when the model takes none of it.
   */
  delivery?: Delivery;
  /** the lines around this one, for a model that reads a line as part of the whole (not part of the cache key) */
  context?: LineContext;
  /**
   * the request comes from the app window. A voice abroad no longer needs it (2026-11-04) — the AI reads with any voice, the spending shown afterwards and stopped at the daily limit.
   */
  window?: boolean;
  signal?: AbortSignal;
}

const inflight = new Map<string, Promise<Spoken>>();
const once = (dir: string, key: string, make: () => Promise<Spoken>): Promise<Spoken> => {
  let job = inflight.get(`${dir}|${key}`);
  if (!job) {
    job = make().finally(() => inflight.delete(`${dir}|${key}`));
    inflight.set(`${dir}|${key}`, job);
  }
  return job;
};
const hash = (parts: unknown[]) => createHash("sha1").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
const duration = async (file: string) => Number((await run(FFPROBE, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file])).stdout.trim()) || 0;

/**
 * Read `text` aloud into a 48 kHz WAV in `dir` (cached by voice + service + rate + text, and how it is read when a
 * platform model takes that). `rate` only applies to macOS voices — a cloned voice keeps the speed set in its profile.
 * Audio tags (`[sighs]`) reach only a model that reads them.
 */
export async function speak(text: string, opts: SpeakOptions = {}): Promise<Spoken> {
  const dir = opts.dir ?? join(CACHE_DIR, "voice");
  const named = opts.voice ? PLATFORM.exec(opts.voice) : null;
  if (named) return speakPlatform(text, named[1]!, dir, opts);
  const setup = await voiceSetup();
  const byDefault = opts.voice ? null : PLATFORM.exec(setup.defaultId);
  if (byDefault) return speakPlatform(text, byDefault[1]!, dir, opts);
  const voiceId = opts.voice ? resolveVoiceId(opts.voice, setup) : setup.defaultId;
  const voice = setup.voices.find((v) => v.id === voiceId);
  if (!voice) throw new Error(opts.voice ? `没有这个声音：${opts.voice}` : "这台 Mac 没有可用的配音声音");
  const provider = voice.kind === "clone" ? (voice.providers!.find((p) => p.id === (opts.provider ?? setup.provider)) ?? voice.providers![0])!.id : undefined;
  // 我的声音 and the Mac's voices take no audio tags: they would read them aloud
  const said = withoutTags(text);
  const key = hash([voice.id, provider, voice.kind === "system" ? opts.rate : voice.speed, said]) + standInKey(voice.kind === "clone");
  return once(dir, key, () => synthesize(dir, key, said, voice, provider, opts));
}

/** What reading a line would cost now, without reading it (配音确认卡): the voice, whether it is paid, and whether it is cached. */
export interface SpeakQuote {
  /** 我的声音 or a platform voice: costs money unless cached */
  paid: boolean;
  /** read before with this voice, as speak() would read it: nothing to pay */
  cached: boolean;
  voice: string;
  voiceName: string;
  /** a platform voice: its credits */
  credits?: number;
  /** 我的声音: about this many 元 at its service's price a minute */
  yuan?: number;
  /** about how long it reads */
  seconds?: number;
  /** the cached file speak() reads this line from (and writes it to): `cached` means this file is there */
  file: string;
}

/**
 * A line read before, from exactly the cached file its price was based on (配音确认卡: 「读过」的判断和「不出卡直接读」
 * 是同一个来源). Never synthesized: when the file is gone, NeedsCard — the line goes on a card instead.
 */
export async function fromCache(file: string, voice: string, voiceName: string): Promise<Spoken> {
  if (!existsSync(file)) throw new NeedsCard("这句之前读过的声音文件不在了：要重新配，先出配音卡");
  return { file, seconds: await duration(file), voice, voiceName };
}

/** About how long a line reads: Chinese at about 4.5 characters a second, other words at about 2.6 a second. */
const readSeconds = (text: string): number => {
  const han = (text.match(/\p{Script=Han}/gu) ?? []).length;
  const words = text.replace(/\p{Script=Han}/gu, " ").split(/\s+/).filter((w) => /\p{L}|\p{N}/u.test(w)).length;
  return Math.max(1, Math.round((han / 4.5 + words / 2.6) * 10) / 10);
};

/** The price and cache of speak(text, opts), worked out the way speak() picks the voice and names the cached file. */
export async function quoteSpeak(text: string, opts: SpeakOptions = {}): Promise<SpeakQuote> {
  const dir = opts.dir ?? join(CACHE_DIR, "voice");
  const named = opts.voice ? PLATFORM.exec(opts.voice) : null;
  if (named) return quotePlatform(text, named[1]!, dir, opts);
  const setup = await voiceSetup();
  const byDefault = opts.voice ? null : PLATFORM.exec(setup.defaultId);
  if (byDefault) return quotePlatform(text, byDefault[1]!, dir, opts);
  const voiceId = opts.voice ? resolveVoiceId(opts.voice, setup) : setup.defaultId;
  const voice = setup.voices.find((v) => v.id === voiceId);
  if (!voice) throw new Error(opts.voice ? `没有这个声音：${opts.voice}` : "这台 Mac 没有可用的配音声音");
  const provider = voice.kind === "clone" ? (voice.providers!.find((p) => p.id === (opts.provider ?? setup.provider)) ?? voice.providers![0])! : undefined;
  const said = withoutTags(text);
  const key = hash([voice.id, provider?.id, voice.kind === "system" ? opts.rate : voice.speed, said]) + standInKey(voice.kind === "clone");
  const file = join(dir, `${key}.wav`);
  const cached = existsSync(file);
  if (voice.kind !== "clone") return { paid: false, cached, file, voice: voice.id, voiceName: voice.name };
  const seconds = readSeconds(said);
  return { paid: true, cached, file, voice: voice.id, voiceName: `${voice.name}（${provider?.label.replace(/（.*$/, "") ?? provider?.id}）`, seconds, ...(provider?.perMinute ? { yuan: Math.max(0.01, Math.round(((provider.perMinute * seconds) / 60) * 100) / 100) } : {}) };
}

async function quotePlatform(text: string, voiceId: string, dir: string, opts: SpeakOptions): Promise<SpeakQuote> {
  const hub = sharedVoices();
  const p = hub.provider("platform");
  const lang = opts.lang ?? "zh-CN";
  const line = prepare((await p.delivery?.(voiceId)) ?? [], text, opts.delivery, opts.context);
  const key = hash(["platform", voiceId, lang, line.text, ...(line.settings ? [line.settings] : [])]) + standInKey(true);
  const name = (await hub.voices("platform").catch(() => [])).find((v) => v.id === voiceId)?.name ?? splitVoice(voiceId).voice;
  const credits = (await p.price?.(voiceId, line.text)) ?? 0;
  const file = join(dir, `${key}.wav`);
  return { paid: credits > 0, cached: existsSync(file), file, voice: `platform:${voiceId}`, voiceName: name, credits, seconds: readSeconds(withoutTags(line.text)) };
}

/** Accept a voice id, a profile name ("lin"), a display name or a macOS voice name. */
function resolveVoiceId(v: string, setup: VoiceSetup): string {
  const hit = setup.voices.find((x) => x.id === v || x.name === v || x.id === `clone:${v}` || (x.kind === "clone" && /我的声音|my voice|^me$|自己/i.test(v)));
  return hit?.id ?? v;
}

async function synthesize(dir: string, key: string, text: string, voice: VoiceOption, provider: string | undefined, opts: SpeakOptions): Promise<Spoken> {
  await mkdir(dir, { recursive: true });
  const out = join(dir, `${key}.wav`);
  let costYuan: number | undefined;
  let standIn = standInKey(voice.kind === "clone") !== "";
  if (!existsSync(out)) {
    const tag = nanoid(5);
    const tmp = join(dir, `${key}.${tag}.wav`);
    try {
      if (voice.kind === "clone") {
        // the toolkit refuses estimates above its spending limit; long narration should be split into sentences anyway
        const read = await readWithToolkit({ text, profile: CLONE.exec(voice.id)![1]!, service: provider!, out: tmp, signal: opts.signal });
        costYuan = read.costYuan;
        standIn = Boolean(read.standIn);
        await run(FFMPEG, ["-y", "-v", "error", "-i", tmp, "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", out + ".part.wav"], { nice: true });
        await rename(out + ".part.wav", out);
      } else {
        const aiff = join(dir, `${key}.${tag}.aiff`);
        try {
          await writeFile(aiff, (await macosProvider.synthesize({ text, voiceId: voice.id, lang: voice.lang, rate: opts.rate }, opts.signal)).data);
          await run(FFMPEG, ["-y", "-v", "error", "-i", aiff, "-af", "loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", tmp], { nice: true });
          await rename(tmp, out);
        } finally { await rm(aiff, { force: true }); }
      }
    } finally {
      await rm(tmp, { force: true });
      await rm(out + ".part.wav", { force: true });
    }
  }
  return { file: out, seconds: await duration(out), voice: voice.id, voiceName: standIn ? `${voice.name}${STAND_IN_MARK}` : voice.name, provider, costYuan, ...(standIn ? { standIn: true as const } : {}) };
}

/** A voice of 平台 (`<model>::<voice>`), through the hub's platform service: credits within the daily limit. */
async function speakPlatform(text: string, voiceId: string, dir: string, opts: SpeakOptions): Promise<Spoken> {
  const hub = sharedVoices();
  const p = hub.provider("platform");
  const lang = opts.lang ?? "zh-CN";
  const line = prepare((await p.delivery?.(voiceId)) ?? [], text, opts.delivery, opts.context);
  const key = hash(["platform", voiceId, lang, line.text, ...(line.settings ? [line.settings] : [])]) + standInKey(true);
  const standIn = key.endsWith("-standin");
  return once(dir, key, async () => {
    await mkdir(dir, { recursive: true });
    const out = join(dir, `${key}.wav`);
    let credits: number | undefined;
    if (!existsSync(out)) {
      const read = await p.synthesize({ ...line, voiceId, lang }, opts.signal);
      credits = read.credits;
      const raw = join(dir, `${key}.${nanoid(5)}.src.${read.ext}`);
      try {
        await writeFile(raw, read.data);
        await run(FFMPEG, ["-y", "-v", "error", "-i", raw, "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", out + ".part.wav"], { nice: true });
        await rename(out + ".part.wav", out);
      } finally {
        await rm(raw, { force: true });
        await rm(out + ".part.wav", { force: true });
      }
    }
    const name = (await hub.voices("platform").catch(() => [])).find((v) => v.id === voiceId)?.name ?? splitVoice(voiceId).voice;
    return { file: out, seconds: await duration(out), voice: `platform:${voiceId}`, voiceName: standIn ? `${name}${STAND_IN_MARK}` : name, provider: splitVoice(voiceId).model, ...(credits ? { credits } : {}), ...(standIn ? { standIn: true as const } : {}) };
  });
}
