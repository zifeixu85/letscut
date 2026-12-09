import { describe, expect, it } from "vitest";
import { contrast, illegible, legibility, MAX_LOW_SHARE, MIN_CONTRAST } from "../src/core/motion/legibility.ts";

type RGB = [number, number, number];
const W = 120, H = 40;
/** 一块画面：bg(x) 是每一列背后的颜色 */
const canvas = (bg: (x: number) => RGB) => {
  const b = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const c = bg(x); b.set([...c, 255], (y * W + x) * 4); }
  return b;
};
/** 在画面上写一笔「字」：一条横杠（10–30 行、10–110 列），可带一圈 stroke 宽的描边 */
const write = (img: Uint8Array, ink: RGB, o: { stroke?: { color: RGB; width: number } } = {}) => {
  const out = Uint8Array.from(img);
  const s = o.stroke?.width ?? 0;
  for (let y = 10 - s; y < 30 + s; y++) for (let x = 10 - s; x < 110 + s; x++) {
    const inside = y >= 10 && y < 30 && x >= 10 && x < 110;
    out.set([...(inside ? ink : o.stroke!.color), 255], (y * W + x) * 4);
  }
  return out;
};
const DARK: RGB = [20, 22, 26], CREAM: RGB = [240, 225, 195], WHITE: RGB = [245, 245, 245];
const check = (bg: (x: number) => RGB, ink: RGB, o?: Parameters<typeof write>[2]) => { const hidden = canvas(bg); return legibility(write(hidden, ink, o), hidden, W, H)!; };

describe("字看不看得清（「浮还是沉？」白字压在浅色蜡块上）", () => {
  it("白字在深底上看得清；白字在浅色块上看不清；同样的白字加一圈深色描边就看得清", () => {
    expect(illegible(check(() => DARK, WHITE))).toBe(false);
    expect(check(() => CREAM, WHITE).low).toBeGreaterThan(0.9);
    expect(illegible(check(() => CREAM, WHITE))).toBe(true);
    expect(illegible(check(() => CREAM, WHITE, { stroke: { color: DARK, width: 2 } }))).toBe(false);
  });

  it("一半压在深底、一半压在浅色块上（就像「浮」在黑底、「还是沉」在蜡块上）：看不清", () => {
    const l = check((x) => (x < 45 ? DARK : CREAM), WHITE);
    expect(l.low).toBeGreaterThan(MAX_LOW_SHARE);
    expect(illegible(l)).toBe(true);
  });

  it("对比度的线：白字在灰底上，刚过 3:1 看得清，刚不到看不清（用相对亮度比，不是亮度差）", () => {
    const pass: RGB = [140, 140, 140], fail: RGB = [144, 144, 144]; // 3.08:1 和 2.93:1
    expect(contrast(WHITE, pass)).toBeGreaterThan(MIN_CONTRAST);
    expect(contrast(WHITE, fail)).toBeLessThan(MIN_CONTRAST);
    expect(contrast(WHITE, pass)).toBeLessThan(MIN_CONTRAST + 0.3);
    expect(contrast(WHITE, fail)).toBeGreaterThan(MIN_CONTRAST - 0.3);
    expect(check(() => pass, WHITE).low).toBe(0);
    expect(check(() => fail, WHITE).low).toBe(1);
    // 亮度差不多、颜色不同（红字绿底）也算看不清
    expect(contrast([200, 60, 60], [80, 140, 80])).toBeLessThan(MIN_CONTRAST);
  });

  it("面积的线：浅色块从右往左盖住字，盖住的轮廓刚过三成算看不清，差一列还不到就不算", () => {
    let prev: ReturnType<typeof check> | null = null;
    let found = false;
    for (let split = W; split >= 0; split--) {
      const l = check((x) => (x < split ? DARK : CREAM), WHITE);
      if (l.low > MAX_LOW_SHARE) {
        expect(prev && prev.low <= MAX_LOW_SHARE).toBe(true); // 差一列：刚不过线
        expect(illegible(prev)).toBe(false);
        expect(illegible(l)).toBe(true); // 刚过线
        found = true;
        break;
      }
      prev = l;
    }
    expect(found).toBe(true);
  });

  it("藏不掉的字（两张一样）量不出来；尺寸不对也不量", () => {
    const same = canvas(() => CREAM);
    expect(legibility(same, same, W, H)).toBeNull();
    expect(legibility(new Uint8Array(4), new Uint8Array(4), W, H)).toBeNull();
    expect(illegible(null)).toBe(false);
  });
});
