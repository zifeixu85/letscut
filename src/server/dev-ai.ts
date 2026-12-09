import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BUNDLED, DATA_ROOT, REPO_ROOT } from "./config.ts";

/**
 * 开发时默认用假 AI（after one dev day started 1,871 real Codex calls): a data folder under `.aicut-dev/`
 * runs a stand-in Codex / Claude Code (scripts/fake-ai.mjs) that answers at once, for nothing, with text marked
 * 「（假 AI）」, unless real AI was switched on for that folder with `node scripts/dev-ai.mjs real <folder>`. The installed
 * app's data folder and any other folder always run the real ones; so does a bundled app.
 */

export type AiMode = "fake" | "real";

/** The file in a dev data folder that says real AI was switched on (written by scripts/dev-ai.mjs). */
export const DEV_AI_FILE = "dev-ai.json";

/** The stand-in Codex / Claude Code. */
export const FAKE_AI_BIN = join(REPO_ROOT, "scripts", "fake-ai.mjs");

/** A data folder made for development: one inside a `.aicut-dev` folder, run from the source (not the installed app). */
export const isDevData = (root: string = DATA_ROOT, bundled: boolean = BUNDLED): boolean => !bundled && root.split(/[\\/]/).includes(".aicut-dev");

/** What a dev folder's switch file says (written by scripts/dev-ai.mjs); nothing when there is none. */
function switches(root: string): { mode?: string; paid?: string } {
  try {
    return JSON.parse(readFileSync(join(root, DEV_AI_FILE), "utf8")) as { mode?: string; paid?: string };
  } catch {
    return {}; // no file (the default) or one that cannot be read: both mean fake, the safe side
  }
}

/** fake in a dev data folder unless real AI was switched on there; real anywhere else. Read on every call: no restart. */
export function aiMode(root: string = DATA_ROOT, bundled: boolean = BUNDLED): AiMode {
  if (!isDevData(root, bundled)) return "real";
  return switches(root).mode === "real" ? "real" : "fake";
}

/**
 * 花钱的配音和生成（after a dev folder read a line with a real cloned voice）: in a dev data
 * folder they are not done for real unless switched on — voices read a silent stand-in, generation and cloning are
 * refused before anything is counted. `paid` in the switch file decides; without it, it follows `mode`. Real anywhere
 * else, and in a bundled app, whatever a file says. Read on every call: no restart. Independent of the window gate.
 */
export function paidMode(root: string = DATA_ROOT, bundled: boolean = BUNDLED): AiMode {
  if (!isDevData(root, bundled)) return "real";
  const s = switches(root);
  return (s.paid ?? s.mode) === "real" ? "real" : "fake";
}

/** The command that turns paid voices and generation on for a dev folder. */
export const paidOnCommand = (root: string = DATA_ROOT): string => `node scripts/dev-ai.mjs real ${root} paid`;

/** Marks a voice read by the stand-in, after the voice's name. */
export const STAND_IN_MARK = "（开发替身）";

export class PaidOffInDev extends Error {
  readonly code = "dev_paid_off";
}

/**
 * Throw before anything is counted when `what` would spend money in a dev folder running stand-ins (cloning a voice,
 * a generation). The message names the full command, and that it spends real money.
 */
export function refusePaidInDev(what: string, root: string = DATA_ROOT, bundled: boolean = BUNDLED): void {
  if (paidMode(root, bundled) === "real") return;
  throw new PaidOffInDev(`开发数据目录里${what}默认不真做（会花钱）。要真做（会真的花钱，先估好花费）：运行 ${paidOnCommand(root)}，做完运行 node scripts/dev-ai.mjs fake ${root} paid 切回`);
}

let saidStandIn = false;
/** Say once in the terminal that paid voices read stand-ins here. */
export function sayStandIn(root: string = DATA_ROOT): void {
  if (saidStandIn) return;
  saidStandIn = true;
  process.stdout.write(`开发数据目录 ${root}：花钱的配音用替身（一段很轻的提示音，声音名带「${STAND_IN_MARK}」，不记账）。要真读：${paidOnCommand(root)}\n`);
}

/** About how long a line reads: Chinese about 4.5 characters a second, other words about 2.6 a second; at least 1 s. */
export function standInSeconds(text: string): number {
  const han = (text.match(/\p{Script=Han}/gu) ?? []).length;
  const words = text.replace(/\p{Script=Han}/gu, " ").split(/\s+/).filter((w) => /\p{L}|\p{N}/u.test(w)).length;
  return Math.max(1, Math.round((han / 4.5 + words / 2.6) * 10) / 10);
}

/**
 * The stand-in a paid voice reads in a dev folder: a quiet 440 Hz tone (about −30 dBFS) of `seconds`, 16-bit mono WAV.
 * Not silence: the hub trims silence off every line (voices/lines.ts), which would leave nothing.
 */
export function standInWav(seconds: number, rate = 48_000): Buffer {
  const samples = Math.max(1, Math.round(seconds * rate));
  const data = samples * 2;
  const b = Buffer.alloc(44 + data);
  b.write("RIFF", 0, "ascii");
  b.writeUInt32LE(36 + data, 4);
  b.write("WAVE", 8, "ascii");
  b.write("fmt ", 12, "ascii");
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); // PCM
  b.writeUInt16LE(1, 22); // mono
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36, "ascii");
  b.writeUInt32LE(data, 40);
  for (let i = 0; i < samples; i++) b.writeInt16LE(Math.round(1000 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2);
  return b;
}

/**
 * Added to a paid voice's cache key while it reads stand-ins, so a stand-in is never taken for the real line once paid
 * voices are switched on (and the other way round). Empty for free voices and when paid voices are real.
 */
export const standInKey = (paid: boolean, root: string = DATA_ROOT, bundled: boolean = BUNDLED): string =>
  paid && paidMode(root, bundled) === "fake" ? "-standin" : "";

let said: AiMode | null = null;
/** Say in the terminal, once per change, which AI a dev data folder runs (real loudly: it spends). */
export function sayAiMode(mode: AiMode, root: string = DATA_ROOT): void {
  if (said === mode || !isDevData(root)) return;
  said = mode;
  if (mode === "fake") {
    process.stdout.write(`开发数据目录 ${root}：用假 AI（不调真模型、不花额度）。要真 AI：node scripts/dev-ai.mjs real ${root}\n`);
  } else {
    process.stderr.write(`\n\x1b[41m\x1b[97m ⚠ 真 AI 已打开 \x1b[0m 开发数据目录 ${root} 的 AI 调用会花 Codex / Claude 的额度和流量。看完效果切回：node scripts/dev-ai.mjs fake ${root}\n\n`);
  }
}

/** The binary to start for an agent: the stand-in in a dev data folder running fake AI, else what `real` resolves. */
export function devAiBinary(): string | null {
  const mode = aiMode();
  sayAiMode(mode);
  return mode === "fake" ? FAKE_AI_BIN : null;
}
