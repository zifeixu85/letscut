import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { nanoid } from "nanoid";
import { z } from "zod";
import { US } from "../../core/model.ts";
import { placeRecordingOps } from "../../core/recording/screen-place.ts";
import { live } from "../base/live.ts";
import { BUNDLED, REPO_ROOT, resourcePath } from "../config.ts";
import { run, spawnTracked } from "../process.ts";
import type { Services } from "../services.ts";
import { Permissions, Sources, RECORDING_TOPIC, type PermissionKind, type RecordingPhase, type RecordingState } from "../../core/recording/screen.ts";

/**
 * 手动录屏：起原生录制器（native/aicut-recorder），一次只录一个；录完把屏幕、摄像头、麦克风导入项目并摆上时间线。
 * 状态推给主题 RECORDING_TOPIC（悬浮条、工作台页面、AI 都看这一份）。
 */

export { RECORDING_TOPIC } from "../../core/recording/screen.ts";

export function recorderBinary(): string {
  if (process.env.AICUT_RECORDER) return process.env.AICUT_RECORDER;
  return BUNDLED ? resourcePath("bin/aicut-recorder", "bin/aicut-recorder") : join(REPO_ROOT, "bin/aicut-recorder");
}

export { Permissions, Sources, type PermissionKind } from "../../core/recording/screen.ts";

async function ask(args: string[]): Promise<unknown> {
  const r = await run(recorderBinary(), args, { check: false });
  const line = r.stdout.trim().split("\n").pop() ?? "";
  const data = line ? (JSON.parse(line) as { event?: string; message?: string }) : null;
  if (r.code !== 0 || !data || data.event === "error") throw new Error(data?.message ?? `录制器出错（${r.code}）`);
  return data;
}

/** 现在给了哪些权限；不会弹系统窗口 */
export async function screenPermissions(): Promise<Permissions> { return Permissions.parse(await ask(["permissions"])); }
export async function screenSources(): Promise<Sources> { return Sources.parse(await ask(["sources"])); }
/** 弹系统自己的权限询问。只在有人在窗口里点了按钮时调 */
export async function requestPermission(kind: PermissionKind): Promise<boolean> {
  return z.object({ granted: z.boolean() }).parse(await ask(["request", "--kind", kind])).granted;
}

export const ScreenChoice = z.object({
  source: z.object({ kind: z.enum(["display", "window"]), id: z.number().int().nonnegative() }),
  camera: z.string().max(200).nullable().default(null),
  mic: z.string().max(200).nullable().default(null),
  fps: z.union([z.literal(30), z.literal(60)]).default(60),
});
export type ScreenChoice = z.infer<typeof ScreenChoice>;

export type { RecordingPhase, RecordingState } from "../../core/recording/screen.ts";

const Track = z.object({ file: z.string(), frames: z.number(), written: z.boolean(), startHost: z.number().optional(), endHost: z.number().optional(), gaps: z.number().optional(), error: z.string().optional() });
const Meta = z.object({ fps: z.number(), width: z.number(), height: z.number(), originHost: z.number(), clicks: z.boolean(), tracks: z.array(Track), ended: z.string() });
export type RecordingMeta = z.infer<typeof Meta>;

interface Live {
  state: RecordingState;
  child: ChildProcess;
  dir: string;
  /** 录制开始的时刻（毫秒，墙上时间）和暂停累计 */
  startedAt: number;
  pausedAt: number | null;
  pausedMs: number;
  done: Promise<RecordingState>;
}

let current: Live | null = null;

function seconds(l: Live): number {
  // a recording that ended keeps the length it had
  if (l.state.phase !== "recording" && l.state.phase !== "paused") return l.state.seconds;
  const now = l.pausedAt ?? Date.now();
  return l.startedAt ? Math.max(0, (now - l.startedAt - l.pausedMs) / 1000) : 0;
}

function push(l: Live): void {
  l.state = { ...l.state, seconds: Math.round(seconds(l) * 10) / 10 };
  live.publish(RECORDING_TOPIC, { type: "recording", state: l.state });
}

export function recordingState(): RecordingState | null {
  return current ? { ...current.state, seconds: Math.round(seconds(current) * 10) / 10 } : null;
}

/** 录屏要录进的项目：给了就用它，没给就新建一个「录屏 月-日 时:分」 */
async function targetProject(services: Services, projectId?: string): Promise<string> {
  if (projectId) return (await services.store.get(projectId)).id;
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return (await services.store.create(`录屏 ${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`)).id;
}

/**
 * 开始录。`exclude`：不入镜的应用（按 bundle id；本应用自己的窗口）。同时只能有一个在录。
 * 返回时录制器已经起来了；第一帧到了以后状态变成 recording 并推送。
 */
/** 一段录制最长多久（秒）：到了录制器自己停下存好 */
export const MAX_SCREEN_SECONDS = 4 * 3600;

export async function startScreenRecording(services: Services, choice: ScreenChoice, o: { projectId?: string; exclude?: string[]; maxSeconds?: number } = {}): Promise<RecordingState> {
  if (current && (current.state.phase === "recording" || current.state.phase === "paused" || current.state.phase === "saving")) throw new Error("已经在录了：先停下这一段");
  const projectId = await targetProject(services, o.projectId);
  const id = `rec_${nanoid(8)}`;
  const dir = join(services.store.projectDir(projectId), "recordings", id);
  const args = ["record", "--out", dir, choice.source.kind === "window" ? "--window" : "--display", String(choice.source.id), "--fps", String(choice.fps), "--max-seconds", String(Math.min(o.maxSeconds ?? MAX_SCREEN_SECONDS, MAX_SCREEN_SECONDS))];
  if (choice.camera) args.push("--camera", choice.camera);
  if (choice.mic) args.push("--mic", choice.mic);
  if (o.exclude?.length) args.push("--exclude", o.exclude.join(","));
  const child = spawnTracked(recorderBinary(), args, { stdio: ["pipe", "pipe", "pipe"] });
  const l: Live = {
    state: { id, projectId, phase: "recording", seconds: 0, level: 0, notes: [] },
    child, dir, startedAt: 0, pausedAt: null, pausedMs: 0, done: Promise.resolve(null as never),
  };
  current = l;
  l.done = new Promise<RecordingState>((resolve) => {
    let buf = "";
    let stopped: { reason: string; meta: unknown } | null = null;
    child.stdout?.on("data", (d: Buffer) => {
      buf += d.toString("utf8");
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let e: Record<string, unknown>;
        try { e = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
        if (e.event === "started") { l.startedAt = Date.now(); l.state = { ...l.state, width: Number(e.width), height: Number(e.height) }; push(l); }
        else if (e.event === "level") { l.state = { ...l.state, level: Number(e.mic) || 0 }; push(l); }
        else if (e.event === "paused") { l.pausedAt = Date.now(); l.state = { ...l.state, phase: "paused" }; push(l); }
        else if (e.event === "resumed") { if (l.pausedAt) l.pausedMs += Date.now() - l.pausedAt; l.pausedAt = null; l.state = { ...l.state, phase: "recording" }; push(l); }
        else if (e.event === "error") {
          if (e.fatal) l.state = { ...l.state, phase: "failed", error: String(e.message ?? "录制器出错") };
          else l.state = { ...l.state, notes: [...l.state.notes, String(e.message ?? "")] };
          push(l);
        } else if (e.event === "stopped") stopped = { reason: String(e.reason ?? "stop"), meta: e.meta };
      }
    });
    child.on("close", () => {
      void finish(services, l, stopped).then(resolve, (err: unknown) => {
        l.state = { ...l.state, phase: "failed", error: err instanceof Error ? err.message : String(err) };
        push(l);
        resolve(l.state);
      });
    });
  });
  push(l);
  return l.state;
}

/** 录制器退出以后：取消就删掉这次的文件；否则导入项目、摆上时间线 */
async function finish(services: Services, l: Live, stopped: { reason: string; meta: unknown } | null): Promise<RecordingState> {
  if (l.pausedAt) { l.pausedMs += Date.now() - l.pausedAt; l.pausedAt = null; }
  const secs = seconds(l);
  if (stopped?.reason === "cancel") {
    await rm(l.dir, { recursive: true, force: true });
    l.state = { ...l.state, phase: "cancelled", seconds: secs };
    push(l);
    return l.state;
  }
  if (l.state.phase === "failed" && !existsSync(join(l.dir, "meta.json"))) return l.state;
  l.state = { ...l.state, phase: "saving", seconds: secs };
  push(l);
  const meta = Meta.parse(stopped?.meta ?? JSON.parse(await readFile(join(l.dir, "meta.json"), "utf8")));
  await importRecording(services, l.state.projectId, l.state.id, l.dir, meta);
  l.state = { ...l.state, phase: "done" };
  push(l);
  return l.state;
}

/** 录好的几条导入项目（原文件留在录制目录里不动），按录制器记下的开始时刻摆上时间线 */
export async function importRecording(services: Services, projectId: string, id: string, dir: string, meta: RecordingMeta): Promise<void> {
  const file = (name: string) => meta.tracks.find((t) => t.file === name && t.written);
  const offset = (name: string) => Math.round(((file(name)?.startHost ?? meta.originHost) - meta.originHost) * US);
  const tags = ["录屏", `录制:${id}`];
  const screenFile = file("screen.mov");
  if (!screenFile) throw new Error("这次没有录到屏幕");
  const videos = ["screen.mov", "camera.mov"].filter((n) => file(n)).map((n) => join(dir, n));
  const imported = await services.importMedia(projectId, videos, { place: false, transcribe: false, author: "user", tags });
  const micPath = file("mic.m4a") ? join(dir, "mic.m4a") : null;
  const mic = micPath ? (await services.importMedia(projectId, [micPath], { place: false, transcribe: true, role: "voice", author: "user", tags })).assets[0] : undefined;
  const byPath = (n: string) => imported.assets.find((a) => a.path === join(dir, n));
  const screen = byPath("screen.mov");
  if (!screen) throw new Error("录到的屏幕导不进项目");
  const camera = byPath("camera.mov");
  const p = await services.store.get(projectId);
  const ops = placeRecordingOps(p, {
    screen: { asset: screen, offset: 0 },
    camera: camera ? { asset: camera, offset: offset("camera.mov") } : undefined,
    mic: mic ? { asset: mic, offset: offset("mic.m4a") } : undefined,
    group: id, label: "录屏",
  });
  await services.store.edit(projectId, ops, { author: "user", label: "放上这次录屏" });
}

function command(cmd: "pause" | "resume" | "stop" | "cancel"): RecordingState {
  if (!current || current.child.exitCode !== null) throw new Error("现在没有在录");
  current.child.stdin?.write(`${JSON.stringify({ cmd })}\n`);
  return recordingState()!;
}

export const pauseScreenRecording = () => command("pause");
export const resumeScreenRecording = () => command("resume");
/** 停下并导入项目；等导入做完才返回 */
export async function stopScreenRecording(): Promise<RecordingState> {
  const l = current;
  command("stop");
  return l!.done;
}
/** 丢掉这一次：录制器停下，文件删掉 */
export async function cancelScreenRecording(): Promise<RecordingState> {
  const l = current;
  command("cancel");
  return l!.done;
}
