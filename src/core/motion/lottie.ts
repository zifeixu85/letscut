/**
 * 用代码生成的 Lottie 小图标（没有现成的 .json 文件可用，也不从网上下）。一个图标 = 几条路径，用 Trim Paths
 * 一笔笔画出来，再加一点弹性缩放。颜色由风格给。页面里：
 *   const anim = lottie.loadAnimation({ container, renderer: "svg", autoplay: false, loop: false, animationData });
 *   motion.lottie(anim, { at: 1.2 });
 */

type Vec = [number, number];
type Key = { t: number; s: number[] };

const FR = 30;
const S = 200;

const rgb = (hex: string): number[] => {
  const n = parseInt(hex.replace("#", ""), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1];
};
const fixed = (k: unknown) => ({ a: 0, k });
/** 关键帧：缓出（快进慢停） */
const anim = (keys: Key[]) => ({
  a: 1,
  k: keys.map((k, i) => (i < keys.length - 1 ? { t: k.t, s: k.s, o: { x: [0.3], y: [0] }, i: { x: [0.15], y: [1] } } : { t: k.t, s: k.s })),
});
const transform = () => ({ ty: "tr", p: fixed([0, 0]), a: fixed([0, 0]), s: fixed([100, 100]), r: fixed(0), o: fixed(100), sk: fixed(0), sa: fixed(0) });

function path(points: Vec[], closed = false) {
  return { ty: "sh", d: 1, ks: fixed({ i: points.map(() => [0, 0]), o: points.map(() => [0, 0]), v: points, c: closed }) };
}
const ellipse = (r: number, c: Vec = [0, 0]) => ({ ty: "el", d: 1, p: fixed(c), s: fixed([r * 2, r * 2]) });
const stroke = (hex: string, w: number) => ({ ty: "st", c: fixed(rgb(hex)), o: fixed(100), w: fixed(w), lc: 2, lj: 2, ml: 4 });
const fill = (hex: string) => ({ ty: "fl", c: fixed(rgb(hex)), o: fixed(100), r: 1 });
/** 从 from 帧到 to 帧把路径画出来 */
const trim = (from: number, to: number) => ({ ty: "tm", s: fixed(0), e: anim([{ t: from, s: [0] }, { t: to, s: [100] }]), o: fixed(0), m: 1 });
const group = (items: unknown[]) => ({ ty: "gr", it: [...items, transform()] });

function layer(shapes: unknown[], op: number, scale?: Key[], opacity?: Key[]) {
  return {
    ddd: 0, ind: 1, ty: 4, nm: "icon", sr: 1, ao: 0, ip: 0, op, st: 0, bm: 0,
    ks: { o: opacity ? anim(opacity) : fixed(100), r: fixed(0), p: fixed([S / 2, S / 2, 0]), a: fixed([0, 0, 0]), s: scale ? anim(scale) : fixed([100, 100, 100]) },
    shapes,
  };
}

function doc(name: string, op: number, layers: unknown[]) {
  return { v: "5.7.4", fr: FR, ip: 0, op, w: S, h: S, nm: name, ddd: 0, assets: [], layers: layers.map((l, i) => ({ ...(l as object), ind: i + 1 })) };
}

const popIn: Key[] = [{ t: 0, s: [70, 70, 100] }, { t: 12, s: [108, 108, 100] }, { t: 20, s: [100, 100, 100] }];

export type LottieIcon = "check" | "bulb" | "pulse" | "spark" | "cross";

export const LOTTIE_ICONS: Record<LottieIcon, string> = { check: "对勾（结论成立）", bulb: "灯泡（想到了）", pulse: "扩散的圆环（信号、影响）", spark: "迸发（关键一刻）", cross: "叉（不成立）" };

/** 一个图标的 Lottie JSON（200×200，30 帧/秒） */
export function lottieIcon(icon: LottieIcon, color: string, ink = color): Record<string, unknown> {
  const w = 14;
  switch (icon) {
    case "check":
      return doc("check", 36, [layer([
        group([ellipse(78), trim(0, 16), stroke(color, w)]),
        group([path([[-38, 2], [-10, 30], [42, -26]]), trim(12, 26), stroke(ink, w + 2)]),
      ], 36, popIn)]);
    case "cross":
      return doc("cross", 36, [layer([
        group([ellipse(78), trim(0, 16), stroke(color, w)]),
        group([path([[-30, -30], [30, 30]]), trim(12, 20), stroke(ink, w + 2)]),
        group([path([[30, -30], [-30, 30]]), trim(18, 26), stroke(ink, w + 2)]),
      ], 36, popIn)]);
    case "bulb": {
      const rays = Array.from({ length: 5 }, (_, k) => {
        const a = (-150 + k * 30) * (Math.PI / 180);
        return group([path([[Math.cos(a) * 70, Math.sin(a) * 70 - 20], [Math.cos(a) * 92, Math.sin(a) * 92 - 20]]), trim(16 + k * 2, 24 + k * 2), stroke(color, w - 2)]);
      });
      return doc("bulb", 44, [layer([
        group([path([[-22, 34], [-30, 8], [-44, -12], [-44, -36], [-26, -62], [0, -70], [26, -62], [44, -36], [44, -12], [30, 8], [22, 34]]), trim(0, 18), stroke(ink, w)]),
        group([path([[-20, 48], [20, 48]]), trim(14, 20), stroke(ink, w)]),
        group([path([[-12, 62], [12, 62]]), trim(17, 22), stroke(ink, w)]),
        ...rays,
      ], 44, popIn)]);
    }
    case "spark": {
      const rays = Array.from({ length: 8 }, (_, k) => {
        const a = (k * 45 * Math.PI) / 180;
        return group([path([[Math.cos(a) * 30, Math.sin(a) * 30], [Math.cos(a) * 88, Math.sin(a) * 88]]), trim(k % 2 ? 4 : 0, k % 2 ? 16 : 12), stroke(k % 2 ? ink : color, w - 2)]);
      });
      return doc("spark", 30, [layer([group([ellipse(16), fill(color)]), ...rays], 30, popIn)]);
    }
    case "pulse": {
      // 三个圆环依次扩散，60 帧一个循环
      const ring = (delay: number) => layer([group([ellipse(40), stroke(color, w - 4)])], 60,
        [{ t: delay, s: [60, 60, 100] }, { t: delay + 40, s: [230, 230, 100] }],
        [...(delay ? [{ t: 0, s: [0] }, { t: delay - 1, s: [0] }] : []), { t: delay, s: [100] }, { t: delay + 40, s: [0] }]);
      return doc("pulse", 60, [layer([group([ellipse(26), fill(color)])], 60), ring(0), ring(14), ring(28)]);
    }
  }
}
