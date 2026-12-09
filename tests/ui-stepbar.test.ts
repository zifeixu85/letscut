import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { contrast, parseColor } from "../src/web/ui/contrast.ts";
import { blocks, declarations } from "./css-lint.ts";

/**
 * 步骤条三种状态要一眼分得清（选中态要一眼看得出，亮暗两套都量）。
 * 非文字的状态标记按 WCAG 1.4.11 要 ≥ 3:1，都画在步骤条的轨道（--bg-sunken）上：
 * 当前一格的主色描边、做完了的主色圈（--accent），能去的灰圈（--text-3）。五个主题色预设都算。
 */
const tokens = readFileSync(join(import.meta.dirname, "../src/web/styles/tokens.css"), "utf8");
const all = blocks(tokens).map((b) => ({ selector: b.selector.replace(/\s+/g, " "), vars: new Map(declarations(b.body)) }));
const get = (pick: (sel: string) => boolean, name: string): string => {
  const hit = all.find((b) => pick(b.selector) && b.vars.has(name));
  if (!hit) throw new Error(`没找到 ${name}`);
  return hit.vars.get(name)!;
};
const isDark = (s: string) => s.startsWith(":root, :root[data-theme=\"dark\"]");
const isLight = (s: string) => s === ":root[data-theme=\"light\"]";
const ratio = (a: string, b: string) => contrast(parseColor(a)!, parseColor(b)!);
const PRESETS = ["tangerine", "cobalt", "teal", "olive", "rose"];

describe("步骤条三种状态分得清", () => {
  for (const [theme, base] of [["暗房", isDark], ["纸面", isLight]] as const) {
    const track = get(base, "--bg-sunken");
    it(`${theme}：能去的灰圈在轨道上 ≥ 3:1`, () => {
      expect(ratio(get(base, "--text-3"), track)).toBeGreaterThanOrEqual(3);
    });
    for (const id of PRESETS) {
      it(`${theme} · ${id}：当前的描边、做完了的圈在轨道上 ≥ 3:1`, () => {
        const preset = theme === "暗房"
          ? (s: string) => s === `:root[data-accent="${id}"], [data-accent="${id}"]`
          : (s: string) => s === `:root[data-theme="light"][data-accent="${id}"], :root[data-theme="light"] [data-accent="${id}"]`;
        expect(ratio(get(preset, "--accent"), track)).toBeGreaterThanOrEqual(3);
      });
    }
  }
});
