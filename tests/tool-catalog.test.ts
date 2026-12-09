import { describe, expect, it } from "vitest";
// @ts-expect-error a docs script with no type file
import { catalogMarkdown } from "../scripts/tool-catalog.mjs";

/** scripts/tool-catalog.mjs: the tool reference is grouped, marks what is asked for, and flags the tools it is told to. */

const tool = (name: string, description: string, required: string[] = [], props: string[] = required) => ({
  name, title: name, description, inputSchema: { type: "object", properties: Object.fromEntries(props.map((p) => [p, {}])), required },
});

describe("the tool reference", () => {
  it("puts each tool in its group, required inputs in bold, the first sentence as what it is", () => {
    const md: string = catalogMarkdown([
      tool("render_video", "Export the project as an MP4. Long text after the first sentence.", ["projectId"], ["projectId", "preset"]),
      tool("set_caption_template", "Pick a caption template for the project.", ["projectId", "template"]),
      tool("odd_one", "Something new."),
    ], { title: "T" });
    expect(md).toContain("## 字幕（1）");
    expect(md).toContain("## 导出和剪映草稿（1）");
    expect(md).toContain("## 其他（1）");
    expect(md).toContain("| `render_video`（render_video） | Export the project as an MP4. | **projectId**、preset |");
    expect(md).not.toContain("Long text after");
  });

  it("stars the tools it is told to, and a | in a description does not break the table", () => {
    const md: string = catalogMarkdown([tool("start_remix", "Start a remix: a | b.")], { title: "T", marked: new Set(["start_remix"]) });
    expect(md).toContain("| ★ `start_remix`（start_remix） | Start a remix: a \\| b. | — |");
  });
});
