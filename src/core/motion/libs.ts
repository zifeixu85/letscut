/**
 * 代码动画能用的动效库。版本在 package.json 里固定；页面经渲染器的私有地址
 * aicut://motion/vendor/<id>.js 读本机文件，不联网。打包时这些文件要随应用带上（同 three.js）。
 *
 * 每个库都要能「按时间定位」：页面里不让库自己播放，由 window.motion 的适配器在每一帧把它定到 t。
 */

export type MotionLibId = "lottie" | "anime" | "vivus" | "mojs" | "d3" | "matter" | "globe";

export interface MotionLib {
  id: MotionLibId;
  name: string;
  /** npm 包名与固定版本 */
  pkg: string;
  version: string;
  license: string;
  /** 包里的浏览器文件（UMD，挂到全局） */
  file: string;
  /** 页面里的全局名 */
  global: string;
  /** 怎么定位到 t（给 AI 的一句话） */
  seek: string;
  /** 页面源码里出现这些写法就说明用到了它 */
  detect: RegExp;
  /** 依赖 three.js（ES 模块，经 import map 读应用自带的那一份） */
  needsThree?: boolean;
}

export const MOTION_LIBS: MotionLib[] = [
  {
    id: "lottie", name: "Lottie", pkg: "lottie-web", version: "5.13.0", license: "MIT", file: "build/player/lottie_svg.min.js", global: "lottie",
    seek: "lottie.loadAnimation({ container, renderer: \"svg\", autoplay: false, loop: false, animationData }) 后交给 motion.lottie(anim, { at })，它用 goToAndStop 定到每一帧",
    detect: /\blottie\s*\.\s*loadAnimation\b/,
  },
  {
    id: "anime", name: "anime.js", pkg: "animejs", version: "4.5.0", license: "MIT", file: "dist/bundles/anime.umd.min.js", global: "anime",
    seek: "const { animate, createTimeline } = anime; 建动画时 autoplay: false，交给 motion.anime(anim, { at })，它用 seek 定位",
    detect: /\banime\s*\.\s*(?:animate|createTimeline|stagger|utils|svg|createTimer|createAnimatable)\b|\bconst\s*\{[^}]*\}\s*=\s*anime\b/,
  },
  {
    id: "vivus", name: "Vivus", pkg: "vivus", version: "0.4.6", license: "MIT", file: "dist/vivus.min.js", global: "Vivus",
    seek: "new Vivus(svg元素, { start: \"manual\", type: \"oneByOne\" }) 交给 motion.vivus(v, { at, duration })，它用 setFrameProgress 画到对应进度",
    detect: /\bnew\s+Vivus\b|\bmotion\s*\.\s*vivus\s*\(/,
  },
  {
    id: "mojs", name: "mo.js", pkg: "@mojs/core", version: "1.7.1", license: "MIT", file: "dist/mo.umd.js", global: "mojs",
    seek: "new mojs.Burst / Shape / Timeline 不调 play()，交给 motion.mojs(obj, { at })，它用 setProgress 定位",
    detect: /\bmojs\s*\.\s*(?:Burst|Shape|ShapeSwirl|Html|Timeline|Tween|easing|stagger)\b/,
  },
  {
    id: "d3", name: "D3", pkg: "d3", version: "7.9.0", license: "ISC", file: "dist/d3.min.js", global: "d3",
    seek: "不用 .transition()；在 window.render(t) 里用 motion.progress(t, start, dur) 和 d3.interpolate / 比例尺直接算出这一帧",
    detect: /\bd3\s*\.\s*(?:select|selectAll|scale\w*|line|area|arc|pie|interpolate\w*|ease\w*|max|min|extent|range|geo\w*|axis\w*|stack|curve\w*|format|hierarchy|treemap|forceSimulation)\b/,
  },
  {
    id: "matter", name: "Matter.js", pkg: "matter-js", version: "0.20.0", license: "MIT", file: "build/matter.min.js", global: "Matter",
    seek: "建好 Engine 与刚体后 const sim = motion.matter(engine, { step: 1000 / 60 })；render(t) 里用 sim.at(t) 读每个刚体的位置角度来画（从 0 按固定步长算到 t 并缓存，不改刚体）；sim.hits(秒数, 最小速度) 给出到那一刻为止的碰撞 [{ t, a, b, speed }]，配音效用",
    detect: /\bMatter\s*\.\s*(?:Engine|Bodies|Body|Composite|World|Constraint|Events|Common|Vector)\b|=\s*Matter\b|\bmotion\s*\.\s*matter\s*\(/,
  },
  {
    id: "globe", name: "three-globe", pkg: "three-globe", version: "2.45.6", license: "MIT", file: "dist/three-globe.min.js", global: "ThreeGlobe",
    seek: "在模块脚本里 const ThreeGlobe = await motion.globe(); 把 arcsTransitionDuration / pointsTransitionDuration 设为 0、不开 arcDashAnimateTime，所有变化在 window.render(t) 里按 t 设，再 renderer.render(scene, camera)",
    detect: /\bThreeGlobe\b|\bmotion\s*\.\s*globe\s*\(/,
    needsThree: true,
  },
];

export const motionLib = (id: string): MotionLib | undefined => MOTION_LIBS.find((l) => l.id === id);

/** 页面用到了哪些库（按源码里的写法判断，也认 <!-- motion-libs: a,b --> 声明） */
export function libsUsed(html: string): MotionLibId[] {
  const declared = /<!--\s*motion-libs:\s*([\w,\s-]+)-->/i.exec(html)?.[1]?.split(/[,\s]+/).filter(Boolean) ?? [];
  return MOTION_LIBS.filter((l) => declared.includes(l.id) || l.detect.test(html)).map((l) => l.id);
}

/** 渲染器给页面的库地址 */
export const VENDOR_BASE = "aicut://motion/vendor";
export const libUrl = (id: MotionLibId): string => `${VENDOR_BASE}/${id}.js`;
