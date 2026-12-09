import { describe, expect, it } from "vitest";
import { ideaOf } from "../src/web/storyboard/idea.ts";

describe("分镜看法：你的想法", () => {
  it("keeps the user's own sentence when the topic is part of it", () => {
    expect(ideaOf("幸存者偏差\n讲讲幸存者偏差，1 分钟左右")).toBe("讲讲幸存者偏差，1 分钟左右");
  });
  it("keeps both when they say different things", () => {
    expect(ideaOf("冰为什么浮在水上\n给初中生看，不要公式")).toBe("冰为什么浮在水上；给初中生看，不要公式");
  });
  it("leaves one line alone", () => {
    expect(ideaOf("邓巴数")).toBe("邓巴数");
  });
});
