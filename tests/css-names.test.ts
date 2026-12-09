import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { count, cssFiles, lint, overBaseline, prefixesFor, readBaseline, readRepo } from "./css-lint.ts";

/**
 * 样式类名是全局的。`.cv` 是字幕（src/web/styles/app.css 的 CaptionView）：2026-11-11 画布的根容器也叫了 `.cv`，
 * 它的底色、overflow、position 就落到了预览和成片里每一条字幕上（圆角胶囊外面多出一块方的底色）。
 * 别的样式文件不许给 `.cv` 本身写规则，只能在自己的容器里用它（`.sp-cap .cv`）。
 *
 * 2026-11-13 扩到所有样式（src/web/**、src/workbenches/**，棘轮，基线在 tests/css-baseline.json）：
 * - 自己定义的类带本目录的前缀（工作台是 `wb-<id>-`，其余见 tests/css-lint.ts 的 PREFIXES）；
 * - 不给共享类（app.css、components.css、src/web/ui/** 里的）单独写规则——首页的 `.grain` 被 scenes.css
 *   的同名规则盖上一层 32% 的噪点，就是这么来的；
 * - 同一个类不在两个目录的样式文件里各自定义。
 */

const ROOT = join(import.meta.dirname, "..");
const WEB = join(ROOT, "src/web");
const OWNER = "src/web/styles/app.css";

/** selectors whose first compound is the bare `.cv` (`.cv {`, `.cv.x`, `.cv .y`, `:root[…] .cv`), comments dropped */
function rulesOnCaptionRoot(css: string): string[] {
  const out: string[] = [];
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{/g)) {
    for (const selector of m[1]!.split(",").map((s) => s.trim())) {
      const first = selector.replace(/^:root(\[[^\]]*\])?\s+/, "");
      if (/^\.cv(?![\w-])/.test(first)) out.push(selector);
    }
  }
  return out;
}

const NAME_RULES = ["prefix", "global-override", "class-dup"] as const;

describe("样式类名不相撞", () => {
  it("只有 app.css 给字幕的 .cv 写规则（含各工作台）", () => {
    const offenders = cssFiles().filter((f) => f !== OWNER).flatMap((f) => rulesOnCaptionRoot(readFileSync(join(ROOT, f), "utf8")).map((s) => `${f}: ${s}`));
    expect(offenders).toEqual([]);
    // the workbenches' styles are scanned too (the pro ones are in private/workbenches when the checkout has them)
    if (existsSync(join(ROOT, "private/workbenches"))) expect(cssFiles().some((f) => f.startsWith("private/workbenches/"))).toBe(true);
    // the pro workbenches are in private/workbenches when the checkout has them
    expect(cssFiles().every((f) => f.startsWith("src/") || f.startsWith("private/workbenches/"))).toBe(true);
    expect(WEB.endsWith("src/web")).toBe(true);
  });

  it("认得出撞名的写法，也放过在自己容器里用的", () => {
    expect(rulesOnCaptionRoot(".cv { background: red }\n:root[data-theme=\"light\"] .cv { color: blue }\n.cv.tool-hand .x { }")).toHaveLength(3);
    expect(rulesOnCaptionRoot(".sp-cap .cv { white-space: nowrap }\n.cv-box { }\n/* .cv { } */")).toEqual([]);
  });

  it("每个样式文件都登记了前缀（新目录加样式时在 tests/css-lint.ts 的 PREFIXES 里加一行）", () => {
    const shared = ["src/web/styles/app.css", "src/web/styles/tokens.css", "src/web/components/components.css"];
    expect(cssFiles().filter((f) => !shared.includes(f) && !f.startsWith("src/web/ui/") && !prefixesFor(f))).toEqual([]);
  });

  it("前缀、共享类、重复定义：没有哪个文件比基线多", () => {
    const findings = lint(readRepo());
    expect(overBaseline(readBaseline(), count(findings), NAME_RULES, findings)).toEqual([]);
  });

  it("认得出三种撞名", () => {
    const files = new Map([
      ["src/web/styles/app.css", ".grain::before { opacity: 0.02 } .btn { } .btn.primary { }"],
      ["src/web/scenes/scenes.css", ".grain { opacity: 0.32 } .sc-sky .btn { } .sc-sky { }"],
      ["private/workbenches/clips/web/clips.css", ".wb-clips .card { } .wb-clips-card .btn.primary { } .wb-clips { }"],
      ["private/workbenches/remix/web/remix.css", ".card { }"],
      ["src/web/canvas/canvas.css", ".card:hover { }"],
    ]);
    const got = lint(files).filter((f) => (NAME_RULES as readonly string[]).includes(f.rule)).map((f) => `${f.file.split("/").pop()} ${f.rule} ${f.detail.split("：")[0]}`);
    expect(got.sort()).toEqual([
      "canvas.css class-dup .card",
      "canvas.css prefix .card",
      "clips.css prefix .card",
      "remix.css class-dup .card",
      "remix.css prefix .card",
      "scenes.css global-override .grain",
    ]);
  });
});
