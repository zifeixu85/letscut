import { describe, expect, it } from "vitest";
import { AppError, userText } from "../src/server/base/app-error.ts";
import { canonical } from "../src/server/voices/files.ts";
import { splitVoice } from "../src/server/voices/platform.ts";

/** 配音被拒的说法是词条（docs/requests/app-error.md）：中文和以前一字不差，英文页面看到英文。 */

describe("配音的报错", () => {
  it("不是平台上的声音、不是绝对路径：带 key，中文照旧，英文跟着换", async () => {
    const e = (() => { try { splitVoice("plain-voice"); return null; } catch (x) { return x as AppError; } })();
    expect(e).toMatchObject({ key: "voices.server.notPlatformVoice", message: "这个声音不是平台上的声音，请重新选" });
    expect(userText(e, "en")).toBe("This voice isn't a platform voice. Choose again");
    await expect(canonical("relative/path.wav")).rejects.toMatchObject({ key: "voices.server.absolutePath", message: "请输入绝对路径" });
  });
});
