import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { nanoid } from "nanoid";
import { PRODUCT } from "../../core/product.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";
import { standInKey } from "../dev-ai.ts";
import type { UsageEntry } from "../usage.ts";
import { prepare, type Delivery, type LineContext, type Prepared } from "./delivery.ts";
import { MaybeCharged, type Charge, type VoiceProvider } from "./types.ts";
import { AppError } from "../base/app-error.ts";

/**
 * One line read by one voice, kept: cached by service + voice + language + text (+ how it is read, when the model takes
 * that), so a preview, a sample and the batch never pay twice for the same line. The lines around it are not part of
 * the key: they only help the model read it in place, and editing one line should not pay for its neighbours again. Leading and trailing silence is trimmed (timing follows the words, not the
 * padding); 48 kHz mono WAV.
 */

/** Length of an audio file in seconds, decoded (container durations of short mp3s are often off). */
export async function audioSeconds(file: string): Promise<number> {
  const r = await run(FFMPEG, ["-v", "info", "-i", file, "-f", "null", "-"], { check: false });
  const m = /time=(\d+):(\d+):([\d.]+)/g;
  let last: RegExpExecArray | null = null;
  for (let x = m.exec(r.stderr); x; x = m.exec(r.stderr)) last = x;
  if (!last) {
    const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(r.stderr);
    if (!d) throw new AppError("voices.server.noLength", { status: 500 });
    return Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]);
  }
  return Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]);
}

export function lineKey(provider: string, voiceId: string, lang: string, text: string, model = "", settings?: Prepared["settings"]): string {
  return createHash("sha256").update(JSON.stringify([provider, voiceId, lang, text, model, ...(settings ? [settings] : [])])).digest("hex").slice(0, 24);
}

/** How to read a line: the AI's delivery and the lines around it (delivery.ts). */
export interface LineHow {
  delivery?: Delivery;
  context?: LineContext;
  /** told as soon as this call was charged; a line from the cache, or made by a call already under way, is not */
  onCharge?: (charge: Charge) => void | Promise<void>;
}

/** A charge as the ledger keeps it, like create_voiceover's: credits with the platform model, 元 with the service. */
/** what a ledger line's label says when its charge is not known for sure (src/server/usage.ts counts these apart) */
export const UNSURE_SUFFIX = "（可能已扣费）";

export function voiceEntry(c: Charge, voiceName: string, label: string): Omit<UsageEntry, "at"> {
  return {
    kind: "voice",
    ...(c.credits ? { source: PRODUCT.platform.nameZh, model: c.service, credits: c.credits } : { source: c.service ?? "voice", yuan: c.yuan }),
    voiceName, ref: c.ref, label: c.unsure ? `${label}${UNSURE_SUFFIX}` : label,
  };
}

const inflight = new Map<string, Promise<void>>();

/** Read one line (or take it from the cache). */
export async function speakLine(provider: VoiceProvider, voiceId: string, lang: string, text: string, cacheDir: string, signal?: AbortSignal, how: LineHow = {}): Promise<{ file: string; seconds: number }> {
  await mkdir(cacheDir, { recursive: true });
  const line = prepare((await provider.delivery?.(voiceId)) ?? [], text, how.delivery, how.context);
  // a paid service's stand-in (dev data folder) is kept under its own name, never taken for the real line
  const key = lineKey(provider.id, voiceId, lang, line.text, "", line.settings) + standInKey(provider.local === false);
  const wav = join(cacheDir, `${key}.wav`);
  if (!existsSync(wav)) {
    // the same line asked for twice at once (a preview while the batch runs) is made once
    let job = inflight.get(wav);
    if (!job) {
      job = synthesizeTo(provider, { ...line, voiceId, lang }, cacheDir, key, wav, signal, how.onCharge).finally(() => inflight.delete(wav));
      inflight.set(wav, job);
    }
    await job;
  }
  return { file: wav, seconds: await audioSeconds(wav) };
}

async function synthesizeTo(provider: VoiceProvider, input: Prepared & { voiceId: string; lang: string }, cacheDir: string, key: string, wav: string, signal?: AbortSignal, onCharge?: LineHow["onCharge"]): Promise<void> {
  const out = await provider.synthesize(input, signal).catch(async (e: unknown) => {
    if (e instanceof MaybeCharged) await onCharge?.(e.charge);
    throw e;
  });
  // told before the file is written: what went wrong on this Mac after this was still paid for
  if (out.credits || out.costYuan) await onCharge?.({ ...(out.credits ? { credits: out.credits } : {}), ...(out.costYuan ? { yuan: out.costYuan } : {}), service: out.service, ref: out.ref ?? `line:${key}:${nanoid(6)}` });
  if (out.data.length < 64) throw new AppError("voices.server.emptyAudio", { service: provider.name }, { status: 502 });
  const unique = `${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  const raw = join(cacheDir, `.${key}.${unique}.src.${out.ext}`);
  const tmp = join(cacheDir, `.${key}.${unique}.wav`);
  await writeFile(raw, out.data);
  try {
    await run(FFMPEG, ["-y", "-v", "error", "-i", raw, "-af", "silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse,aresample=48000", "-ac", "1", "-c:a", "pcm_s16le", tmp], { signal, nice: true });
    await rename(tmp, wav);
  } finally {
    await rm(raw, { force: true });
    await rm(tmp, { force: true });
  }
}
