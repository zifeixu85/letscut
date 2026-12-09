/**
 * 画面除了字有没有东西（曾经改歌名后第 2 镜重做，成片只剩一行「更会写歌？」，没有唱片，却当成做好交了出去）。
 *
 * 在缩小的画面上量两样，字的方框都不算，取大的那个：
 * - 边缘：一个像素和右边、下边的像素灰度差加起来超过 EDGE。暗角、胶片颗粒变化平缓，缩小以后不算边缘；画了主体（哪怕是暗底上的暗唱片）就有。
 * - 面积：和底色（字以外的灰度中位数）差 AREA 级以上的像素。大块的纯色图形只有轮廓是边缘，面积却大，靠这一样认出来。
 * 11-12 用安装版和固定考题的成片量（96 宽）：只剩字的那一镜两样都是 0；最暗的那一镜（暗底上的暗唱片和音波）边缘 0.06、面积 0.02；别的边缘 0.08–0.18、面积 0.11–0.14。
 * 渲染器（render-motion.cjs 的 contentShare）用同一套算法，改这里要一起改。
 */

/** 相邻像素灰度差（右边 + 下边）超过这么多算边缘 */
export const EDGE = 16;
/** 和底色差这么多算画了东西（面积） */
export const AREA = 24;
/** 字以外画了的东西（边缘、面积取大的）不到这么多，算「画面只有字」 */
export const EMPTY_CONTENT = 0.01;
/** 从头播到这一刻画了这么多，才算「这里本来有画面」（用来认出直接跳到这一帧时画不出来） */
export const SEEK_CONTENT = 0.02;

export type Rect = readonly [number, number, number, number];

/**
 * 一张缩小的画面（每个像素 4 个字节，RGBA 或 BGRA 都行，只取三个颜色的平均）里，字的方框以外画了多少东西：
 * 边缘占比和面积占比取大的。rects 是原尺寸下字的方框，scale = 缩小后的宽 / 原宽。
 */
export function contentShare(px: Uint8Array, width: number, height: number, rects: readonly Rect[] = [], scale = 1): number {
  if (px.length < width * height * 4 || width < 2 || height < 2) return 0;
  const gray = new Float32Array(width * height);
  for (let i = 0; i < gray.length; i++) gray[i] = (px[i * 4]! + px[i * 4 + 1]! + px[i * 4 + 2]!) / 3;
  const skip = new Uint8Array(width * height);
  for (const [l, t, r, b] of rects) {
    const x0 = Math.max(0, Math.floor(l * scale) - 1), x1 = Math.min(width - 1, Math.ceil(r * scale) + 1);
    const y0 = Math.max(0, Math.floor(t * scale) - 1), y1 = Math.min(height - 1, Math.ceil(b * scale) + 1);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) skip[y * width + x] = 1;
  }
  let edges = 0, counted = 0;
  const rest: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (skip[i]) continue;
      rest.push(gray[i]!);
      if (x === width - 1 || y === height - 1) continue;
      counted++;
      if (Math.abs(gray[i]! - gray[i + 1]!) + Math.abs(gray[i]! - gray[i + width]!) > EDGE) edges++;
    }
  }
  if (!counted || !rest.length) return 0;
  const bg = Float32Array.from(rest).sort()[rest.length >> 1]!;
  const area = rest.filter((v) => Math.abs(v - bg) > AREA).length / rest.length;
  return Math.max(edges / counted, area);
}

/** 画面上的字（字幕不算）占了画面这么多以上，字本身就是画面（大字结论、数字当画面），不算「只有字」 */
export const BIG_TEXT = 0.1;

/** 一串时刻的画面量（content），中位数不到 EMPTY_CONTENT 就是「只有字」；没量的不算 */
export function emptyPicture(contents: ReadonlyArray<number | undefined>): boolean {
  const v = contents.filter((c): c is number => typeof c === "number").sort((a, b) => a - b);
  return v.length > 0 && v[Math.floor(v.length / 2)]! < EMPTY_CONTENT;
}
