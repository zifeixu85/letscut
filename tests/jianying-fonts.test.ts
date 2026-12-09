import { describe, expect, it } from "vitest";
import { US } from "../src/core/model.ts";
import { applyOps } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";
import { draftFontNotes, jyFontFor } from "../src/jianying/draft.ts";

// 双语成片: a 剪映 draft writes each line in a font 剪映 ships, chosen by its writing system
describe("fonts in a 剪映 draft", () => {
  const all = () => true;

  it("take 剪映's own font for the line's writing system", () => {
    expect(jyFontFor("Lin loved roasting coffee", all)).toMatchObject({ name: "Noto Sans", path: expect.stringMatching(/SystemFont\/NotoSans-Regular\.ttf$/) });
    expect(jyFontFor("Lin liebte Kaffee – ß ü", all).name).toBe("Noto Sans");
    expect(jyFontFor("Tiếng Việt", all).name).toBe("Noto Sans");
    expect(jyFontFor("Моцарт", all).name).toBe("Noto Sans");
    expect(jyFontFor("林夏喜欢烘豆", all)).toMatchObject({ name: "思源黑体", path: expect.stringMatching(/zh-hans\.ttf$/) });
    expect(jyFontFor("モーツァルト", all).name).toBe("思源黑体");
    expect(jyFontFor("모차르트", all).name).toBe("思源黑体 KR");
    expect(jyFontFor("โมสาร์ท", all).name).toBe("Noto Sans Thai");
    expect(jyFontFor("موتسارت", all).name).toBe("Noto Sans Arabic");
  });

  it("keep Chinese with Latin in 思源黑体, which has both", () => {
    expect(jyFontFor("林夏 Lin", all).name).toBe("思源黑体");
  });

  it("fall back to 思源黑体 when this 剪映 has no such file", () => {
    expect(jyFontFor("Lin", () => false)).toMatchObject({ name: "思源黑体", path: expect.stringMatching(/zh-hans\.ttf$/) });
  });

  it("are listed in the export notes when they are not the design chosen here", () => {
    const p = applyOps(createProject("双语"), [
      { type: "updateSettings", patch: { captionLines: ["en", "de"] } },
      { type: "addClip", trackKind: "caption", clip: { start: 0, duration: 2 * US, text: "林夏喜欢烘豆", translations: { en: "Lin loved roasting coffee", de: "Lin liebte Kaffee" } } },
    ]);
    const notes = draftFontNotes(p);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/Noto Sans/);
    // Chinese in 思源黑体 is the same design: nothing to say
    const zh = applyOps(createProject("中文"), [{ type: "addClip", trackKind: "caption", clip: { start: 0, duration: 2 * US, text: "林夏喜欢烘豆" } }]);
    expect(draftFontNotes(zh)).toEqual([]);
  });
});
