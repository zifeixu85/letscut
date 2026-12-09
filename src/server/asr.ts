import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Asset, Word } from "../core/model.ts";
import { PACKS_DIR, WHISPER_DIR } from "./config.ts";
import { exe } from "./media-tools.ts";
import { FFMPEG, speechWav } from "./media.ts";
import { run } from "./process.ts";

const EXE = join(WHISPER_DIR, exe("whisper-cli"));
/** the speech model ships with a full build; otherwise it is downloaded in Settings (see enhance/packs.ts) */
const MODEL_NAME = "ggml-large-v3-turbo-q5_0.bin";
const modelPath = () => [join(WHISPER_DIR, MODEL_NAME), join(PACKS_DIR, "asr-model", MODEL_NAME)].find((f) => existsSync(f));

export function asrAvailable(): { ok: boolean; reason?: string } {
  if (!existsSync(EXE)) return { ok: false, reason: `未找到本地转写组件（${WHISPER_DIR}）` };
  if (!modelPath()) return { ok: false, reason: "还没有下载离线语音识别模型：在「设置 › 本机能力」里下载（约 550 MB）" };
  return { ok: true };
}

interface Token { text: string; id: number; p: number; t_dtw: number; offsets?: { from: number; to: number } }
interface WhisperJson { transcription: Array<{ offsets: { from: number; to: number }; text: string; tokens: Token[] }> }

const SPECIAL = /^\[_[A-Z0-9_]+\]$|^<\|.*\|>$/;

const PUNCT_ONLY = /^[\s,.!?;:，。！？、；：…"“”'']+$/u;
const ASCII_PUNCT: Record<string, string> = { ",": "，", ".": "。", "!": "！", "?": "？", ";": "；", ":": "：" };

/** Turn whisper.cpp DTW-aligned tokens into word timings (µs). Punctuation is attached to the previous word. */
const LATIN_END = /[A-Za-z0-9]$/;
const LATIN_START = /^[A-Za-z0-9]/;

/**
 * Word timings from whisper's token JSON. Tokens are grouped by their DTW time; a token that continues a Latin
 * word (no leading space, e.g. "ag"+"ent", "C"+"ode"+"x" inside Mandarin speech) joins the previous word, and
 * with Chinese output ASCII punctuation becomes full-width except decimal points ("0.5" stays "0.5").
 */
export function parseWhisper(json: WhisperJson, durationUs: number, chinese = true): Word[] {
  const groups: Array<{ center: number; from: number; to: number; text: string }> = [];
  for (const seg of json.transcription) {
    for (const t of seg.tokens) {
      if (SPECIAL.test(t.text) || t.text.includes("\uFFFD")) continue;
      const text = chinese ? t.text.replace(/[,.!?;:]/g, (m) => ASCII_PUNCT[m] ?? m) : t.text;
      if (!text.trim() || t.t_dtw < 0) continue;
      const prev = groups[groups.length - 1];
      if (prev && PUNCT_ONLY.test(text)) { prev.text += text.trim(); continue; }
      const center = t.t_dtw * 10_000;
      const from = (t.offsets?.from ?? center / 1000) * 1000;
      const to = (t.offsets?.to ?? center / 1000) * 1000;
      const continuesWord = prev && !/^\s/.test(t.text) && LATIN_END.test(prev.text) && LATIN_START.test(text);
      if (prev && (center <= prev.center || continuesWord)) {
        prev.text += continuesWord ? text.trim() : text;
        prev.to = Math.max(prev.to, to);
      } else groups.push({ center, from, to, text });
    }
  }
  if (chinese) {
    // "0。5" (within a word or across two) was a decimal point
    groups.forEach((g, i) => {
      g.text = g.text.replace(/(\d)。(?=\d)/g, "$1.");
      const next = groups[i + 1];
      if (next && /\d。$/.test(g.text) && /^\s*\d/.test(next.text)) g.text = `${g.text.slice(0, -1)}.`;
    });
  }
  return groups.map((g, i) => {
    const prev = groups[i - 1];
    const next = groups[i + 1];
    const lo = prev ? Math.floor((prev.center + g.center) / 2) : 0;
    const hi = next ? Math.floor((g.center + next.center) / 2) : durationUs;
    const start = Math.max(lo, Math.min(g.center, Math.max(g.from, g.center - 250_000)));
    const end = Math.min(hi, Math.max(g.center + 10_000, Math.min(g.to, g.center + 250_000)));
    return { start: Math.max(0, start), end: Math.max(start + 1, end), text: g.text.trim() };
  }).filter((w) => w.text && !PUNCT_ONLY.test(w.text));
}

/** The longest range that is heard in one pass (whisper's window). */
export const LISTEN_MAX_SECONDS = 30;
/** Sound kept on either side of a range, so a word at its edge is heard whole. */
const LISTEN_PAD_US = 1_000_000;

/**
 * Hear one range of an asset again: a short range catches words a pass over the whole file can miss (it took 「我会」
 * for silence after a 3 second pause), in about a second. No prompt: on a few seconds its words come back as speech.
 * Times are the source's. Returns the range actually heard.
 */
export async function listenAgain(asset: Asset, start: number, end: number, language = "zh", signal?: AbortSignal): Promise<{ from: number; to: number; words: Word[] }> {
  const avail = asrAvailable();
  if (!avail.ok) throw new Error(avail.reason);
  if (!asset.hasAudio && asset.kind !== "audio") throw new Error(`「${asset.name}」没有音轨`);
  const from = Math.max(0, start - LISTEN_PAD_US);
  const to = Math.min(asset.duration, end + LISTEN_PAD_US);
  const dir = await mkdtemp(join(tmpdir(), "aicut-listen-"));
  try {
    const wav = join(dir, "range.wav");
    const prefix = join(dir, "whisper");
    await run(FFMPEG, ["-y", "-v", "error", "-ss", String(from / 1e6), "-t", String((to - from) / 1e6), "-i", asset.path, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav], { signal });
    await run(EXE, ["-m", modelPath()!, "-f", wav, "-l", language, "-dtw", "large.v3.turbo", "-nfa", "-ojf", "-of", prefix, "-t", "6", "-np"], { signal, cwd: dir });
    const json = JSON.parse(await readFile(`${prefix}.json`, "utf8")) as WhisperJson;
    const words = parseWhisper(json, to - from, language === "zh").map((w) => ({ ...w, start: w.start + from, end: w.end + from }));
    return { from, to, words };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** `language`: whisper language code of the speech ("zh" default; Chinese gets full-width punctuation). */
export async function transcribe(asset: Asset, signal?: AbortSignal, onProgress?: (fraction: number) => void, language = "zh"): Promise<Word[]> {
  const avail = asrAvailable();
  if (!avail.ok) throw new Error(avail.reason);
  if (!asset.hasAudio && asset.kind !== "audio") throw new Error(`「${asset.name}」没有音轨`);
  const wav = await speechWav(asset);
  const prefix = join(dirname(wav), "whisper");
  const chinese = language === "zh";
  await run(EXE, ["-m", modelPath()!, "-f", wav, "-l", language, "-dtw", "large.v3.turbo", "-nfa", "-ojf", "-of", prefix, "-t", "6",
    ...(chinese ? ["--prompt", "以下是普通话的口播，使用简体中文和标点符号。"] : []), "-pp"], {
    signal,
    nice: true,
    cwd: dirname(wav),
    onStderr: (chunk) => {
      const m = /progress\s*=\s*(\d+)%/.exec(chunk);
      if (m) onProgress?.(Number(m[1]) / 100);
    },
  });
  const json = JSON.parse(await readFile(`${prefix}.json`, "utf8")) as WhisperJson;
  return parseWhisper(json, asset.duration, chinese);
}
