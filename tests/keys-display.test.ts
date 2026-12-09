import { describe, expect, it } from "vitest";
import { formatCost, formatUsd, unitsToUsd, usdToUnits } from "../src/core/keys/units.ts";

/**
 * Prices as people read them (docs/keys.md). The private build must read exactly as before (the number as the old
 * `fmt` printed it, then 「积分」); own keys read as 「约 $…」. That the editor's pages, which ship the same to both
 * builds, carry no platform address is checked with the private edition, which knows the address.
 */

const oldText = (n: number) => `${String(Math.round(n * 100) / 100)} 积分`;

describe("cost wording", () => {
  it("with the platform, reads exactly like the old 「n 积分」", () => {
    for (const n of [0, 0.1, 0.3, 0.66, 1.05, 1.1, 2.5, 10, 17.5, 123.456, 600, 0.1 + 0.2]) expect(formatCost(n, "platform")).toBe(oldText(n));
  });

  it("with own keys, reads as an estimate in US$", () => {
    expect(formatCost(14.4, "keys")).toBe("约 $0.20");
    expect(formatCost(0.3, "keys")).toBe("不到 $0.01");
    expect(formatUsd(12.34)).toBe("约 $12.3");
    expect(unitsToUsd(usdToUnits(0.42))).toBeCloseTo(0.42);
  });
});
