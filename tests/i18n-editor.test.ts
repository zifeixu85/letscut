import { describe, expect, it } from "vitest";
import { chat } from "../src/core/i18n/zh/editor/chat.ts";
import { captions } from "../src/core/i18n/zh/editor/captions.ts";
import { inspector } from "../src/core/i18n/zh/editor/inspector.ts";
import { shell } from "../src/core/i18n/zh/editor/shell.ts";
import { visuals } from "../src/core/i18n/zh/editor/visuals.ts";
import { preview } from "../src/core/i18n/zh/editor/preview.ts";
import { timeline } from "../src/core/i18n/zh/editor/timeline.ts";

describe("剪辑台的词条分几个文件（src/core/i18n/zh/editor/*.ts）", () => {
  it("同一个 key 不在两个文件里各写一份（合起来时后一个会悄悄盖掉前一个）", () => {
    const parts = { chat, captions, inspector, shell, visuals, preview, timeline };
    const seen = new Map<string, string>();
    const twice: string[] = [];
    for (const [part, table] of Object.entries(parts)) {
      for (const key of Object.keys(table)) {
        const first = seen.get(key);
        if (first) twice.push(`${key}：${first} 和 ${part}`);
        else seen.set(key, part);
      }
    }
    expect(twice).toEqual([]);
  });
});
