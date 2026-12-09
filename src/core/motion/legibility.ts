/**
 * 字看不看得清（冰题第 1 镜「浮还是沉？」白字压在浅色蜡块上，没被拦下）。
 *
 * 不去猜哪个是主体，只量字和它背后画面拉不拉得开：同一刻截两张图，一张照常，一张把所有字形（连描边、投影）藏起来。
 * 两张不一样的像素就是字（墨）。沿着字的外轮廓走一圈：每个轮廓点，看附近 NEAR 像素以内的墨和这里背后的画面，
 * 对比度最高能到多少；到不了 MIN_CONTRAST 的轮廓点占到 MAX_LOW_SHARE 以上，就算「字压在画面上看不清」。
 * 带描边、投影的字，拉开对比的是描边和投影那一圈，截图里本来就是这样，自然按描边后的效果算。
 * 对比度用 WCAG 的相对亮度比（不是简单的亮度差）；用 canvas、WebGL 画出来的字藏不掉，量不出来（返回 null）。
 */

/** 字和背后画面的对比度至少要到多少（WCAG 大字的线） */
export const MIN_CONTRAST = 3;
/** 字的外轮廓上，对比度不够的点超过这个比例，算看不清 */
export const MAX_LOW_SHARE = 0.3;
/** 两张图一个像素的某个颜色通道差到这么多（0–255），算这里有字 */
export const INK_DIFF = 24;
/** 轮廓点附近多远以内的墨都算（像素，画面短边 1080 时） */
export const NEAR = 6;

/** sRGB 一个通道 → 线性亮度 */
const lin = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
/** 相对亮度（WCAG） */
export const luminance = (r: number, g: number, b: number): number => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
/** 两个颜色的对比度（1–21） */
export const contrast = (a: readonly number[], b: readonly number[]): number => {
  const la = luminance(a[0]!, a[1]!, a[2]!), lb = luminance(b[0]!, b[1]!, b[2]!);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

export interface Legibility {
  /** 字的外轮廓上对比度不够的点占多少（0–1） */
  low: number;
  /** 外轮廓一共多少个点 */
  edge: number;
}

/**
 * 一段字附近那一块：shown 照常截的、hidden 藏了字形的，都是 RGBA，width × height。
 * 没找到字（藏不掉的字、整块都一样）返回 null。
 */
export function legibility(shown: Uint8Array, hidden: Uint8Array, width: number, height: number, o: { near?: number } = {}): Legibility | null {
  const near = o.near ?? NEAR;
  const n = width * height;
  if (shown.length < n * 4 || hidden.length < n * 4) return null;
  const ink = new Uint8Array(n);
  let inked = 0;
  for (let i = 0; i < n; i++) {
    const k = i * 4;
    if (Math.max(Math.abs(shown[k]! - hidden[k]!), Math.abs(shown[k + 1]! - hidden[k + 1]!), Math.abs(shown[k + 2]! - hidden[k + 2]!)) > INK_DIFF) { ink[i] = 1; inked++; }
  }
  if (!inked) return null;
  let edge = 0, low = 0;
  const px = (buf: Uint8Array, i: number) => [buf[i * 4]!, buf[i * 4 + 1]!, buf[i * 4 + 2]!];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!ink[i]) continue;
      // 外轮廓：上下左右有一个不是墨（画面边上也算）
      const outer = x === 0 || y === 0 || x === width - 1 || y === height - 1 || !ink[i - 1] || !ink[i + 1] || !ink[i - width] || !ink[i + width];
      if (!outer) continue;
      edge++;
      const behind = px(hidden, i);
      let best = 1;
      for (let dy = -near; dy <= near && best < MIN_CONTRAST; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -near; dx <= near; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width || dx * dx + dy * dy > near * near) continue;
          const j = yy * width + xx;
          if (!ink[j]) continue;
          const c = contrast(px(shown, j), behind);
          if (c > best) best = c;
          if (best >= MIN_CONTRAST) break;
        }
      }
      if (best < MIN_CONTRAST) low++;
    }
  }
  return edge ? { low: low / edge, edge } : null;
}

/** 看不清：外轮廓上对比度不够的点超过 MAX_LOW_SHARE */
export const illegible = (l: Legibility | null | undefined): boolean => Boolean(l && l.low > MAX_LOW_SHARE);
