import { readFile, rm } from "node:fs/promises";
import type { ShotReview } from "../../core/storyboard/contract.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";
import type { FrameOut, ProbeOut, Thumb } from "./renderer.ts";

/**
 * 脚本来量的那部分自查：同一帧渲两次是否一样、第一帧能不能当封面、品牌色有没有出现。量出来的问题都是「亲眼看到」。
 */

export type Finding = ShotReview["findings"][number];

/**
 * 顺序渲染和直接跳到这一帧允许的差别：浏览器重画时会随渲染历史差一点（淡入过的文字、带光晕的框差 1 级；镜头推近时缩放的图片
 * 重新取样差 3 级；细线边缘差几级、只有几百个像素）。逻辑错误（累加、上一帧留下的状态）会让整块东西挪位，差几十上百级、成千上万个像素。
 */
export const SEQ_TOLERANCE = { anywhere: 3, edges: 12, edgeShare: 0.0005 };
export const withinTolerance = (d: { pixels: number; max: number; total: number }): boolean =>
  d.max <= SEQ_TOLERANCE.anywhere || (d.max <= SEQ_TOLERANCE.edges && d.pixels <= d.total * SEQ_TOLERANCE.edgeShare);

/** 两张图差多少（像素数、最大通道差）；尺寸不同时视为全不同 */
export async function pixelDiff(a: string, b: string, width?: number): Promise<{ pixels: number; max: number; total: number; box?: [number, number, number, number] }> {
  const [x, y] = await Promise.all([rawFile(a), rawFile(b)]);
  const total = Math.max(x.length, y.length) / 4;
  if (x.length !== y.length) return { pixels: total, max: 255, total };
  let pixels = 0;
  let max = 0;
  // 差别大的像素在哪一块（交回去改时说清位置）
  let [l, t, r, btm] = [Infinity, Infinity, -1, -1];
  for (let i = 0; i < x.length; i += 4) {
    const d = Math.max(Math.abs(x[i]! - y[i]!), Math.abs(x[i + 1]! - y[i + 1]!), Math.abs(x[i + 2]! - y[i + 2]!), Math.abs(x[i + 3]! - y[i + 3]!));
    if (d) {
      pixels += 1;
      if (d > max) max = d;
      if (width && d > SEQ_TOLERANCE.anywhere) { const p = i / 4, px = p % width, py = Math.floor(p / width); l = Math.min(l, px); t = Math.min(t, py); r = Math.max(r, px); btm = Math.max(btm, py); }
    }
  }
  return { pixels, max, total, ...(r >= 0 ? { box: [l, t, r, btm] as [number, number, number, number] } : {}) };
}

/** PNG 的原始像素（run() 按文字收输出，像素要原样：落到文件再读） */
async function rawFile(png: string): Promise<Buffer> {
  const out = `${png}.rgba`;
  await run(FFMPEG, ["-y", "-v", "error", "-i", png, "-f", "rawvideo", "-pix_fmt", "rgba", out]);
  try {
    return await readFile(out);
  } finally {
    await rm(out, { force: true });
  }
}

export interface ReproResult {
  /** 新页面渲两次都一样 */
  twice: boolean;
  /** 顺序渲染和直接跳到这一帧一样（允许抗锯齿级的差别，见 SEQ_TOLERANCE） */
  sequential: boolean;
  findings: Finding[];
  frames: Array<{ index: number; twice: boolean; sequential: boolean; maxDiff: number; seqMaxDiff: number }>;
}

/** 比较：每个探针帧在新页面里渲的两次；再和顺序渲出来的同一帧比 */
export async function checkReproducible(probes: ProbeOut[], sequential: FrameOut[], fps: number, width?: number): Promise<ReproResult> {
  const findings: Finding[] = [];
  const boxes = new Map<number, [number, number, number, number]>();
  const frames: ReproResult["frames"] = [];
  for (const p of probes) {
    const seq = sequential.find((f) => f.index === p.index);
    let seqMax = 0;
    let seqOk = true;
    if (seq && seq.hash !== p.hash) {
      const d = await pixelDiff(p.file, seq.file, width);
      seqMax = d.max;
      seqOk = withinTolerance(d);
      if (d.box) boxes.set(p.index, d.box);
    }
    frames.push({ index: p.index, twice: p.same, sequential: seqOk, maxDiff: p.maxDiff, seqMaxDiff: seqMax });
    const at = +(p.index / fps).toFixed(3);
    if (!p.same) findings.push({ at, kind: "observed", what: `同一帧在新页面里渲两次不一样（${p.diffPixels} 个像素，最多差 ${p.maxDiff} 级）：画面里有不受帧时间控制的东西`, fix: "找出读真实时间、真实随机数或网络的代码；所有值都由 render(t) 的 t 算出来" });
    const box = boxes.get(p.index);
    if (!seqOk) findings.push({ at, kind: "observed", what: `按顺序渲到这一帧和直接跳到这一帧不一样（最多差 ${seqMax} 级${box ? `，在 x ${box[0]}–${box[2]}、y ${box[1]}–${box[3]} 这一块` : ""}）：画面依赖之前渲过的帧`, fix: "看那一块画的是什么：去掉累加、只在上一帧顺带更新的状态（如相机矩阵）、库自己的播放；也去掉浏览器会沿用旧图块的写法：SVG <pattern> 填充、缩放中的模糊阴影 / filter、translateZ / will-change。每一帧都从 t 算" });
  }
  return { twice: frames.every((f) => f.twice), sequential: frames.every((f) => f.sequential), findings, frames };
}

// ---- 量画面（小图：160 宽的 BGRA）

interface Pixels { data: Buffer; width: number; height: number }

async function readThumb(t: Thumb): Promise<Pixels> {
  return { data: await readFile(t.file), width: t.width, height: t.height };
}

const lum = (r: number, g: number, b: number) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

/** 画面的亮度分布：均值、标准差、和底色明显不同的像素比例（「有内容的面积」） */
export function pictureStats(px: Pixels): { mean: number; stdev: number; content: number } {
  const n = px.width * px.height;
  const ls = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const l = lum(px.data[o + 2]!, px.data[o + 1]!, px.data[o]!);
    ls[i] = l;
    sum += l;
  }
  const mean = sum / n;
  let v = 0;
  for (let i = 0; i < n; i++) v += (ls[i]! - mean) ** 2;
  // 底色：亮度的中位数（大面积的那一种）
  const sorted = Float32Array.from(ls).sort();
  const bg = sorted[Math.floor(n / 2)]!;
  let content = 0;
  for (let i = 0; i < n; i++) if (Math.abs(ls[i]! - bg) > 0.08) content += 1;
  return { mean, stdev: Math.sqrt(v / n), content: content / n };
}

/** 第一帧能不能当封面：不能是黑的、空的、或还在淡入（和 0.6 秒后比） */
export async function checkCover(first: Thumb, later?: Thumb): Promise<Finding[]> {
  const a = pictureStats(await readThumb(first));
  const out: Finding[] = [];
  if (a.mean < 0.03 && a.stdev < 0.02) out.push({ at: 0, kind: "observed", what: "第一帧几乎全黑，放在信息流里像没加载出来", fix: "让标题或主体从第 0 帧就完整显示" });
  else if (a.content < 0.015) out.push({ at: 0, kind: "observed", what: `第一帧几乎是空的（有内容的面积 ${(a.content * 100).toFixed(1)}%），当不了封面`, fix: "第一帧就放上问题或结论的大字" });
  if (later) {
    const b = pictureStats(await readThumb(later));
    if (b.content > 0.03 && a.content < b.content * 0.4) out.push({ at: 0, kind: "observed", what: `第一帧的内容只有稍后画面的 ${Math.round((a.content / b.content) * 100)}%，像是还在淡入`, fix: "主体不做淡入，第一帧就是完整的样子" });
  }
  return out;
}

// sRGB → Lab，用 ΔE76 比较颜色
function toLab(r: number, g: number, b: number): [number, number, number] {
  const f = (c: number) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  const [R, G, B] = [f(r), f(g), f(b)];
  const X = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const Y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  const Z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const h = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * h(Y) - 16, 500 * (h(X) - h(Y)), 200 * (h(Y) - h(Z))];
}
const hexRgb = (hex: string): [number, number, number] => { const n = parseInt(hex.replace("#", ""), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
export const deltaE = (a: [number, number, number], b: [number, number, number]): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** 品牌色量出来：每个颜色在画面上占多少（ΔE ≤ 10 算同一种颜色），最接近的有多接近 */
export async function measureColors(thumbs: Thumb[], colors: string[]): Promise<Array<{ color: string; share: number; nearest: number }>> {
  const pics = await Promise.all(thumbs.map(readThumb));
  return colors.filter((c) => /^#[0-9a-f]{6}$/i.test(c)).map((color) => {
    const target = toLab(...hexRgb(color));
    let hit = 0;
    let total = 0;
    let nearest = Infinity;
    for (const px of pics) {
      for (let i = 0; i < px.width * px.height; i++) {
        const o = i * 4;
        const d = deltaE(toLab(px.data[o + 2]!, px.data[o + 1]!, px.data[o]!), target);
        if (d < nearest) nearest = d;
        if (d <= 10) hit += 1;
        total += 1;
      }
    }
    return { color: color.toUpperCase(), share: total ? hit / total : 0, nearest: Math.round(nearest * 10) / 10 };
  });
}

export function colorFindings(measured: Array<{ color: string; share: number; nearest: number }>): Finding[] {
  return measured.filter((m) => m.share < 0.002).map((m) => ({ kind: "observed" as const, what: `品牌色 ${m.color} 在画面上几乎没有出现（占 ${(m.share * 100).toFixed(2)}%，最接近的颜色差 ΔE ${m.nearest}）`, fix: "把主色换成这个品牌色（风格里的主色），或在关键元素上用它" }));
}
