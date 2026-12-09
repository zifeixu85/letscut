import { describe, expect, it } from "vitest";
import { applyDiff, diffJson } from "../src/server/base/json-diff.ts";

/** 撤销记录改存差异（server-base.md 10.2）的底：差异套回去，和原来的 JSON 逐字一致（键的顺序也一样）。 */

const roundTrip = (a: unknown, b: unknown) => {
  const d = diffJson(a, b);
  const back = applyDiff(a, JSON.parse(JSON.stringify(d ?? null)) ?? undefined);
  expect(JSON.stringify(back)).toBe(JSON.stringify(b));
  return d;
};

describe("JSON 差异", () => {
  it("一样就没有差异", () => {
    expect(diffJson({ a: [1, { id: "x" }] }, { a: [1, { id: "x" }] })).toBeUndefined();
  });

  it("对象：改、加、删的键，键的顺序变了也还原得出来", () => {
    roundTrip({ a: 1, b: 2, c: 3 }, { a: 1, b: 5, d: 4 });
    roundTrip({ a: 1, b: 2 }, { b: 2, a: 1 });
    roundTrip({ a: 1, b: { x: 1, y: 2 } }, { c: 0, b: { y: 2, x: 9 }, a: 1 });
  });

  it("带 id 的数组按 id 比：改一个片段、插一个、删一个、换顺序，差异只带改了的", () => {
    const clip = (id: string, start: number) => ({ id, start, text: "很长的一段字幕".repeat(50) });
    const a = { tracks: [{ id: "t1", clips: [clip("c1", 0), clip("c2", 1), clip("c3", 2)] }] };
    const b = { tracks: [{ id: "t1", clips: [clip("c3", 2), clip("c1", 5), clip("c4", 3)] }] };
    const d = roundTrip(a, b);
    expect(JSON.stringify(d).length, "比整份小得多").toBeLessThan(JSON.stringify(b).length / 2);
  });

  it("没有 id 的数组：长度一样按位置比，不一样整个换；类型变了整个换", () => {
    roundTrip([1, 2, 3], [1, 9, 3]);
    roundTrip([1, 2, 3], [1, 2]);
    roundTrip([{ id: "a" }, { id: "a" }], [{ id: "a" }]);
    roundTrip({ a: [1] }, { a: { b: 1 } });
    roundTrip({ a: null }, { a: 0 });
    roundTrip("x", { y: 1 });
  });

  it("套不上（基底不对）就抛错，不悄悄给出错的东西", () => {
    const d = diffJson({ items: [{ id: "a", v: 1 }] }, { items: [{ id: "a", v: 2 }] });
    expect(() => applyDiff({ items: [{ id: "b", v: 1 }] }, d)).toThrow(/不是|is not there/);
    expect(() => applyDiff(5, d)).toThrow(/not an object/);
  });

  it("不改动原来的值", () => {
    const a = { x: [{ id: "p", v: 1 }] };
    const frozen = JSON.stringify(a);
    applyDiff(a, diffJson(a, { x: [{ id: "p", v: 2 }] }));
    expect(JSON.stringify(a)).toBe(frozen);
  });

  it("随机的项目形状来回 300 次，都逐字一致", () => {
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % n; };
    const value = (depth: number): unknown => {
      const k = rnd(depth > 3 ? 4 : 7);
      if (k === 0) return rnd(100);
      if (k === 1) return `s${rnd(5)}`;
      if (k === 2) return null;
      if (k === 3) return rnd(2) === 0;
      if (k === 4) return Array.from({ length: rnd(4) }, () => value(depth + 1));
      if (k === 5) return Array.from({ length: rnd(4) }, (_, i) => ({ id: `i${rnd(6)}${i}`, v: value(depth + 1) }));
      return Object.fromEntries(Array.from({ length: rnd(4) }, () => [`k${rnd(5)}`, value(depth + 1)]));
    };
    for (let t = 0; t < 300; t++) roundTrip(value(0), value(0));
  });
});
