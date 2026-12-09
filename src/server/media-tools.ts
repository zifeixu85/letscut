import { delimiter, join } from "node:path";

/**
 * Which FFmpeg / ffprobe the app runs. No npm FFmpeg package is
 * used: those download GPL + nonfree builds, which an Apache-2.0 app may not ship. In order:
 *
 * 1. `AICUT_FFMPEG` / `AICUT_FFPROBE`: the one the user named.
 * 2. the LGPL build that ships (Resources/bin in the app; bin/ in a checkout once scripts/prepare-resources.mjs ran).
 * 3. the LGPL build scripts/build-ffmpeg-lgpl.sh made (`.aicut-dev/ffmpeg-lgpl`, or AICUT_FFMPEG_LGPL).
 * 4. one on the system: PATH, then Homebrew's places (an app opened from Finder has a short PATH).
 * 5. none: the bare name, and MEDIA_TOOL_HELP says how to get one.
 */

export type MediaTool = "ffmpeg" | "ffprobe";

/** A program's file name on this system: `name.exe` on Windows, the name itself elsewhere. */
export const exe = (name: string, platform: NodeJS.Platform = process.platform): string => (platform === "win32" ? `${name}.exe` : name);

export interface ToolPlaces {
  /** the user's own choice (AICUT_FFMPEG / AICUT_FFPROBE) */
  env?: string;
  /** the shipped LGPL build, already known to exist */
  bundled?: string;
  /** the folder scripts/build-ffmpeg-lgpl.sh writes (its bin/ holds the tools) */
  devBuild: string;
  /** the PATH to look through */
  path: string | undefined;
  exists: (path: string) => boolean;
}

export interface FoundTool { path: string; from: "env" | "bundled" | "dev-build" | "system" | "missing" }

const SYSTEM_PLACES = ["/opt/homebrew/bin", "/usr/local/bin"];

export function findMediaTool(name: MediaTool, at: ToolPlaces): FoundTool {
  if (at.env) return { path: at.env, from: "env" };
  if (at.bundled) return { path: at.bundled, from: "bundled" };
  const built = join(at.devBuild, "bin", exe(name));
  if (at.exists(built)) return { path: built, from: "dev-build" };
  const dirs = [...(at.path ?? "").split(delimiter).filter(Boolean), ...SYSTEM_PLACES];
  for (const dir of dirs) {
    const file = join(dir, exe(name));
    if (at.exists(file)) return { path: file, from: "system" };
  }
  return { path: name, from: "missing" };
}

/** Said once when no FFmpeg was found: for whoever runs the app from source. */
export const MEDIA_TOOL_HELP = [
  "No FFmpeg found. Any one of these works:",
  "  - build the LGPL one the app ships: scripts/build-ffmpeg-lgpl.sh (about 10 minutes the first time; it lands in .aicut-dev/ffmpeg-lgpl and is used from there)",
  "  - install one with Homebrew: brew install ffmpeg",
  "  - point AICUT_FFMPEG and AICUT_FFPROBE at ones you have",
].join("\n");
