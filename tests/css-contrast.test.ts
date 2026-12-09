import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { contrast, oklchLightness, parseColor } from "../src/web/ui/contrast.ts";
import { blocks, cssFiles, declarations } from "./css-lint.ts";

/**
 * 实心色块上的字（`--X-ink` 压在 `--X` 上）在亮暗两套主题下都要过 4.5:1，而且是白字（定好的规矩：
 * 深色或饱和色块上的字必须是白色）。扫所有样式文件里同一条规则内成对出现的 `--X` / `--X-ink`。
 *
 * 2026-11-13 主题色定了：实心色块改用 `--accent-fill` / `--accent-fill-ink`（白字）。
 * 旧的 `--accent` / `--accent-ink` 这一对暗色下还是深色字，留给还没迁的地方（visuals.css 两处、多语言台），
 * 迁完删掉；在那之前它算已知的。KNOWN 里改好了的要删掉，测试会提醒。
 */
const KNOWN = new Set([
  "private/workbenches/localize/web/localize.css · .wb-localize, .wb-localize-modal-back, .wb-localize-tip · --accent 不是白字",
]);
/** the old pair, dark ink on the bright accent in the dark theme: allowed until its last user is migrated */
const LEGACY = (p: string): boolean => p.startsWith("src/web/styles/tokens.css · ") && p.endsWith(" · --accent 不是白字");

const ROOT = join(import.meta.dirname, "..");
const MIN = 4.5;
const WHITE_L = 0.9;
/**
 * Light fills: their ink is dark on purpose (white on amber is 2.0:1). The rule is still 4.5:1; the ink just has to
 * be dark here instead of white. Where dark text already reads, a paired token is enough.
 */
const LIGHT_FILLS = new Set(["--warn-fill"]);
const DARK_L = 0.4;

interface Pair { where: string; fill: string; ink: string }

/** `--X` / `--X-ink` pairs in one rule, `var(--y)` resolved inside that same rule */
function inkPairs(file: string, css: string): Pair[] {
  const out: Pair[] = [];
  for (const b of blocks(css)) {
    const vars = new Map(declarations(b.body).filter(([p]) => p.startsWith("--")));
    const resolve = (v: string, depth = 0): string => {
      const m = v.match(/^var\((--[\w-]+)\)$/);
      return m && depth < 4 && vars.has(m[1]!) ? resolve(vars.get(m[1]!)!, depth + 1) : v;
    };
    for (const [name, ink] of vars) {
      if (!name.endsWith("-ink")) continue;
      const base = name.slice(0, -4);
      const fill = vars.get(base);
      if (!fill) continue;
      out.push({ where: `${file} · ${b.selector.replace(/\s+/g, " ")} · ${base}`, fill: resolve(fill), ink: resolve(ink) });
    }
  }
  return out;
}

function problems(pairs: Pair[]): string[] {
  const out: string[] = [];
  for (const p of pairs) {
    const [fill, ink] = [parseColor(p.fill), parseColor(p.ink)];
    if (!fill || !ink) continue;
    const ratio = contrast(fill, ink);
    if (ratio < MIN) out.push(`${p.where} 对比度`);
    const l = oklchLightness(p.ink);
    const light = LIGHT_FILLS.has(p.where.split(" · ").pop() ?? "");
    if (l !== null && (light ? l > DARK_L : l < WHITE_L)) out.push(`${p.where} ${light ? "浅底要深字" : "不是白字"}`);
  }
  return out;
}

const allPairs = (): Pair[] => cssFiles().flatMap((f) => inkPairs(f, readFileSync(join(ROOT, f), "utf8")));

describe("实心色块上的字", () => {
  it("找得到 tokens.css 亮暗两套和五个预设的实心主色", () => {
    const where = allPairs().map((p) => p.where).filter((w) => w.includes("tokens.css") && w.endsWith("--accent-fill"));
    expect(where.some((w) => w.includes("light"))).toBe(true);
    expect(where.some((w) => w.includes("dark"))).toBe(true);
    for (const id of ["tangerine", "cobalt", "teal", "olive", "rose"]) expect(where.some((w) => w.includes(`data-accent="${id}"`))).toBe(true);
  });

  it("新加的实心色块都是白字、过 4.5:1（开工时已有的在 KNOWN 里）", () => {
    const found = problems(allPairs());
    expect(found.filter((p) => !KNOWN.has(p) && !LEGACY(p))).toEqual([]);
  });

  it("KNOWN 里改好了的要删掉", () => {
    const found = new Set(problems(allPairs()));
    // an entry for a pro workbench's styles applies only where the checkout has private/
    const here = (k: string) => !k.startsWith("private/") || existsSync(join(import.meta.dirname, "..", "private"));
    expect([...KNOWN].filter((k) => here(k) && !found.has(k))).toEqual([]);
  });

  it("状态色的实心块亮暗两套都有，过 4.5:1（琥珀是浅底深字）", () => {
    const pairs = allPairs().filter((p) => p.where.includes("tokens.css"));
    for (const name of ["--danger-fill", "--ok-fill", "--warn-fill", "--ai-fill"]) {
      const mine = pairs.filter((p) => p.where.endsWith(` · ${name}`));
      expect(mine.some((p) => p.where.includes("light")), `${name} 亮色`).toBe(true);
      expect(mine.length, `${name} 亮暗两套`).toBeGreaterThanOrEqual(2);
    }
    expect(problems(pairs.filter((p) => /--(?:danger|ok|warn|ai)-fill$/.test(p.where)))).toEqual([]);
  });

  it("对比度算得对", () => {
    const white = parseColor("#ffffff")!;
    const black = parseColor("#000000")!;
    expect(contrast(white, black)).toBeCloseTo(21, 1);
    // 设计稿的预设色：白字刚过 4.5
    expect(contrast(parseColor("oklch(56.5% 0.145 50)")!, parseColor("oklch(99% 0.01 60)")!)).toBeGreaterThan(MIN);
    // 现在亮色的主色：白字 3.6，不够
    expect(contrast(parseColor("oklch(63% 0.18 48)")!, parseColor("oklch(99% 0.01 60)")!)).toBeLessThan(MIN);
    expect(problems([{ where: "x", fill: "oklch(74% 0.165 52)", ink: "oklch(20% 0.04 52)" }])).toEqual(["x 不是白字"]);
  });
});

/**
 * 选中的样子（src/web/ui/ui.css 的 .ui-pick / .ui-pick-row / .ui-pick-tag，AI 卡片选中色也用主色）：
 * 浅主色底压在卡片底色上，上面的正文要过 4.5:1，主色描边对卡片底色要过 3:1（WCAG 1.4.11），
 * 五个预设、亮暗两套都算。浅主色底是半透明的，按浏览器的做法在 sRGB 里叠到卡片底色上再算。
 * 主色的字压在浅主色底上亮色下只有 3.9:1，不够：选中里的小标签用正文色（最后一条记着这个数，防止有人改回去）。
 */
describe("选中的样子跟着主题色，亮暗都看得清", () => {
  const css = readFileSync(join(ROOT, "src/web/styles/tokens.css"), "utf8");
  const bodies = blocks(css).map((b) => ({ selector: b.selector.replace(/\s+/g, " "), vars: new Map(declarations(b.body)) }));
  const pick = (test: (selector: string) => boolean, name: string): string => {
    const hit = bodies.filter((b) => test(b.selector) && b.vars.has(name)).pop();
    if (!hit) throw new Error(`tokens.css 里找不到 ${name}`);
    return hit.vars.get(name)!;
  };
  const alpha = (text: string): number => Number(text.match(/\/\s*([\d.]+)\s*\)$/)?.[1] ?? 1);
  const gamma = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
  const linear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  /** a translucent colour laid on an opaque one, mixed in sRGB as browsers do */
  const over = (top: string, under: string): readonly [number, number, number] => {
    const [t, u, a] = [parseColor(top)!, parseColor(under)!, alpha(top)];
    return [0, 1, 2].map((i) => linear(gamma(t[i]!) * a + gamma(u[i]!) * (1 - a))) as unknown as readonly [number, number, number];
  };

  for (const theme of ["dark", "light"] as const) {
    const isTheme = (s: string) => (theme === "light" ? s.includes('data-theme="light"') : !s.includes("light"));
    const surface = pick((s) => isTheme(s) && !s.includes("data-accent"), "--surface");
    const text = pick((s) => isTheme(s) && !s.includes("data-accent"), "--text");
    for (const id of ["tangerine", "cobalt", "teal", "olive", "rose"]) {
      it(`${theme} · ${id}`, () => {
        const mine = (s: string) => isTheme(s) && s.includes(`data-accent="${id}"`);
        const accent = pick(mine, "--accent");
        const fill = over(pick(mine, "--accent-soft"), surface);
        expect(contrast(fill, parseColor(text)!)).toBeGreaterThanOrEqual(MIN);
        expect(contrast(parseColor(surface)!, parseColor(accent)!)).toBeGreaterThanOrEqual(3);
        if (theme === "light") expect(contrast(fill, parseColor(accent)!)).toBeLessThan(MIN);
      });
    }
  }

  it("小标签选中（.chip.on，方案一）：正文色字 + 浅主色底 + 主色描边，五个预设亮暗由上面几条量过", () => {
    const app = readFileSync(join(ROOT, "src/web/styles/app.css"), "utf8");
    const rule = blocks(app).find((b) => b.selector.trim() === ".chip.on");
    const d = new Map(declarations(rule?.body ?? ""));
    expect([d.get("color"), d.get("background"), d.get("border-color")]).toEqual(["var(--text)", "var(--accent-soft)", "var(--accent)"]);
  });

  it("选中里的小标签用正文色，不用主色字", () => {
    const ui = readFileSync(join(ROOT, "src/web/ui/ui.css"), "utf8");
    const tag = blocks(ui).find((b) => b.selector.trim() === ".ui-pick-tag");
    expect(new Map(declarations(tag?.body ?? "")).get("color")).toBe("var(--text)");
  });
});

/**
 * 第三级的字（--text-3：提示、时长、说明）是最常见的小字：在每一层底色上都要过 4.5:1，亮暗两套。
 * 界面审视量出来它是对比度不够的大头：以前暗色压 --surface-2 只有 3.98，亮色压 --surface-3 3.95。
 */
describe("第三级的字在每一层底色上都看得清", () => {
  const css = readFileSync(join(ROOT, "src/web/styles/tokens.css"), "utf8");
  const theme = (light: boolean) => {
    const vars = new Map<string, string>();
    for (const b of blocks(css)) {
      const sel = b.selector.replace(/\s+/g, " ");
      if (sel.includes("data-accent") || light !== sel.includes('data-theme="light"')) continue;
      for (const [k, v] of declarations(b.body)) if (k.startsWith("--")) vars.set(k, v);
    }
    return vars;
  };
  for (const light of [true, false]) {
    it(light ? "亮色" : "暗色", () => {
      const v = theme(light);
      // --text-3 and AI violet are the two colours small text is written in most; both must read on every layer
      for (const name of ["--text-3", "--ai"]) {
        const ink = parseColor(v.get(name)!)!;
        for (const under of ["--bg", "--bg-sunken", "--surface", "--surface-2", "--surface-3"]) {
          expect(contrast(ink, parseColor(v.get(under)!)!), `${name} 压 ${under}`).toBeGreaterThanOrEqual(MIN);
        }
      }
    });
  }
  it("状态小标签的字是状态色往正文色调 60%，不是纯状态色（纯色压自己的浅底亮色只有 2.9–3.7:1）", () => {
    const app = readFileSync(join(ROOT, "src/web/styles/app.css"), "utf8");
    for (const kind of ["ok", "warn", "ai"]) {
      const rule = blocks(app).find((b) => b.selector.trim() === `.chip.${kind}`);
      expect(new Map(declarations(rule?.body ?? "")).get("color")).toBe(`color-mix(in srgb, var(--${kind}) 60%, var(--text))`);
    }
  });
});
