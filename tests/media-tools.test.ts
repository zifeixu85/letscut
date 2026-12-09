import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findMediaTool, MEDIA_TOOL_HELP } from "../src/server/media-tools.ts";

/**
 * Which FFmpeg the app runs (open-source readiness A4). The npm FFmpeg packages download GPL + nonfree builds that may
 * not ship with an Apache-2.0 app, so none of them is a dependency any more; the app runs, in order: the one the user
 * named, the LGPL build that ships (bin/ in a checkout, Resources/bin in the app), the LGPL build made by
 * scripts/build-ffmpeg-lgpl.sh (.aicut-dev/ffmpeg-lgpl), an FFmpeg on the system, and otherwise says how to get one.
 */

const ROOT = join(import.meta.dirname, "..");
const at = (have: string[], more: Partial<Parameters<typeof findMediaTool>[1]> = {}) => ({
  devBuild: "/repo/.aicut-dev/ffmpeg-lgpl", path: "/usr/bin:/bin", exists: (p: string) => have.includes(p), ...more,
});

describe("finding FFmpeg", () => {
  it("the one the user named comes first", () => {
    expect(findMediaTool("ffmpeg", at([], { env: "/x/ffmpeg", bundled: "/repo/bin/ffmpeg" }))).toEqual({ path: "/x/ffmpeg", from: "env" });
  });

  it("then the LGPL build that ships, then the one scripts/build-ffmpeg-lgpl.sh made", () => {
    expect(findMediaTool("ffmpeg", at(["/repo/.aicut-dev/ffmpeg-lgpl/bin/ffmpeg"], { bundled: "/repo/bin/ffmpeg" }))).toEqual({ path: "/repo/bin/ffmpeg", from: "bundled" });
    expect(findMediaTool("ffprobe", at(["/repo/.aicut-dev/ffmpeg-lgpl/bin/ffprobe", "/opt/homebrew/bin/ffprobe"]))).toEqual({ path: "/repo/.aicut-dev/ffmpeg-lgpl/bin/ffprobe", from: "dev-build" });
  });

  it("then one on the system: PATH first, then Homebrew's places even when PATH lacks them (apps opened from Finder)", () => {
    expect(findMediaTool("ffmpeg", at(["/usr/bin/ffmpeg", "/opt/homebrew/bin/ffmpeg"]))).toEqual({ path: "/usr/bin/ffmpeg", from: "system" });
    expect(findMediaTool("ffmpeg", at(["/opt/homebrew/bin/ffmpeg"], { path: undefined }))).toEqual({ path: "/opt/homebrew/bin/ffmpeg", from: "system" });
    expect(findMediaTool("ffmpeg", at(["/usr/local/bin/ffmpeg"], { path: "" }))).toEqual({ path: "/usr/local/bin/ffmpeg", from: "system" });
  });

  it("none at all: the bare name, and a message that says how to get one", () => {
    expect(findMediaTool("ffmpeg", at([]))).toEqual({ path: "ffmpeg", from: "missing" });
    expect(MEDIA_TOOL_HELP).toMatch(/build-ffmpeg-lgpl\.sh/);
    expect(MEDIA_TOOL_HELP).toMatch(/brew install ffmpeg/);
    expect(MEDIA_TOOL_HELP).toMatch(/AICUT_FFMPEG/);
  });
});

/** npm packages that download an FFmpeg built with GPL or nonfree parts */
const GPL_FFMPEG = [/^@ffmpeg-installer\//, /^@ffprobe-installer\//, /^ffmpeg-static$/, /^ffprobe-static$/];

describe("no GPL FFmpeg comes with the app", () => {
  it("is not a dependency of any kind, nor allowed to run install scripts", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
    const names = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].flatMap((k) => Object.keys(pkg[k] ?? {}));
    expect(names.filter((n) => GPL_FFMPEG.some((re) => re.test(n)))).toEqual([]);
    const workspace = readFileSync(join(ROOT, "pnpm-workspace.yaml"), "utf8");
    expect(workspace).not.toMatch(/ffmpeg-installer|ffprobe-installer|ffmpeg-static|ffprobe-static/);
  });

  it("is not in the lockfile", () => {
    const lock = readFileSync(join(ROOT, "pnpm-lock.yaml"), "utf8");
    expect(lock).not.toMatch(/@ffmpeg-installer|@ffprobe-installer|\bffmpeg-static\b|\bffprobe-static\b/);
  });

  it("is not named by the app's code or build scripts", () => {
    const named: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(m?[jt]sx?|ya?ml|json)$/.test(e) && /ffmpeg-installer|ffprobe-installer|ffmpeg-static|ffprobe-static/.test(readFileSync(p, "utf8"))) named.push(p.slice(ROOT.length + 1));
      }
    };
    for (const d of ["src", "scripts"]) if (existsSync(join(ROOT, d))) walk(join(ROOT, d));
    for (const f of ["electron-builder.yml", "electron-builder.share.yml"]) if (existsSync(join(ROOT, f)) && /ffmpeg-installer/.test(readFileSync(join(ROOT, f), "utf8"))) named.push(f);
    expect(named).toEqual([]);
  });
});
