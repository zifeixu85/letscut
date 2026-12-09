import { readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { REASONING_EFFORTS } from "../core/agent-effort.ts";
import { EXTERNAL_FOLLOW_TOPIC, type ExternalFollowSetting } from "../core/external-follow.ts";
import { jsonFile } from "./base/json-file.ts";
import { live } from "./base/live.ts";
import { BUNDLED, DATA_ROOT } from "./config.ts";
import { setLangPref } from "./base/words.ts";

/** The app settings, one file for every workbench (split out of services.ts 2026-11-13). */

/** App-level settings (agent choice, library folders). */
export const AppSettings = z.object({
  agent: z.enum(["codex", "claude"]).default("codex"),
  codexPath: z.string().optional(),
  claudePath: z.string().optional(),
  codexModel: z.string().optional(),
  claudeModel: z.string().optional(),
  musicFolders: z.array(z.string()).default([]),
  theme: z.enum(["dark", "light", "system"]).default("dark"),
  /** interface language (docs/i18n.md): follow the system, or always Chinese / English */
  language: z.enum(["system", "zh", "en"]).default("system"),
  /** how hard the in-app AI thinks, for both runtimes (core/agent-effort.ts); unset = high */
  reasoningEffort: z.enum(REASONING_EFFORTS).optional(),
  /** the in-app AI may search the web and read pages (Codex live web search, Claude WebSearch / WebFetch) */
  webAccess: z.boolean().default(true),
  followExternalAgent: z.boolean().default(true),
  /** the Chinese voiceover voice: `clone:<profile>` (the user's own cloned voice), a macOS voice or `platform:<model>::<voice>`; empty = own voice when available */
  voiceDefault: z.string().max(200).optional(),
  /** service for the cloned voice (minimax / cosyvoice) */
  voiceProvider: z.string().max(40).optional(),
  /** default voice of each foreign language (设置 › 配音): market code (en-US, ja-JP…) → a voice id as for voiceDefault */
  voiceDefaults: z.record(z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/), z.string().min(1).max(200)).optional(),
  /** 平台 address for video / image generation (default: this build's platform, src/core/edition; none in the share build); the key is in the Keychain */
  platformUrl: z.string().url().optional(),
  /** what the in-app AI's own shell may do in every workbench: open = network and installs in its folder, limited = offline (the user's files stay read-only either way) */
  aiAccess: z.enum(["open", "limited"]).default("open"),
  /** each workbench's own options, by workbench id (written by its settings page, read by the workbench) */
  workbenches: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
  /** default export settings (剪映-style; src/server/encode.ts): short side, fps, codec, 清晰度, container; unset = follow the project */
  exportVideo: z.object({
    resolution: z.number().int().min(240).max(4320).optional(),
    fps: z.number().min(1).max(120).optional(),
    codec: z.enum(["h264", "hevc"]).default("h264"),
    quality: z.enum(["low", "recommended", "high"]).default("recommended"),
    format: z.enum(["mp4", "mov"]).default("mp4"),
  }).default({ codec: "h264", quality: "recommended", format: "mp4" }),
  /** where finished videos are saved (src/server/delivery.ts); unset = the Downloads folder */
  exportDir: z.string().max(4096).optional(),
  /** spending limits for AI generation, in platform credits (1 元 = 10 积分); 0 turns generation off */
  generationMaxPerCall: z.number().min(0).max(100_000).default(200),
  generationMaxPerDay: z.number().min(0).max(1_000_000).default(600),
});
export type AppSettings = z.infer<typeof AppSettings>;

const SETTINGS_FILE = join(DATA_ROOT, "settings.json");

/**
 * Codex's own folder (its config.toml, its models_cache.json): CODEX_HOME when set, as Codex itself reads it, else
 * ~/.codex. Tests (tests/arch-setup-all.ts sets AICUT_TEST_CODEX_HOME) never read the user's real one: while HOME is still
 * his own home, an empty temp folder stands in; a test that points HOME elsewhere keeps that home's .codex. A packaged
 * app ignores the switch (a test's answer depended on the model in his real config).
 */
export function codexHome(): string {
  if (process.env.CODEX_HOME) return process.env.CODEX_HOME;
  const forTests = process.env.AICUT_TEST_CODEX_HOME;
  if (forTests && !BUNDLED && homedir() === userInfo().homedir) return forTests;
  return join(homedir(), ".codex");
}

/** The model in the user's own Codex config. Our calls run with --ignore-user-config, so it has to be passed with -m. */
export function userCodexModel(): string | undefined {
  try {
    const cfg = readFileSync(join(codexHome(), "config.toml"), "utf8");
    return /^model\s*=\s*"([^"]+)"/m.exec(cfg)?.[1];
  } catch {
    return undefined;
  }
}

/**
 * The settings file (src/server/base/json-file.ts). A field that no longer fits (an old value, a hand edit) is dropped
 * on its own and the rest kept: one bad field used to turn every setting back into its default, and the next save then
 * wrote those defaults over the file (2026-11-13 review). A file that cannot be read at all is kept as a copy beside the
 * new one. Saves are one at a time: two pages saving at once would each write back what they had read.
 * Version 1 = the shape as of 2026-11-13 (files written before carry no version and need no change).
 */
const settingsFile = jsonFile<AppSettings>({
  path: SETTINGS_FILE,
  schema: AppSettings,
  fallback: () => AppSettings.parse({}),
  recover: "drop-fields",
  version: 1,
});

export async function readSettings(): Promise<AppSettings> {
  return settingsFile.read();
}

export async function writeSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const next = await settingsFile.update((settings) => AppSettings.parse({ ...settings, ...patch }));
  // the language the server's own sentences use (base/words.ts) follows the choice right away
  setLangPref(next.language);
  if (patch.followExternalAgent !== undefined) {
    live.publish(EXTERNAL_FOLLOW_TOPIC, { type: "external-follow-setting", enabled: next.followExternalAgent } satisfies ExternalFollowSetting);
  }
  return next;
}

