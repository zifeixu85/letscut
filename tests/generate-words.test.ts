import { describe, expect, it } from "vitest";
import { AppError } from "../src/server/base/app-error.ts";
import { wordsOf } from "../src/server/base/words.ts";
import { takeLabel } from "../src/server/generate/runner.ts";

/**
 * 生成卡上服务端写的话存成词条（docs/requests/app-error.md）：任务名、进度、被拒的原因。页面按自己的语言显示；
 * 中文说法和以前一字不差。
 */

describe("生成的任务名和进度", () => {
  it("任务名是词条：中文和以前一样，英文跟着换", () => {
    const video = takeLabel({ kind: "video", label: "深夜城市空镜" }, 2);
    expect(video).toEqual({ key: "generate.server.take", params: { kind: "video", label: "深夜城市空镜", n: 2 } });
    expect(wordsOf("zh", video.key, video.params)).toBe("AI 生成视频：深夜城市空镜（第 2 版）");
    expect(wordsOf("en", video.key, video.params)).toBe("AI video: 深夜城市空镜 (version 2)");
    const song = takeLabel({ kind: "music", label: "片尾" }, 1);
    expect(wordsOf("zh", song.key, song.params)).toBe("AI 生成音乐：片尾（第 1 首）");
    const voice = takeLabel({ kind: "voice", label: "开场白" }, 1);
    expect(wordsOf("zh", voice.key, voice.params)).toBe("AI 配音：开场白");
  });

  it("排队的说法：前面几个、要等几分钟，没有就不说", () => {
    expect(wordsOf("zh", "generate.server.queued", { ahead: 3, minutes: 2 })).toBe("排队中，前面 3 个，约 2 分钟后开始");
    expect(wordsOf("zh", "generate.server.queued", {})).toBe("排队中");
    expect(wordsOf("en", "generate.server.queued", { ahead: 3 })).toBe("Queued, 3 ahead");
  });

  it("被拒的原因带 key，状态码仍是以前的 400", () => {
    const e = new AppError("generate.server.tooOld");
    expect(e).toMatchObject({ status: 400, message: "第一次提交已超过 20 小时，平台不再认得它，重交可能会再扣一次：请重新出卡确认" });
  });
});
