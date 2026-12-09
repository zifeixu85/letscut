import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { PRODUCT } from "../core/product.ts";
import { exe } from "./media-tools.ts";

/**
 * Two layouts: the source checkout (tsx src/...) and the packaged app, where server.mjs / mcp.mjs live in
 * Contents/Resources/app/dist/app and the heavy resources sit in Contents/Resources/{web,sfx,asr,bin}.
 */
export const BUNDLED = existsSync(join(import.meta.dirname, "server.mjs"));
export const REPO_ROOT = resolve(import.meta.dirname, "../..");
const RES = resolve(import.meta.dirname, "../../..");
const pick = (bundled: string, dev: string) => (BUNDLED ? join(RES, bundled) : join(REPO_ROOT, dev));
/** A resource file: in the packaged app's Resources, or in the checkout. */
export const resourcePath = pick;

export const PORT = Number(process.env.AICUT_PORT ?? 4719);
export const HOST = "127.0.0.1";
/** ~/Movies/<data folder> (src/core/product.ts: it does not follow a product rename) */
export const DATA_ROOT = process.env.AICUT_HOME ?? join(homedir(), "Movies", PRODUCT.storage.dataDir);
export const PROJECTS_DIR = join(DATA_ROOT, "projects");
export const CACHE_DIR = join(DATA_ROOT, "cache");
export const EXPORTS_DIR = join(DATA_ROOT, "exports");
export const SFX_DIR = process.env.AICUT_SFX_DIR ?? pick("sfx", "resources/builtin-sfx/kenney-interface-v1");
export const WHISPER_DIR = process.env.AICUT_WHISPER_DIR ?? pick("asr", ".tmp/local-asr-package-resources/local-asr");
/** made tidy once (resolve): code that compares paths against it must not trip over "//" or a trailing "/" */
export const WEB_DIST = resolve(process.env.AICUT_WEB_DIST ?? pick("web", "dist/web"));
/** fonts shipped with the app (Arabic); system fonts are found by libass through CoreText */
export const FONTS_DIR = process.env.AICUT_FONTS_DIR ?? pick("fonts", "resources/fonts");
export const MODELS_DIR = process.env.AICUT_MODELS_DIR ?? pick("models", "resources/models");
/**
 * FFmpeg / ffprobe: the LGPL build (scripts/build-ffmpeg-lgpl.sh) in Resources/bin of the app, and in bin/ of the
 * checkout once scripts/prepare-resources.mjs has run, so development uses what ships. Undefined when absent.
 */
const binary = (name: string) => {
  const file = pick(join("bin", name), join("bin", name));
  return existsSync(file) ? file : undefined;
};
export const BUNDLED_FFMPEG = binary(exe("ffmpeg"));
export const BUNDLED_FFPROBE = binary(exe("ffprobe"));
/** on-device picture and sound analysis (native/aicut-vision, macOS system frameworks only) */
export const VISION_BIN = process.env.AICUT_VISION ?? pick("bin/aicut-vision", "bin/aicut-vision");
/** optional add-ons downloaded on demand (models, tools), one folder each */
export const PACKS_DIR = join(DATA_ROOT, "packs");
export const JIANYING_APP = process.env.AICUT_JIANYING_APP ?? "/Applications/VideoFusion-macOS.app";
export const JIANYING_DRAFTS = process.env.AICUT_JIANYING_DRAFTS ?? join(homedir(), "Movies", "JianyingPro", "User Data", "Projects", "com.lveditor.draft");
export const BASE_URL = `http://${HOST}:${PORT}`;

/**
 * The checkout's tsx, for runs from source: node_modules/.bin/tsx, which on Windows is a .cmd shim a program started
 * without a shell cannot run, so there its own CLI script under this Node instead.
 */
export function devTsx(platform: NodeJS.Platform, underElectron: boolean): { command: string; pre: string[]; env: Record<string, string> } {
  if (platform !== "win32") return { command: join(REPO_ROOT, "node_modules/.bin/tsx"), pre: [], env: {} };
  // started by the desktop app from source (pnpm desktop) this runtime is Electron: told to be Node, or it opens a window
  return { command: process.execPath, pre: [join(REPO_ROOT, "node_modules/tsx/dist/cli.mjs")], env: underElectron ? { ELECTRON_RUN_AS_NODE: "1" } : {} };
}
export const DEV_TSX = devTsx(process.platform, Boolean(process.versions.electron));
/** The checkout's Electron binary, for the offscreen renderers run from source. */
export const DEV_ELECTRON = join(REPO_ROOT, process.platform === "win32" ? "node_modules/electron/dist/electron.exe" : "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");

/**
 * How to start the aicut MCP server as a child process (for the in-app Codex / Claude agents). From source it runs under
 * tsx in the AI's working folder, which the AI can write: tsx is given the checkout's own tsconfig.json, or it would
 * follow the `paths` of one written there and import whatever file it names (agent-config-guard.ts).
 */
export function mcpLaunch(): { command: string; args: string[]; env: Record<string, string> } {
  if (BUNDLED) return { command: process.execPath, args: [join(import.meta.dirname, "mcp.mjs")], env: { ELECTRON_RUN_AS_NODE: "1" } };
  return { command: DEV_TSX.command, args: [...DEV_TSX.pre, "--tsconfig", join(REPO_ROOT, "tsconfig.json"), join(REPO_ROOT, "src/mcp/index.ts")], env: DEV_TSX.env };
}
