import { existsSync, realpathSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import type { Hono } from "hono";
import { THREE_PATH } from "../../core/visuals/three.ts";
import { BUNDLED } from "../config.ts";

/**
 * The app's own copy of three.js for motion graphics: the `three` package in development, Resources/vendor/three
 * in the packaged app (electron-builder extraResources). Only its module builds and addons are served.
 */
export function threeDir(): string | null {
  if (BUNDLED) {
    // the bundled server lives in Resources/app/dist/app
    const dir = join(resolve(import.meta.dirname, "../../.."), "vendor", "three");
    return existsSync(join(dir, "build")) ? dir : null;
  }
  try {
    // the package's main file is build/three.cjs (its package.json is not exported)
    return dirname(dirname(createRequire(import.meta.url).resolve("three")));
  } catch {
    return null;
  }
}

/**
 * A module file of the library by its path under /vendor/three/ (build/… or examples/jsm/…), or null. The real
 * path (symlinks resolved) must stay inside that folder of the package.
 */
export function threeFile(rel: string): string | null {
  const root = threeDir();
  const m = /^(build|examples\/jsm)\/[\w./-]+\.m?js$/.exec(rel);
  if (!root || !m || rel.includes("..") || rel.includes("//")) return null;
  const file = resolve(root, rel);
  if (!existsSync(file)) return null;
  try {
    const real = realpathSync(file);
    const folder = realpathSync(join(root, m[1]!));
    return real.startsWith(folder + sep) && statSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
}

export function registerThreeRoute(app: Hono): void {
  // public library code: any page may load it (the sandboxed preview iframe has an opaque origin)
  app.get(`${THREE_PATH}/*`, async (c) => {
    const file = threeFile(decodeURIComponent(c.req.path.slice(THREE_PATH.length + 1)));
    if (!file) return c.text("not found", 404);
    return c.body(await readFile(file), 200, {
      "content-type": "text/javascript; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=86400",
    });
  });
}
