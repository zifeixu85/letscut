import { describe, expect, it } from "vitest";
import { lockedTip, readOnlyTip, tipOr } from "../src/web/lib/read-only.ts";

describe("只读项目", () => {
  it("灰掉的控件写「名称：原因」，完整原因只在「只读」标签上", () => {
    expect(tipOr("更新的版本做的", "发送", "发送（↩）")).toBe(lockedTip("发送"));
    expect(lockedTip("发送")).toMatch(/^发送：这个项目只能看，不能改/);
    expect(tipOr(null, "发送", "发送（↩）")).toBe("发送（↩）");
    expect(readOnlyTip("更新的版本做的")).toBe("只读：更新的版本做的");
  });
});
