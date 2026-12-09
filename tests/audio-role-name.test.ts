import { describe, expect, it } from "vitest";
import { audioRoleByName, roleFromName } from "../src/server/audio-role.ts";

/** 导入的音频是干什么的：文件名里的线索和时长（src/server/audio-role.ts；不用听的那部分） */
describe("按文件名和时长猜音频用途", () => {
  it("文件名里有明确线索的按线索", () => {
    for (const n of ["bgm.m4a", "BGM_01.mp3", "片头配乐.wav", "背景音乐-轻快.mp3", "My Song.aac", "intro-music.mp3"]) expect(roleFromName(n), n).toBe("music");
    for (const n of ["sfx_whoosh.wav", "音效-叮.mp3", "click fx.wav"]) expect(roleFromName(n), n).toBe("sfx");
    for (const n of ["旁白-第一段.m4a", "voiceover.wav", "VO_take2.mp3", "配音.aiff", "口播录音.m4a", "podcast-ep3.mp3"]) expect(roleFromName(n), n).toBe("voice");
  });

  it("没有线索、或者两种线索都有，就不算线索；词要整词才算", () => {
    for (const n of ["audio1.mp3", "新录制.m4a", "voice_music_mix.wav", "volume-test.mp3", "beatrice.mp3", "effective.wav"]) expect(roleFromName(n), n).toBeUndefined();
  });

  it("没有线索时：超过 45 秒是音乐、短于 6 秒是音效（和以前一样）；中间的先当音乐，要听一下", () => {
    expect(audioRoleByName("a.mp3", 120)).toEqual({ role: "music", sure: true });
    expect(audioRoleByName("a.mp3", 3)).toEqual({ role: "sfx", sure: true });
    expect(audioRoleByName("a.mp3", 30)).toEqual({ role: "music", sure: false });
    expect(audioRoleByName("bgm.mp3", 30)).toEqual({ role: "music", sure: true });
    expect(audioRoleByName("旁白.mp3", 120)).toEqual({ role: "voice", sure: true });
  });
});
