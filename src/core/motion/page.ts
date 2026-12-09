import { usesThree } from "../visuals/three.ts";
import { libsUsed, libUrl, MOTION_LIBS, VENDOR_BASE, type MotionLibId } from "./libs.ts";
import { runtimeTags, type MotionConfig } from "./runtime.ts";

/**
 * 一镜代码动画的完整页面：可复现运行时在最前面，然后是 three.js 的 import map（用到时）、页面用到的动效库，
 * 最后才是页面自己的内容。库在运行时之后加载，所以它们拿到的 requestAnimationFrame、performance.now 都是虚拟的。
 */

export interface MotionPageOptions extends MotionConfig {
  width: number;
  height: number;
  /** 画面底色（代码镜头是整幅画面，不透明） */
  background?: string;
  /** 额外要加载的库（源码里没写出来的） */
  libs?: MotionLibId[];
}

export interface MotionPage {
  html: string;
  libs: MotionLibId[];
  three: boolean;
  /** 要 GPU（WebGL） */
  gpu: boolean;
}

export function buildMotionPage(source: string, o: MotionPageOptions): MotionPage {
  const libs = [...new Set([...libsUsed(source), ...(o.libs ?? [])])];
  const three = usesThree(source) || libs.some((id) => MOTION_LIBS.find((l) => l.id === id)?.needsThree);
  const gpu = three || /getContext\s*\(\s*["'](?:webgl2?|experimental-webgl)["']/.test(source);
  const map = three ? `<script type="importmap">${JSON.stringify({ imports: { three: `${VENDOR_BASE}/three/build/three.module.js`, "three/addons/": `${VENDOR_BASE}/three/examples/jsm/` } })}</script>` : "";
  // three-globe 由 motion.globe() 在模块里按需加载（它要先有全局 THREE）
  const scripts = libs.filter((id) => id !== "globe").map((id) => `<script src="${libUrl(id)}"></script>`).join("");
  const base = `<style>html,body{margin:0;padding:0;width:${o.width}px;height:${o.height}px;overflow:hidden;background:${o.background ?? "#000"};}</style>`;
  const head = `<meta charset="utf-8">${map}${runtimeTags({ seed: o.seed, epoch: o.epoch })}${base}`;
  // 页面里原有的 import map 换成我们的
  const page = three ? source.replace(/<script\b[^>]*type\s*=\s*["']importmap["'][^>]*>[\s\S]*?<\/script>/gi, "") : source;
  let html: string;
  if (/<head(?=[\s>])[^>]*>/i.test(page)) html = page.replace(/<head(?=[\s>])[^>]*>/i, (m) => `${m}${head}`);
  else if (/<html(?=[\s>])[^>]*>/i.test(page)) html = page.replace(/<html(?=[\s>])[^>]*>/i, (m) => `${m}<head>${head}</head>`);
  else html = `<!doctype html><html><head>${head}</head><body>${page}</body></html>`;
  // 库放在 <body> 一开头：有的库（mo.js）加载时就要往 body 里加东西
  if (scripts) html = /<body(?=[\s>])[^>]*>/i.test(html) ? html.replace(/<body(?=[\s>])[^>]*>/i, (m) => `${m}${scripts}`) : html.replace(/<\/head>/i, (m) => `${m}<body>${scripts}`);
  if (!/^\s*<!doctype/i.test(html)) html = `<!doctype html>${html}`;
  return { html, libs, three, gpu };
}

/**
 * 只加运行时（不加库）：给现有的动态图形（create_motion_graphic）用，让它们也只按帧时间走。
 * 运行时放在 <head> 最前面，在页面所有脚本之前（three.js 的 import map 在它后面也没关系）。
 */
export function withMotionRuntime(html: string, cfg: MotionConfig = {}): string {
  if (html.includes("window.__motionConfig=")) return html;
  const tags = runtimeTags(cfg);
  if (/<head(?=[\s>])[^>]*>/i.test(html)) return html.replace(/<head(?=[\s>])[^>]*>/i, (m) => `${m}${tags}`);
  if (/<html(?=[\s>])[^>]*>/i.test(html)) return html.replace(/<html(?=[\s>])[^>]*>/i, (m) => `${m}<head>${tags}</head>`);
  return `${tags}${html}`;
}

export interface LintNote {
  rule: string;
  what: string;
  fix: string;
}

/**
 * 写页面时常见的「不可复现」写法。运行时已经钉住了时钟和随机数，这些是它钉不住的：依赖调用次数的累加、
 * 库自己播放、D3 过渡。渲两次的检查会抓到它们，这里先在源码上提醒一次（同一种错只犯一次）。
 */
export function lintMotionPage(source: string): LintNote[] {
  const notes: LintNote[] = [];
  const add = (rule: string, what: string, fix: string) => notes.push({ rule, what, fix });
  if (/\.transition\s*\(/.test(source) && /\bd3\b/.test(source)) add("d3-transition", "用了 D3 的 .transition()，它按真实时间播放，不能定位到某一帧", "在 window.render(t) 里用 motion.progress(t, start, dur) 和 d3.interpolate 直接算出这一帧的值");
  if (/\.play\s*\(\s*\)/.test(source)) add("play", "调用了 .play()：库会自己往前播，定位不到任意一帧", "不调 play()，交给 motion.lottie / motion.anime / motion.mojs / motion.vivus 由帧时间定位");
  if (/autoplay\s*:\s*true/.test(source)) add("autoplay", "autoplay: true 会让动画自己播放", "改成 autoplay: false，再交给 motion 的适配器");
  if (/new\s+(?:THREE\.)?Clock\s*\(/.test(source) || /\.getDelta\s*\(/.test(source)) add("clock", "用了 THREE.Clock / getDelta：结果取决于调用了几次", "直接用 render(t) 收到的 t");
  if (/<pattern\b/i.test(source)) add("pattern", "用了 SVG 的 <pattern> 填充：浏览器会沿用前面帧画好的图块，同一帧可能差几十级", "用几条重复的 <line> / <rect>，或者 CSS 的 repeating-linear-gradient 画纹理");
  if (/translateZ\s*\(|translate3d\s*\(|will-change/.test(source)) add("layer", "用了 translateZ / translate3d / will-change：浏览器会把它单独做成一层，这一层的清晰度会沿用前几帧的，同一帧可能差几级", "用 2D 的 translate / scale；3D 效果放进 three.js 里画");
  if (/Matter\s*\.\s*Runner\b/.test(source)) add("matter-runner", "用了 Matter.Runner：按真实时间步进", "用 motion.matter(engine) 按固定步长从 0 算到 t");
  if (/\b(?:let|var)\s+\w+\s*=\s*0[^;]*;[\s\S]{0,400}?window\.render\s*=[\s\S]{0,400}?\b\w+\s*(?:\+\+|\+=)/.test(source)) add("accumulate", "render 里像是在累加一个变量：同一帧换个顺序渲就不一样", "所有值都由 t 算出来，不靠上一帧");
  return notes;
}
