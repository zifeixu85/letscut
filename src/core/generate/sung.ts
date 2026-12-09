import type { Project } from "../model.ts";
import { timelineSentences } from "../visuals/transcript.ts";

/**
 * Songs that sing (「suno 带人声唱词为什么要拦着？……做 AI 生成音乐的 MV」). Where one goes by default
 * (a product choice, may change):
 * - a film with narration or a talking head: not under the speech — before the card the AI says the two voices clash and
 *   suggests instrumental music or the parts without speech; when the user wants it there anyway, it sits under the
 *   speech like any music (MUSIC_VOLUME, ducked);
 * - a film without speech (an MV, pictures only): the song is the sound, at full volume;
 * - wherever and however loud the user said, as said (the card's place).
 */

/** A sung piece in a film without speech plays at this volume (the music track's own default is lower, under a voice). */
export const SUNG_VOLUME = 1;

/** The film has someone speaking: narration on the voice track, or a talking head whose words were transcribed. */
export function hasSpeech(p: Project): boolean {
  return p.tracks.some((t) => t.kind === "voice" && !t.muted && t.clips.length > 0) || timelineSentences(p).length > 0;
}

/** Said on the card when a sung piece is proposed for a film with speech. */
export const SUNG_UNDER_SPEECH = "这是带唱的歌，片子里有旁白或口播，两个人声会打架：建议用纯音乐，或只放在没有旁白的段落；放在旁白下面会按配乐压低";
