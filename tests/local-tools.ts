import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { asrAvailable } from "../src/server/asr.ts";
import { VISION_BIN } from "../src/server/config.ts";
import { FFMPEG } from "../src/server/media.ts";

/**
 * What some tests need from this machine beyond the code: FFmpeg's `subtitles` (libass) and `drawtext` (freetype)
 * filters, which Homebrew's FFmpeg has neither of, the picture and sound helper aicut-vision (macOS), and local speech
 * recognition (whisper.cpp and its model).
 *
 * A missing one is a failure, so a checkout without bin/, a self-built FFmpeg that lost libass, or an FFmpeg that
 * will not start never lets `pnpm check` pass quietly. Only where skipping is asked for (AICUT_ALLOW_MISSING_TOOLS=1:
 * the public tree's self-check, the public CI, a contributor without the tools) is such a test skipped, and the run
 * says once what is missing and how to get it. scripts/check-open-tree.mjs lists the `skipped:` lines in its report.
 */
export type LocalTool = "subtitles" | "drawtext" | "vision" | "asr";

const HOW: Record<LocalTool, string> = {
  subtitles: "FFmpeg has no subtitles filter (libass): build the one the app ships with scripts/build-ffmpeg-lgpl.sh, or point AICUT_FFMPEG at one with libass",
  drawtext: "FFmpeg has no drawtext filter (freetype): build the one the app ships with scripts/build-ffmpeg-lgpl.sh, or point AICUT_FFMPEG at one with freetype",
  vision: "no aicut-vision (picture and sound analysis, macOS): scripts/prepare-resources.mjs builds it, or point AICUT_VISION at one",
  asr: "no local speech recognition (whisper-cli and its model): see the README.txt scripts/prepare-resources.mjs writes, or point AICUT_WHISPER_DIR at them",
};

let filters: string | undefined;
// an FFmpeg that does not start answers no filters: missing, like one without them
const ffmpegFilters = (): string => (filters ??= spawnSync(FFMPEG, ["-hide_banner", "-filters"], { encoding: "utf8" }).stdout ?? "");

const present: Record<LocalTool, () => boolean> = {
  subtitles: () => /\ssubtitles\s/.test(ffmpegFilters()),
  drawtext: () => /\sdrawtext\s/.test(ffmpegFilters()),
  vision: () => existsSync(VISION_BIN),
  asr: () => asrAvailable().ok,
};

const said = new Set<string>();
const once = (line: string) => { if (said.has(line)) return; said.add(line); process.stderr.write(`${line}\n`); };

/** Skip or not, given what is missing and whether skipping was asked for; says each missing tool once. */
export function decideSkip(missing: LocalTool[], allowed: boolean, say: (line: string) => void = once): boolean {
  for (const t of missing) say(allowed ? `skipped: ${HOW[t]}` : `missing: ${HOW[t]} (to skip these tests instead, set AICUT_ALLOW_MISSING_TOOLS=1)`);
  return missing.length > 0 && allowed;
}

/** Whether to skip a test that needs `tools`: only when one is missing and AICUT_ALLOW_MISSING_TOOLS=1. */
export function skipWithout(...tools: LocalTool[]): boolean {
  return decideSkip(tools.filter((t) => !present[t]()), process.env.AICUT_ALLOW_MISSING_TOOLS === "1");
}
