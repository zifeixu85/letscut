import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error plain ESM helper without types
import { builderConfig, EDITION_SLOTS, usePrivate } from "../scripts/edition-slots.mjs";
import { DEFAULT_PLATFORM_URL, EDITION } from "../src/core/edition/index.ts";

/**
 * The open tree by default (open-source readiness A2). What only the private and the
 * commercial build carry lives in private/, which the export to the public repository leaves out. The code imports
 * an edition slot by its alias; tsc, tsx and esbuild take private/ when it is there (tsconfig paths, private first),
 * vitest and vite through scripts/edition-slots.mjs. Nothing else may reach into private/.
 */

const ROOT = join(import.meta.dirname, "..");
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");
type Slot = { private: string; open: string };
const SLOTS = EDITION_SLOTS as Record<string, Slot>;

describe("the open tree", () => {
  it("has no private code in the source: each slot's default is the open file", () => {
    for (const p of ["src/core/edition/private.ts", "src/core/edition/share.ts", "src/jianying/edition/private.ts", "src/jianying/edition/share.ts", "native/jycodec", "native/jianying-helper"]) {
      expect(existsSync(join(ROOT, p)), p).toBe(false);
    }
    expect(Object.keys(SLOTS).sort()).toEqual(["@aicut/edition-core", "@aicut/edition-jianying"]);
    for (const s of Object.values(SLOTS)) {
      expect(s.private.startsWith("private/")).toBe(true);
      expect(existsSync(join(ROOT, s.open)), s.open).toBe(true);
    }
  });

  it("tsconfig maps each slot to the private file first and the open one second, as scripts/edition-slots.mjs says", () => {
    const tsconfig = JSON.parse(read("tsconfig.json")) as { compilerOptions: { paths: Record<string, string[]> }; include: string[] };
    for (const [alias, s] of Object.entries(SLOTS)) expect(tsconfig.compilerOptions.paths[alias]).toEqual([`./${s.private}`, `./${s.open}`]);
    expect(tsconfig.include).toContain("private");
  });

  it("nothing outside private/ imports a private file by its path (only through the slots)", () => {
    const reach = /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)["'][^"']*(?:^|\/)private\/[^"']*["']/m;
    const hits: string[] = [];
    const walk = (p: string) => {
      if (statSync(p).isDirectory()) { if (!p.endsWith("node_modules")) for (const e of readdirSync(p)) walk(join(p, e)); return; }
      if (/\.(m?[jt]sx?|cjs)$/.test(p) && reach.test(readFileSync(p, "utf8"))) hits.push(p.slice(ROOT.length + 1));
    };
    for (const d of ["src", "tests", "scripts"]) walk(join(ROOT, d));
    walk(join(ROOT, "vite.config.ts"));
    expect(hits).toEqual([]);
  });

  it("the open packaging has no draft codec; with private/ the packaging config adds it", () => {
    expect(read("electron-builder.yml")).not.toContain("jycodec");
    expect(read("package.json")).not.toContain("native/jycodec");
    const config = builderConfig(ROOT, {}) as string;
    if (existsSync(join(ROOT, "private"))) {
      expect(config).toBe("private/electron-builder.private.yml");
      expect(read(config)).toMatch(/^extends: electron-builder\.yml$/m);
      expect(read(config)).toContain("from: bin/jycodec");
    } else {
      expect(config).toBe("electron-builder.yml");
    }
    expect(builderConfig(ROOT, { AICUT_NO_PRIVATE: "1" })).toBe("electron-builder.yml");
  });

  it("the slot resolves to private/ when the checkout has it, else to the open file; the tests pin their own edition", async () => {
    const real = await vi.importActual<{ EDITION_NAME: string }>("@aicut/edition-core");
    expect(real.EDITION_NAME).toBe(usePrivate(ROOT, process.env) ? "private" : "share");
    // tests/edition-setup.ts: the same edition with or without private/, a platform at a test address
    expect(EDITION).toBe(process.env.AICUT_EDITION === "share" ? "share" : "private");
    expect(DEFAULT_PLATFORM_URL === null || DEFAULT_PLATFORM_URL === "https://platform.aicut.test").toBe(true);
  });
});
