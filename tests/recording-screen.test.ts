import { vi } from "vitest";
// app data in a temp dir of its own; the recorder is a stand-in script; no speech recognition (set before any module reads them)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-recording-screen-test-${process.pid}`;
  process.env.AICUT_WHISPER_DIR = "/nonexistent-asr";
});

import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DATA_ROOT, REPO_ROOT } from "../src/server/config.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import {
  cancelScreenRecording, pauseScreenRecording, recordingState, resumeScreenRecording, screenPermissions, screenSources,
  startScreenRecording, stopScreenRecording,
} from "../src/server/recording/screen.ts";
import { Hono } from "hono";
import { PRODUCT } from "../src/core/product.ts";
import { registerScreenRecordingRoutes } from "../src/server/recording/screen-routes.ts";
import "../src/server/recording/tools.ts";
import { callTool } from "../src/server/tools.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { setWindowSecret, WINDOW_HEADER } from "../src/server/window-gate.ts";

/**
 * 手动录屏的服务端：起录制器、暂停继续、停下后三条导入项目并按开始时刻摆好；取消就删掉文件。
 * 录制器换成一个照同样协议说话的替身脚本（真的录制器要屏幕权限，自测见 native/aicut-recorder/selftest）。
 * 会起 FFmpeg 和替身进程，属于 heavy 组：vite.config.ts 的 HEAVY_TESTS 里有 "recording-screen" 才跑（或设 AICUT_RECORDING_E2E=1）。
 */
const inHeavy = readFileSync(join(REPO_ROOT, "vite.config.ts"), "utf8").includes('"recording-screen"');
const suite = inHeavy || process.env.AICUT_RECORDING_E2E === "1" ? describe : describe.skip;

const FAKE = String.raw`#!/usr/bin/env node
// stand-in for aicut-recorder: same commands and JSON lines; copies ready-made files instead of recording
const fs = require("node:fs"), path = require("node:path");
const [cmd, ...rest] = process.argv.slice(2);
const opt = (k) => { const i = rest.indexOf("--" + k); return i >= 0 ? rest[i + 1] : undefined; };
const say = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const media = process.env.FAKE_MEDIA;
if (cmd === "permissions") { say({ screen: "granted", camera: "granted", microphone: "unknown", input: "denied" }); process.exit(0); }
if (cmd === "sources") { say({ displays: [{ id: 1, name: "内建显示器", width: 1512, height: 982, main: true }], windows: [], cameras: [{ id: "cam1", name: "相机" }], microphones: [{ id: "mic1", name: "麦克风", default: true }], permissions: { screen: "granted", camera: "granted", microphone: "granted", input: "granted" } }); process.exit(0); }
if (cmd !== "record") { say({ event: "error", fatal: true, message: "bad" }); process.exit(1); }
fs.writeFileSync(path.join(media, "record-args.json"), JSON.stringify(rest));
const out = opt("out"); fs.mkdirSync(out, { recursive: true });
const tracks = [["screen.mov", 100.0]];
fs.copyFileSync(path.join(media, "screen.mov"), path.join(out, "screen.mov"));
if (opt("camera")) { fs.copyFileSync(path.join(media, "camera.mov"), path.join(out, "camera.mov")); tracks.push(["camera.mov", 100.2]); }
if (opt("mic")) { fs.copyFileSync(path.join(media, "mic.m4a"), path.join(out, "mic.m4a")); tracks.push(["mic.m4a", 99.9]); }
fs.writeFileSync(path.join(out, "events.jsonl"), JSON.stringify({ t: 0.5, k: "down", b: "left", x: 10, y: 20 }) + "\n");
say({ event: "started", width: 1280, height: 720, fps: 30 });
say({ event: "level", mic: 0.4 });
let buf = "";
process.stdin.on("data", (d) => {
  buf += d;
  for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
    const c = JSON.parse(buf.slice(0, i)).cmd; buf = buf.slice(i + 1);
    if (c === "pause") say({ event: "paused" });
    if (c === "resume") say({ event: "resumed" });
    if (c === "stop" || c === "cancel") {
      const meta = { fps: 30, width: 1280, height: 720, originHost: 100.0, clicks: true, ended: c, tracks: tracks.map(([file, startHost]) => ({ file, frames: 60, written: true, startHost })) };
      fs.writeFileSync(path.join(out, "meta.json"), JSON.stringify(meta));
      say({ event: "stopped", reason: c, meta });
      process.exit(0);
    }
  }
});
`;

let services: Services;
const media = join(DATA_ROOT, "fixtures");

beforeAll(async () => {
  await mkdir(media, { recursive: true });
  const fake = join(DATA_ROOT, "fake-recorder.cjs");
  await writeFile(fake, FAKE);
  await chmod(fake, 0o755);
  process.env.AICUT_RECORDER = fake;
  process.env.FAKE_MEDIA = media;
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=30:duration=2", "-pix_fmt", "yuv420p", join(media, "screen.mov")]);
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=640x480:rate=30:duration=2", "-pix_fmt", "yuv420p", join(media, "camera.mov")]);
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:a", "aac", join(media, "mic.m4a")]);
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
});
afterAll(async () => { await rm(DATA_ROOT, { recursive: true, force: true }); });

suite("手动录屏（替身录制器）", () => {
  it("权限和来源照录制器说的读出来", async () => {
    expect(await screenPermissions()).toEqual({ screen: "granted", camera: "granted", microphone: "unknown", input: "denied" });
    const s = await screenSources();
    expect(s.displays[0]!.name).toBe("内建显示器");
    expect(s.microphones[0]!.default).toBe(true);
  });

  it("录、暂停、继续、停下：三条导入新项目，屏幕在主轨，人像是跟着剪的圆形小窗，麦克风在人声轨，按开始时刻对齐", { timeout: 60_000 }, async () => {
    const started = await startScreenRecording(services, { source: { kind: "display", id: 1 }, camera: "cam1", mic: "mic1", fps: 60 });
    await new Promise((r) => setTimeout(r, 200));
    expect(recordingState()!.phase).toBe("recording");
    pauseScreenRecording();
    await new Promise((r) => setTimeout(r, 100));
    expect(recordingState()!.phase).toBe("paused");
    resumeScreenRecording();
    await new Promise((r) => setTimeout(r, 100));
    const done = await stopScreenRecording();
    expect(done.phase).toBe("done");
    await new Promise((r) => setTimeout(r, 300));
    expect(recordingState()!.seconds).toBe(done.seconds);
    const p = await services.store.get(started.projectId);
    expect(p.name).toMatch(/^录屏 /);
    const clips = (kind: string) => p.tracks.filter((t) => t.kind === kind).flatMap((t) => t.clips);
    const screen = clips("video")[0]!;
    const cam = clips("overlay")[0]!;
    const mic = clips("voice")[0]!;
    expect(screen.start).toBe(0);
    expect(cam).toMatchObject({ start: 200_000, in: 0, sync: true, volume: 0, mask: { shape: "circle" } });
    expect(mic).toMatchObject({ start: 0, in: 100_000 });
    expect(new Set([screen.group, cam.group, mic.group])).toEqual(new Set([started.id]));
    expect(p.assets.filter((a) => a.tags.includes(`录制:${started.id}`))).toHaveLength(3);
    expect(existsSync(join(services.store.projectDir(p.id), "recordings", started.id, "events.jsonl"))).toBe(true);
  });

  it("取消：录制目录删掉，项目里不放东西", { timeout: 30_000 }, async () => {
    const started = await startScreenRecording(services, { source: { kind: "display", id: 1 }, camera: null, mic: null, fps: 60 });
    await new Promise((r) => setTimeout(r, 200));
    const done = await cancelScreenRecording();
    expect(done.phase).toBe("cancelled");
    expect(existsSync(join(services.store.projectDir(started.projectId), "recordings", started.id))).toBe(false);
    expect((await services.store.get(started.projectId)).tracks.flatMap((t) => t.clips)).toEqual([]);
  });

  it("同时只能录一个", { timeout: 30_000 }, async () => {
    await startScreenRecording(services, { source: { kind: "display", id: 1 }, camera: null, mic: null, fps: 30 });
    await expect(startScreenRecording(services, { source: { kind: "display", id: 1 }, camera: null, mic: null, fps: 30 })).rejects.toThrow("已经在录了");
    await cancelScreenRecording();
  });
});

suite("录屏的接口和 AI 工具", () => {
  const app = () => { const a = new Hono(); registerScreenRecordingRoutes(a, services); return a; };
  const json = (body: unknown) => ({ method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("AI 按名字摆好选项，草稿里记下；AI 不能开始录", async () => {
    const r = await callTool("set_screen_recording", { screen: "内建", camera: "相机", mic: "none", fps: 30 }, { author: "agent", services } as never) as { draft: Record<string, unknown> };
    expect(r.draft).toMatchObject({ source: { kind: "display", id: 1, name: "内建显示器" }, camera: "cam1", mic: null, fps: 30 });
    await expect(callTool("set_screen_recording", { camera: "不存在的相机" }, { author: "agent", services } as never)).rejects.toThrow("没有叫");
    const tools = (await import("../src/server/tools.ts")).toolCatalog().map((t) => t.name);
    expect(tools).toEqual(expect.arrayContaining(["get_screen_recording", "set_screen_recording"]));
    expect(tools.some((n) => /start_screen|record_screen/.test(n))).toBe(false);
  });

  it("开始录、弹权限询问只认窗口；草稿能改", async () => {
    const a = app();
    expect((await a.request("/api/recording/screen/start", { method: "POST" })).status).toBe(403);
    expect((await a.request("/api/recording/screen/permissions/request", { method: "POST", body: JSON.stringify({ kind: "camera" }) })).status).toBe(403);
    const d = await (await a.request("/api/recording/screen/draft", json({ countdown: 5 }))).json() as { countdown: number; fps: number };
    expect(d).toMatchObject({ countdown: 5, fps: 30 });
    const got = await (await a.request("/api/recording/screen")).json() as { draft: { countdown: number } };
    expect(got.draft.countdown).toBe(5);
  });

  it("录整屏时把当前构建的应用 ID 交给录制器排除", async () => {
    const a = app();
    const secret = "x".repeat(32);
    setWindowSecret(secret);
    try {
      const draft = await a.request("/api/recording/screen/draft", json({ source: { kind: "display", id: 1 }, camera: null, mic: null }));
      expect(draft.status).toBe(200);
      const started = await a.request("/api/recording/screen/start", { method: "POST", headers: { [WINDOW_HEADER]: secret } });
      expect(started.status).toBe(200);
      expect((await cancelScreenRecording()).phase).toBe("cancelled");
      const args = JSON.parse(readFileSync(join(media, "record-args.json"), "utf8")) as string[];
      expect(args).toContain("--display");
      expect(args).toContain("--exclude");
      expect(args[args.indexOf("--exclude") + 1]).toBe(`${PRODUCT.appId},com.github.Electron`);
    } finally {
      setWindowSecret("");
      if (recordingState()?.phase === "recording") await cancelScreenRecording();
    }
  });

  it("最近的录制：只列有手动录屏的项目", async () => {
    const empty = await services.store.create("没录过的");
    const rows = await (await app().request("/api/recording/screen/recent")).json() as Array<{ id: string; recordings: number }>;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.recordings > 0)).toBe(true);
    expect(rows.some((r) => r.id === empty.id)).toBe(false);
  });
});
