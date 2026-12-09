/**
 * AI music: importing this registers the music kind with the generation
 * runner (./kind.ts calls registerMusicKind) and the free fit_music tool.
 */
import "./tools.ts";

export { fitPrompt, hasVocals, importMusicTake, landAfterSpeech, MUSIC_PROMPT_MAX, musicRequestBody, musicResultUrls, MUSIC_VOLUME, Placement, placeMusicOps, planClips, spanOf, swapMusicOps } from "./kind.ts";
export { analyzeMusic } from "./analyze.ts";
export { keepInLibrary, listLibrary, LIBRARY_DIR } from "./library.ts";
