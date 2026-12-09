import { t as tx } from "../../core/i18n/index.ts";
import { clipEnd, type Asset, type Project, type Word } from "../../core/model.ts";
import type { OpInput } from "../../core/ops.ts";
import { captionFixOps } from "../../core/proofread.ts";
import { hasRespelling } from "../../core/readings.ts";
import { isVoiceover, misheard, scriptUnits, spokenText } from "../../core/script-words.ts";
import { isSpeakingClip } from "../../core/speech-spans.ts";
import { endsWithFullStop, joinWords, textSize } from "../../core/word-text.ts";
import type { SpeechSeam, VoiceSetup } from "../lib/api.ts";
import { refOf, type VoiceInfo } from "../voices/api.ts";

/** `voiceover`: the word is an AI voiceover's script, timed to its sound (not recognized) */
export interface TWord { key: string; assetId: string; index: number; word: Word; t0: number; t1: number; voiceover: boolean }
export interface TGap { key: string; assetId: string; start: number; end: number; words: Word[]; at: number }
/** `run`: the word starts a stretch from another source (voiceover after recorded speech or back) */
export type TItem = { type: "word"; w: TWord; breakAfter: boolean; run?: "voiceover" | "speech" } | { type: "gap"; g: TGap };

const SENTENCE_END = /[。！？!?]["”’」』）)]*$/u;

/** A word that ends a sentence: 。！？, or a full stop after a word (notice.). */
const endsSentence = (text: string) => SENTENCE_END.test(text) || endsWithFullStop(text);

/**
 * Assets heard speaking somewhere on the timeline (S2's isSpeakingClip, the rule captions and ducking use too): footage
 * used only for its picture has no place in the transcript (完全不显示).
 */
export function speakingAssets(p: Project): Asset[] {
  const ids = new Set(p.tracks.flatMap((t) => t.clips.filter((c) => isSpeakingClip(t, c)).map((c) => c.assetId!)));
  return p.assets.filter((a) => ids.has(a.id) && (a.hasAudio || a.kind === "audio"));
}

/**
 * Heard voiceovers with no word timings yet, or with the recognizer's words instead of their script's (both made
 * before voiceovers were timed from their script): put right when the project opens.
 */
export function untimedVoiceovers(p: Project): Asset[] {
  return speakingAssets(p).filter((a) => isVoiceover(a) && (!a.words?.length || misheard(a)));
}

/** Heard voiceovers whose script was respelled for the voice (eel MEE-oh teh-ZOH-roh): their names are written back when the project opens. */
export function respelledVoiceovers(p: Project): Asset[] {
  return speakingAssets(p).filter((a) => isVoiceover(a) && a.words?.length && hasRespelling(a.code!));
}

/** Heard recordings with no transcript yet: the panel offers to recognize them. */
export function unrecognized(p: Project): Asset[] {
  return speakingAssets(p).filter((a) => !isVoiceover(a) && !a.words?.length);
}

/** A voiceover whose text was changed in the transcript: its sound still says the old script (保持原声 adopts the text). */
export function isStale(a: Asset): boolean {
  return isVoiceover(a) && Boolean(a.words?.length) && spokenText(a.words!.map((w) => w.text).join("")) !== spokenText(a.code!);
}

/**
 * What a stale voiceover really says where its transcript differs, with a little of the script around it: 「交给它」,
 * 「singing Il mio tesoro」 (Chinese a character at a time, other scripts a word at a time).
 */
export function saidInstead(a: Asset): string {
  const shown = scriptUnits(joinWords(a.words!.map((w) => w.text))).map((u) => u.core);
  const said = scriptUnits(a.code!);
  let head = 0;
  while (head < shown.length && head < said.length && shown[head] === said[head]!.core) head++;
  let tail = 0;
  while (tail < shown.length - head && tail < said.length - head && shown[shown.length - 1 - tail] === said[said.length - 1 - tail]!.core) tail++;
  const from = Math.max(0, head - 2);
  const to = Math.min(said.length, Math.max(said.length - tail, head + 1) + 1);
  const part = said.slice(from, to).map((u) => u.text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""));
  return part.length > 12 ? `${joinWords(part.slice(0, 11))}…` : joinWords(part);
}

/** Words as they play on the timeline, plus collapsed markers where spoken content was cut. */
export function buildTranscript(p: Project): TItem[] {
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const items: TItem[] = [];
  const speechClips = p.tracks
    .flatMap((t) => t.clips.filter((c) => isSpeakingClip(t, c) && assets.get(c.assetId!)?.words?.length))
    .sort((a, b) => a.start - b.start);
  // only the first speech track that has a given asset drives the transcript (avoid duplicates from linked tracks)
  const seen = new Set<string>();
  const lastSrcEnd = new Map<string, number>();
  let last: TWord | null = null;
  for (const c of speechClips) {
    const a = assets.get(c.assetId!)!;
    const words = a.words!;
    const voiceover = isVoiceover(a);
    const srcStart = c.in;
    const srcEnd = c.in + c.duration * c.speed;
    const dedupe = `${c.assetId}:${c.start}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    const prevEnd = lastSrcEnd.get(a.id) ?? 0;
    if (srcStart - prevEnd > 80_000) {
      const cut = words.filter((w) => w.start >= prevEnd - 10_000 && w.end <= srcStart + 10_000);
      if (cut.length || srcStart - prevEnd > 400_000) items.push({ type: "gap", g: { key: `gap-${a.id}-${prevEnd}`, assetId: a.id, start: prevEnd, end: srcStart, words: cut, at: c.start } });
    }
    lastSrcEnd.set(a.id, srcEnd);
    words.forEach((w, index) => {
      const mid = (w.start + w.end) / 2;
      if (mid < srcStart || mid >= srcEnd) return;
      const t0 = c.start + Math.max(0, (w.start - srcStart) / c.speed);
      const t1 = Math.min(clipEnd(c), c.start + (w.end - srcStart) / c.speed);
      const tw: TWord = { key: `${a.id}:${index}:${c.start}`, assetId: a.id, index, word: w, t0, t1, voiceover };
      const run = (last ? last.voiceover !== voiceover : voiceover) ? (voiceover ? "voiceover" : "speech") : undefined;
      items.push({ type: "word", w: tw, breakAfter: endsSentence(w.text), ...(run ? { run } : {}) });
      last = tw;
    });
  }
  // trailing cut content after the last kept clip
  for (const [assetId, end] of lastSrcEnd) {
    const a = assets.get(assetId)!;
    const tail = a.words!.filter((w) => w.start >= end - 10_000);
    if (tail.length) items.push({ type: "gap", g: { key: `gap-${assetId}-${end}-tail`, assetId, start: end, end: a.duration, words: tail, at: Infinity } });
  }
  return items;
}

/** How long to play on either side of a seam to hear it: two seconds, as the checkup asks (core/checkup/seams.ts). */
export const SEAM_LISTEN_US = 2_000_000;

/** which side of a seam is in running speech: the part before it, the part after it, or both */
export type SeamSide = "before" | "after" | "both";

/**
 * Deleted stretches whose seam runs into speech (Services.speechSeams, measured on the sound): a cut someone made
 * there is kept as made and marked, for them to listen to. The cut-off end of a recording has no seam after it.
 */
export function joinedGaps(items: readonly TItem[], seams: readonly SpeechSeam[]): Map<string, { at: number; side: SeamSide }> {
  const out = new Map<string, { at: number; side: SeamSide }>();
  for (const it of items) {
    if (it.type !== "gap" || !Number.isFinite(it.g.at)) continue;
    const s = seams.find((x) => Math.abs(x.at - it.g.at) < 1_000 && (x.left.tier === "speech" || x.right.tier === "speech"));
    if (!s) continue;
    const side: SeamSide = s.left.tier === "speech" ? (s.right.tier === "speech" ? "both" : "before") : "after";
    out.set(it.g.key, { at: s.at, side });
  }
  return out;
}

/**
 * A word changed in the transcript, changed in the caption line shown while it is spoken: the lines (breaks,
 * emphasis, translations) stay as they were — only that word changes. Re-splitting is 「重新生成字幕」.
 */
export function captionTextOps(p: Project, w: TWord, text: string): OpInput[] {
  return captionFixOps(p, [{ t0: w.t0, t1: w.t1, from: w.word.text, to: text }]);
}

/**
 * The voice a re-read uses and what it costs: 我的声音 by the minute (元), a platform voice by 10 000 characters
 * (积分, `credits10k` when its listing says), a Mac voice nothing.
 */
export interface VoicePrice { name: string; perMinute: number; platform?: boolean; credits10k?: number }

const PER_10K = /约\s*([\d.]+)\s*积分\/万字/;

/** What reading with voice `id` (as speak() takes it) costs; `info`: its listing in the voice hub, for a platform voice. */
export function voicePrice(id: string, setup: VoiceSetup, info?: VoiceInfo): VoicePrice {
  const ref = refOf(id);
  if (ref.provider === "platform") {
    const per = Number(PER_10K.exec(info?.group ?? "")?.[1]);
    return { name: info?.name ?? ref.voiceId.split("::").pop()!, perMinute: 0, platform: true, ...(per > 0 ? { credits10k: per } : {}) };
  }
  const v = setup.voices.find((x) => x.id === id);
  const p = v?.providers?.find((x) => x.id === setup.provider) ?? v?.providers?.[0];
  return { name: v?.name ?? tx("editor.transcript.voiceDefaultName"), perMinute: v?.kind === "clone" ? (p?.perMinute ?? 0) : 0 };
}

/** What re-reading `text` will roughly cost: the old take's length scaled by the text, or the platform's rate per character. */
export function revoicePrice(voice: VoicePrice | null, asset: Asset, text: string): string {
  if (!voice) return "…";
  if (voice.platform) {
    if (!voice.credits10k) return tx("editor.transcript.priceByChars");
    const credits = (spokenText(text).length * voice.credits10k) / 10_000;
    return credits < 0.1 ? tx("editor.transcript.priceTiny") : tx("editor.transcript.priceCredits", { n: credits.toFixed(1) });
  }
  if (!voice.perMinute) return tx("editor.transcript.priceFree");
  const seconds = (asset.duration / 1e6) * (spokenText(text).length / Math.max(1, spokenText(asset.code ?? "").length));
  const yuan = (voice.perMinute * seconds) / 60;
  return yuan < 0.01 ? tx("editor.transcript.priceCent") : tx("editor.transcript.priceYuan", { n: yuan.toFixed(2) });
}

/** 「287 词」, 「1203 字」 in the interface language (the count and kind from core/word-text.ts textSize). */
export function sizeText(text: string): string {
  const s = textSize(text);
  return tx("editor.transcript.size", { n: s.n, words: s.unit === "词" });
}
