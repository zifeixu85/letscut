import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { BRAND, BRAND_MARK, fmt, resolveLang, t, tIn, useLang } from "../src/core/i18n/index.ts";
import { pseudo } from "../src/core/i18n/pseudo.ts";
import type { Shape } from "../src/core/i18n/types.ts";
import { zh } from "../src/core/i18n/zh/index.ts";
import { en } from "../src/core/i18n/en/index.ts";
import { PRODUCT } from "../src/core/product.ts";
import { WORKBENCHES } from "../src/workbenches/registry.ts";
import { CAPTION_TEMPLATES } from "../src/core/captions.ts";
import { VISUAL_STYLES } from "../src/core/styles.ts";
import { RECOMMENDED_SKILLS } from "../src/core/skills/recommended.ts";
import { CANVAS_PRESETS } from "../src/core/project.ts";
import { FORMATS } from "../src/core/visuals/formats.ts";

describe("界面语言（docs/i18n.md）", () => {
  afterEach(() => useLang("zh"));

  it("uses this edition's name and mark in both languages and in HTML titles", () => {
    expect(BRAND).toBe(PRODUCT.name);
    expect(BRAND_MARK).toBe(PRODUCT.mark);
    expect(tIn("zh", "common.payInWindow")).toBe(`请到 ${PRODUCT.name} 窗口里确认`);
    expect(tIn("en", "common.payInWindow")).toBe(`Confirm in the ${PRODUCT.name} window`);
    for (const locale of ["zh", "en"] as const) {
      expect(tIn(locale, "settings.local.packsHint")).toContain(`/${PRODUCT.storage.dataDir}/packs`);
    }
    for (const path of ["index.html", "ui/gallery/index.html"]) {
      const html = readFileSync(new URL(`../src/web/${path}`, import.meta.url), "utf8");
      expect(html, path).toContain("<title>%PRODUCT_NAME%");
    }
  });

  it("中英文按当前语言出字，带参数的词条按参数拼整句", () => {
    useLang("zh");
    expect(t("task.queuedAt", { n: 3 })).toBe("排队中 · 第 3 个");
    expect(t("task.failed", { reason: "没网" })).toBe("没做成：没网");
    useLang("en");
    expect(t("task.queuedAt", { n: 3 })).toBe("Queued · #3");
    expect(t("task.failed", {})).toBe("Didn't work");
  });

  it("tIn 按给的语言出字，不看页面现在的语言（服务端用）", () => {
    useLang("zh");
    expect(tIn("en", "task.queuedAt", { n: 2 })).toBe("Queued · #2");
    expect(tIn("zh", "task.stop")).toBe("停止");
    expect(t("task.stop")).toBe("停止");
  });

  it("跟系统：系统首选中文就中文，否则英文；选了的就用选的", () => {
    expect(resolveLang("system", ["zh-Hans-CN", "en"])).toBe("zh");
    expect(resolveLang("system", ["en-US", "zh-CN"])).toBe("en");
    expect(resolveLang("system", ["ja-JP"])).toBe("en");
    expect(resolveLang("zh", ["en-US"])).toBe("zh");
  });

  it("表里没有的 key 显示 key 本身，不显示空白", () => {
    // @ts-expect-error: not a key
    expect(t("home.nope")).toBe("home.nope");
  });

  it("伪语言：变长、带重音、两头括号，占位符不动", () => {
    const p = pseudo("Queued {n}");
    expect(p.startsWith("[Qúéúéd {n}")).toBe(true);
    expect(p.endsWith("]")).toBe(true);
    expect(p.length).toBeGreaterThan("Queued {n}".length + 2);
  });

  it("每个区英文表和中文表的 key 一样（类型检查之外再查一遍运行时）", () => {
    for (const area of Object.keys(zh) as Array<keyof typeof zh>) {
      expect(Object.keys(en[area] as object).sort(), area).toEqual(Object.keys(zh[area]).sort());
    }
  });

  it("英文表少一个 key 编译不过", () => {
    const zhArea = { a: "甲", b: (p: { n: number }) => `${p.n}` };
    // @ts-expect-error: b is missing
    const missing = { a: "A" } satisfies Shape<typeof zhArea>;
    // @ts-expect-error: b takes { n }
    const wrong = { a: "A", b: (p: { m: string }) => p.m } satisfies Shape<typeof zhArea>;
    expect([missing, wrong]).toHaveLength(2);
  });

  it("列表和复数跟界面语言", () => {
    useLang("en");
    expect(fmt.list(["a", "b", "c"])).toBe("a, b, and c");
    expect(fmt.plural(1, { one: "clip", other: "clips" })).toBe("clip");
    expect(fmt.plural(6, { one: "clip", other: "clips" })).toBe("clips");
    useLang("zh");
    expect(fmt.list(["甲", "乙", "丙"])).toBe("甲、乙、丙");
    expect(fmt.list(["甲", "乙"])).toBe("甲、乙");
  });

  it("工作台的中文名字和说明和模块数据一样（数据给 AI 用，词条表给界面用，不许两边写岔）", () => {
    for (const w of WORKBENCHES) {
      for (const f of ["name", "tagline", "description", "audience"] as const) {
        expect((zh.workbenches as Record<string, string>)[`${w.id}.${f}`], `${w.id}.${f}`).toBe(w[f]);
      }
    }
  });

  it("内置数据的中文名和模块数据一样（catalog 区按 id 存一份给界面）", () => {
    const cat = zh.catalog as Record<string, string>;
    const lists: Array<[string, ReadonlyArray<{ id: string; name: string; hint?: string }>]> = [
      ["tpl", CAPTION_TEMPLATES], ["visual", VISUAL_STYLES],
    ];
    for (const p of CANVAS_PRESETS) for (const f of ["name", "hint"] as const) expect(cat[`canvas.${p.id}.${f}`], `canvas.${p.id}.${f}`).toBe(p[f]);
    for (const x of FORMATS) for (const f of ["name", "platforms", "hint"] as const) expect(cat[`format.${x.id}.${f}`], `format.${x.id}.${f}`).toBe(x[f]);
    for (const r of RECOMMENDED_SKILLS) {
      for (const f of ["name", "what", "use"] as const) expect(cat[`skill.${r.id}.${f}`], `skill.${r.id}.${f}`).toBe(r[f]);
    }
    for (const [kind, list] of lists) {
      for (const item of list) {
        expect(cat[`${kind}.${item.id}.name`], `${kind}.${item.id}`).toBe(item.name);
        if (kind !== "profile" && item.hint !== undefined) expect(cat[`${kind}.${item.id}.hint`], `${kind}.${item.id}.hint`).toBe(item.hint);
      }
    }
  });
});
