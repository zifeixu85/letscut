import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Preview, export and the 剪映 draft take a clip's sound fades from one place (src/core/seams.ts), so they agree. */
const ROOT = join(import.meta.dirname, "..");
const OUTPUTS = ["src/server/render.ts", "src/jianying/draft.ts", "src/web/preview/MediaLayer.tsx"];

describe("seam fades: one source for the three outputs", () => {
  it.each(OUTPUTS)("%s takes its sound fades from core/seams.ts", (file) => {
    const code = readFileSync(join(ROOT, file), "utf8");
    expect(code).toMatch(/from "(\.\.\/)+core\/seams\.ts"/);
    expect(code).toMatch(/\b(audioFades|trackAudioFades)\(/);
  });
});
