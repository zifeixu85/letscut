import { vi } from "vitest";
const env = vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-audio-role-${process.pid}`;
  process.env.AICUT_HOME = root;
  return { root };
});
import { execFile } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listenForRole } from "../src/server/audio-role.ts";
import { FFMPEG } from "../src/server/media.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { skipWithout } from "./local-tools.ts";

/**
 * 2026-11-13：30 秒的配乐被放进人声轨、按原音量、还被送去转写。
 * 现在：调用方说了用途听调用方的；文件名有线索按线索；6–45 秒没线索的听一下有没有人说话，听不出来当音乐。
 */

const sh = promisify(execFile);
const dir = join(env.root, "media");
const music = join(dir, "track01.wav"); // 30 s, chords, no words
const speech = join(dir, "take01.wav"); // ~30 s of a person talking (macOS say)
const speechNamedBgm = join(dir, "bgm-take.wav"); // talking, but the name says music
const musicNamedVoice = join(dir, "旁白-备用.wav"); // music, but the name says voice
const short = join(dir, "ding.wav"); // 3 s
const long = join(dir, "long.wav"); // 60 s of talking: the length decides, as before

let services: Services;
const transcribed: string[] = [];

beforeAll(async () => {
  await mkdir(dir, { recursive: true });
  const chords = (out: string, seconds: number) => sh(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", `sine=f=220:d=${seconds}`, "-f", "lavfi", "-i", `sine=f=277:d=${seconds}`, "-f", "lavfi", "-i", `sine=f=330:d=${seconds}`, "-filter_complex", "amix=inputs=3", out]);
  const words = "大家好，今天我们来聊一聊怎么用手机拍出好看的视频。首先要注意光线，其次是构图，最后是稳定。光线最好是侧光或者顺光，避免逆光。构图要留出头顶的空间，人物放在三分线上。";
  const say = async (out: string, seconds: number) => {
    const aiff = `${out}.aiff`;
    await sh("/usr/bin/say", ["-v", "Tingting", "-o", aiff, words.repeat(Math.ceil(seconds / 12))]);
    await sh(FFMPEG, ["-y", "-v", "error", "-i", aiff, "-t", String(seconds), out]);
    await rm(aiff, { force: true });
  };
  await Promise.all([chords(music, 30), chords(musicNamedVoice, 30), chords(short, 3), say(speech, 30), say(speechNamedBgm, 30), say(long, 60)]);
  services = new Services(new ProjectStore(join(env.root, "projects")), new Jobs());
  // the transcription itself is not what is tested: only what would be sent to it
  services.transcribeAssets = ((_pid: string, ids: string[]) => { transcribed.push(...ids); return { id: "job_x" }; }) as never;
}, 120_000);
afterAll(() => rm(env.root, { recursive: true, force: true }));

const importOne = async (path: string, opts: { role?: "voice" | "music" | "sfx" } = {}) => {
  transcribed.length = 0;
  const p = await services.store.create("音频用途");
  const { assets } = await services.importMedia(p.id, [path], { place: true, ...opts });
  const asset = assets[0]!;
  const after = await services.store.get(p.id);
  const track = after.tracks.find((t) => t.clips.some((c) => c.assetId === asset.id))!;
  const clip = track.clips.find((c) => c.assetId === asset.id)!;
  return { role: asset.role, track: track.kind, volume: clip.volume, transcribed: transcribed.includes(asset.id) };
};

describe("导入音频时判断用途", { timeout: 60_000 }, () => {
  it.skipIf(skipWithout("vision"))("听：说话的是人声，和弦是音乐", async () => {
    expect(await listenForRole(speech)).toBe("voice");
    expect(await listenForRole(music)).toBe("music");
  });

  it("30 秒纯音乐、名字没线索：放音乐轨、音乐的音量、不转写（以前进人声轨、原音量、转写）", async () => {
    expect(await importOne(music)).toEqual({ role: "music", track: "music", volume: 0.6, transcribed: false });
  });

  it.skipIf(skipWithout("vision", "asr"))("30 秒有人说话、名字没线索：人声轨、转写", async () => {
    expect(await importOne(speech)).toEqual({ role: "voice", track: "voice", volume: 1, transcribed: true });
  });

  it.skipIf(skipWithout("vision", "asr"))("文件名的线索比听到的优先", async () => {
    expect(await importOne(speechNamedBgm)).toMatchObject({ role: "music", track: "music", transcribed: false });
    expect(await importOne(musicNamedVoice)).toMatchObject({ role: "voice", track: "voice", transcribed: true });
  });

  it("调用方说了用途的永远听调用方的", async () => {
    expect(await importOne(music, { role: "voice" })).toMatchObject({ role: "voice", track: "voice" });
    expect(await importOne(speech, { role: "music" })).toMatchObject({ role: "music", track: "music", transcribed: false });
  });

  it("短于 6 秒、超过 45 秒的和以前一样，按时长", async () => {
    expect(await importOne(short)).toMatchObject({ role: "sfx", track: "sfx" });
    expect(await importOne(long)).toMatchObject({ role: "music", track: "music" });
  });
});
