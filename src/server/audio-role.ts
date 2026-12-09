import { basename, extname } from "node:path";
import type { Asset } from "../core/model.ts";
import { soundMix, soundWindows } from "./enhance/sounds.ts";

/**
 * What an imported audio file is for: voice (the voice track, transcribed), music (the music track, at the music
 * volume) or a sound effect. 2026-11-13: a 30-second bgm.m4a went onto the voice track at full volume and was sent to
 * be transcribed, because everything from 6 to 45 seconds was taken for voice.
 *
 * In order: what the caller says (always) → a clear hint in the file name → the length outside 6–45 s → for the rest,
 * listen (this Mac's sound classifier, about 0.1–0.5 s, cached): voice only when people talk most of the time. When it
 * cannot tell, music: music taken for voice covers the talking at full volume and is transcribed for nothing, which
 * is worse than the other way round.
 */

type AudioRole = Extract<Asset["role"], "voice" | "music" | "sfx">;

/** latin words, as whole words of the file name */
const WORDS: Record<AudioRole, string[]> = {
  music: ["bgm", "music", "song", "instrumental", "beat", "beats", "soundtrack", "ost", "backing"],
  sfx: ["sfx", "fx", "effect", "effects", "whoosh", "swoosh", "ding", "transition", "foley"],
  voice: ["voice", "vo", "voiceover", "narration", "narrator", "speech", "dialog", "dialogue", "podcast", "interview"],
};
/** Chinese, anywhere in the name */
const HAN: Record<AudioRole, string[]> = {
  music: ["配乐", "音乐", "背景乐", "伴奏"],
  sfx: ["音效"],
  voice: ["旁白", "配音", "口播", "人声", "解说", "录音", "讲解", "对白"],
};

/** The use a file name clearly says, or undefined (no hint, or hints for two uses: "voice_music_mix"). */
export function roleFromName(path: string): AudioRole | undefined {
  const stem = basename(path, extname(path)).toLowerCase();
  const words = new Set(stem.split(/[^a-z0-9]+/).filter(Boolean));
  const hits = (Object.keys(WORDS) as AudioRole[]).filter((r) => WORDS[r].some((w) => words.has(w)) || HAN[r].some((h) => stem.includes(h)));
  return hits.length === 1 ? hits[0] : undefined;
}

/** Shortest and longest audio that is listened to; outside it the length decides (as it always did). */
export const LISTEN_FROM_S = 6;
export const LISTEN_TO_S = 45;

/** The use without listening: the name's hint, else the length; `sure: false` = 6–45 s with no hint (listen to it). */
export function audioRoleByName(path: string, seconds: number): { role: AudioRole; sure: boolean } {
  const named = roleFromName(path);
  if (named) return { role: named, sure: true };
  if (seconds > LISTEN_TO_S) return { role: "music", sure: true };
  if (seconds < LISTEN_FROM_S) return { role: "sfx", sure: true };
  return { role: "music", sure: false };
}

/** Share of the time people must be heard talking for a file to count as voice. */
export const SPEECH_SHARE = 0.4;

/** Listen: voice when people talk at least SPEECH_SHARE of the time, else music (also when this Mac cannot tell). */
export async function listenForRole(path: string): Promise<"voice" | "music"> {
  const windows = await soundWindows(path).catch((e: unknown) => {
    console.error("听不出这段音频是不是人声，先当音乐", path, e);
    return null;
  });
  if (!windows?.length) return "music";
  return (soundMix(windows, 0, Infinity, 0.3).speech ?? 0) >= SPEECH_SHARE ? "voice" : "music";
}
