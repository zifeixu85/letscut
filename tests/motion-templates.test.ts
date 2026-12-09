import { describe, expect, it } from "vitest";
import { libsUsed } from "../src/core/motion/libs.ts";
import { lottieIcon, LOTTIE_ICONS, type LottieIcon } from "../src/core/motion/lottie.ts";
import { buildMotionPage, lintMotionPage } from "../src/core/motion/page.ts";
import { buildTemplateShot, MOTION_TEMPLATES } from "../src/core/motion/templates/index.ts";
import { beatTimes, makeCtx, MIN_TEXT_PX } from "../src/core/motion/templates/kit.ts";
import { texToHtml } from "../src/core/motion/tex.ts";
import { luminance, motionTheme, MOTION_THEMES, withBrand } from "../src/core/motion/themes.ts";
import { platformZones } from "../src/core/safe-area.ts";

const SIZES = [{ width: 1080, height: 1920 }, { width: 1920, height: 1080 }, { width: 1080, height: 1080 }];

describe("知识讲解模板", () => {
  it("每个模板的示例参数都能做出页面，时刻都在镜头里，第一帧是封面", () => {
    for (const t of MOTION_TEMPLATES) {
      for (const size of SIZES) {
        for (const theme of MOTION_THEMES) {
          const built = buildTemplateShot(t.id, t.example, { size, seconds: t.seconds, theme: theme.id });
          expect(built.html, t.id).toContain("window.render");
          expect(built.marks[0], t.id).toMatchObject({ at: 0, kind: "cover" });
          for (const m of built.marks) expect(m.at >= 0 && m.at < t.seconds, `${t.id} ${m.label} ${m.at}`).toBe(true);
          // 页面声明的库就是模板说用到的库
          expect(new Set(libsUsed(built.html)), t.id).toEqual(new Set(t.libs));
        }
      }
    }
  });

  it("参数不对时说清是哪一项", () => {
    expect(() => buildTemplateShot("flow", { steps: [] }, { size: SIZES[0]!, seconds: 5 })).toThrow(/因果链.*steps/);
    expect(() => buildTemplateShot("nope", {}, { size: SIZES[0]!, seconds: 5 })).toThrow(/没有这个代码动画模板/);
  });

  it("竖屏的字够大，安全区避开平台的按钮和文案区", () => {
    const tall = makeCtx({ width: 1080, height: 1920 }, 5, motionTheme());
    expect(tall.type.small).toBeGreaterThanOrEqual(MIN_TEXT_PX);
    expect(tall.type.body).toBeGreaterThanOrEqual(56);
    expect(tall.type.huge).toBeLessThanOrEqual(128);
    const { x, y, w, h } = tall.safe;
    for (const z of platformZones({ width: 1080, height: 1920 })) {
      const [l, t, r, b] = z.box;
      const overlaps = x < r && x + w > l && y < b && y + h > t;
      expect(overlaps, z.name).toBe(false);
    }
  });

  it("节拍时间：给了就用，没给就均匀排开并留出停住的时间", () => {
    expect(beatTimes([1, undefined, 3], 6)).toEqual([1, expect.any(Number), 3]);
    const even = beatTimes([undefined, undefined, undefined], 6, 0.4, 1.2);
    expect(even[0]).toBe(0.4);
    expect(even[2]).toBeCloseTo(4.8);
  });

  it("风格：主色上的字是白色；品牌色当主色", () => {
    for (const t of MOTION_THEMES) {
      expect(t.onMain).toBe("#FFFFFF");
      expect(luminance(t.main)).toBeLessThan(0.6);
    }
    const brand = withBrand(motionTheme("paper"), ["#d97757"]);
    expect(brand.main).toBe("#D97757");
    expect(withBrand(motionTheme(), ["#FFE600"]).onMain).toBe("#111111");
    expect(motionTheme("纸上推演").id).toBe("paper");
  });
});

describe("页面与写法检查", () => {
  it("运行时在所有脚本之前，库放在 body 一开头", () => {
    const page = buildMotionPage("<div id=a></div><script>const { animate } = anime; motion.anime(animate('#a', { x: 10, autoplay: false }));</script>", { width: 100, height: 100 });
    expect(page.libs).toEqual(["anime"]);
    const html = page.html;
    expect(html.indexOf("window.__motionConfig")).toBeLessThan(html.indexOf("aicut://motion/vendor/anime.js"));
    expect(html.indexOf("<body>")).toBeLessThan(html.indexOf("aicut://motion/vendor/anime.js"));
    const three = buildMotionPage('<script type="module">import * as THREE from "three"; window.render = () => {};</script>', { width: 100, height: 100 });
    expect(three.three && three.gpu).toBe(true);
    expect(three.html).toContain('"three":"aicut://motion/vendor/three/build/three.module.js"');
  });

  it("提醒不可复现的写法", () => {
    const rules = (s: string) => lintMotionPage(s).map((n) => n.rule);
    expect(rules("d3.select('svg').transition().duration(500)")).toContain("d3-transition");
    expect(rules("anim.play()")).toContain("play");
    expect(rules("lottie.loadAnimation({ autoplay: true })")).toContain("autoplay");
    expect(rules("const c = new THREE.Clock()")).toContain("clock");
    expect(rules("let x = 0; window.render = (t) => { x += 1; }")).toContain("accumulate");
    expect(rules("window.render = (t) => { el.style.opacity = motion.progress(t, 0, 1); }")).toEqual([]);
  });

  it("公式写法", () => {
    expect(texToHtml("x^2")).toBe("<i>x</i><sup>2</sup>");
    expect(texToHtml("a_{1}")).toBe("<i>a</i><sub>1</sub>");
    expect(texToHtml("\\frac{1}{2}")).toContain('<span class="tx-num">1</span><span class="tx-den">2</span>');
    expect(texToHtml("\\sigma \\approx \\sqrt{n}")).toContain("σ ≈ ");
    expect(texToHtml("[[E]]=mc^2")).toBe('<span class="tx-hl"><i>E</i></span>=<i>m</i><i>c</i><sup>2</sup>');
    expect(texToHtml("<b>")).toBe("&lt;<i>b</i>&gt;");
  });

  it("Lottie 图标是合法的结构", () => {
    for (const icon of Object.keys(LOTTIE_ICONS) as LottieIcon[]) {
      const j = lottieIcon(icon, "#4FB3E8", "#FFFFFF") as { v: string; fr: number; op: number; layers: Array<{ ty: number; shapes: unknown[] }> };
      expect(j.v).toBe("5.7.4");
      expect(j.fr).toBe(30);
      expect(j.op).toBeGreaterThan(0);
      expect(j.layers.length).toBeGreaterThan(0);
      for (const l of j.layers) expect(l.ty).toBe(4);
    }
  });
});
