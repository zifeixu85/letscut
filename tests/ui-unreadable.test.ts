import { describe, expect, it } from "vitest";
import { brokenName, brokenNote, recoverPath } from "../src/web/home/unreadable.ts";

describe("首页：打不开的项目", () => {
  it("没有好的一份时，不把文件夹 id 当名字给人看", () => {
    expect(brokenName({ id: "prj_x1", name: "prj_x1" })).toBe("名字读不出来的项目");
    expect(brokenName({ id: "prj_x1", name: "三分钟讲清 AI" })).toBe("三分钟讲清 AI");
  });

  it("没有上一份时说一句，有的话不重复说（按钮已经说了）", () => {
    expect(brokenNote({ problem: "项目文件读不出来：文件是空的", canRestore: true })).toBe("项目文件读不出来：文件是空的");
    expect(brokenNote({ problem: "项目文件读不出来：文件是空的", canRestore: false })).toBe("项目文件读不出来：文件是空的，也没有上一次保存的版本");
  });

  it("恢复走 /recover，不碰「恢复删掉的口播」的 /restore", () => {
    expect(recoverPath("prj_x1")).toBe("/api/projects/prj_x1/recover");
  });
});
