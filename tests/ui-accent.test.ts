import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ACCENT_IDS, accentFor, readAccentPref } from "../src/web/ui/accent.ts";
import { WORKBENCHES } from "../src/workbenches/registry.ts";

/** 主题色：颜色只从注册表和设置来，每个预设在 tokens.css 里都有亮暗两套 */
describe("主题色", () => {
  it("每个工作台的默认色都是预设，按设计稿分配", () => {
    const colors = Object.fromEntries(WORKBENCHES.map((w) => [w.id, w.color]));
    // the pro workbenches are in private/: each one installed has its colour
    const planned: Record<string, string> = { editor: "tangerine", package: "cobalt", localize: "teal", clips: "olive", remix: "rose" };
    expect(colors).toMatchObject(Object.fromEntries(Object.entries(planned).filter(([id]) => id === "editor" || id in colors)));
    for (const w of WORKBENCHES) expect(ACCENT_IDS).toContain(w.color);
  });

  it("tokens.css 给每个预设都写了暗色和亮色", () => {
    const css = readFileSync(join(import.meta.dirname, "../src/web/styles/tokens.css"), "utf8");
    for (const id of ACCENT_IDS) {
      expect(css).toContain(`:root[data-accent="${id}"], [data-accent="${id}"]`);
      expect(css).toContain(`:root[data-theme="light"][data-accent="${id}"], :root[data-theme="light"] [data-accent="${id}"]`);
    }
  });

  it("各用各的：默认色，或者单独换过的", () => {
    const pref = readAccentPref({ mode: "each", per: { clips: "rose" } });
    expect(accentFor("clips", "olive", pref)).toBe("rose");
    expect(accentFor("package", "cobalt", pref)).toBe("cobalt");
  });

  it("全部统一：都用挑的那一个", () => {
    const pref = readAccentPref({ mode: "one", color: "teal", per: { clips: "rose" } });
    expect(accentFor("clips", "olive", pref)).toBe("teal");
    expect(accentFor("editor", "tangerine", pref)).toBe("teal");
  });

  it("没有这个设置或值不认识时用默认", () => {
    expect(readAccentPref(undefined)).toEqual({ mode: "each", color: "tangerine", per: {} });
    expect(readAccentPref({ mode: "all", color: "purple", per: { clips: "violet", remix: "olive" } })).toEqual({ mode: "each", color: "tangerine", per: { remix: "olive" } });
  });
});
