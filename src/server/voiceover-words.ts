import type { Asset, Word } from "../core/model.ts";
import { alignScript, spreadScript } from "../core/script-words.ts";
import { asrAvailable, transcribe } from "./asr.ts";
import { FFMPEG } from "./media.ts";
import { run } from "./process.ts";

/** Where a voice file has sound (µs): what is left between the silences ffmpeg finds. */
export async function soundSpans(path: string, durationUs: number): Promise<Array<[number, number]>> {
  const r = await run(FFMPEG, ["-hide_banner", "-nostats", "-i", path, "-af", "silencedetect=n=-38dB:d=0.18", "-f", "null", "-"], { check: false, nice: true });
  const spans: Array<[number, number]> = [];
  let at = 0;
  let silent = false;
  for (const m of r.stderr.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    const t = Math.min(durationUs, Math.max(0, Math.round(Number(m[2]) * 1e6)));
    if (m[1] === "start") {
      if (!silent && t > at) spans.push([at, t]);
      silent = true;
    } else {
      at = t;
      silent = false;
    }
  }
  if (!silent && durationUs > at) spans.push([at, durationUs]);
  return spans.filter(([a, b]) => b - a >= 60_000);
}

/**
 * Word timings for an AI voiceover from its script: aligned to offline recognition when `recognize` is set and the
 * model is installed, otherwise spread over where the file has sound. The script's text is kept either way.
 */
export async function voiceoverWords(asset: Asset, script: string, opts: { recognize: boolean }): Promise<{ words: Word[]; aligned: boolean }> {
  if (opts.recognize && asrAvailable().ok) {
    try {
      const words = alignScript(script, await transcribe(asset), asset.duration);
      if (words?.length) return { words, aligned: true };
    } catch (e) {
      console.warn(`配音「${asset.name}」没能对齐到识别结果，按字数分配时间`, e);
    }
  }
  return { words: spreadScript(script, await soundSpans(asset.path, asset.duration), asset.duration), aligned: false };
}
