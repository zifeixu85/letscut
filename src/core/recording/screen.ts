import { z } from "zod";

/**
 * 手动录屏的数据形状，服务端（src/server/recording/screen*.ts）和录屏台页面共用。
 * 录制器（native/aicut-recorder）说什么、草稿里记什么、页面上显示的状态是什么。
 */

const Permission = z.enum(["granted", "denied", "unknown"]);
export const Permissions = z.object({ screen: Permission, camera: Permission, microphone: Permission, input: Permission });
export type Permissions = z.infer<typeof Permissions>;
export type PermissionKind = keyof Permissions;

const Device = z.object({ id: z.string(), name: z.string(), default: z.boolean().optional() });
export const Sources = z.object({
  displays: z.array(z.object({ id: z.number(), name: z.string(), width: z.number(), height: z.number(), main: z.boolean() })),
  windows: z.array(z.object({ id: z.number(), title: z.string(), app: z.string(), bundle: z.string(), width: z.number(), height: z.number() })),
  cameras: z.array(Device),
  microphones: z.array(Device),
  permissions: Permissions,
});
export type Sources = z.infer<typeof Sources>;

/** 这次要录什么；source 为空时悬浮条让人在屏幕上点选 */
export const Draft = z.object({
  source: z.object({ kind: z.enum(["display", "window"]), id: z.number().int().nonnegative(), name: z.string().max(200).default("") }).nullable().default(null),
  camera: z.string().max(200).nullable().default(null),
  mic: z.string().max(200).nullable().default(null),
  fps: z.union([z.literal(30), z.literal(60)]).default(60),
  /** 开录前倒数几秒 */
  countdown: z.number().int().min(0).max(10).default(3),
});
export type Draft = z.infer<typeof Draft>;

export type RecordingPhase = "recording" | "paused" | "saving" | "done" | "failed" | "cancelled";

export interface RecordingState {
  id: string;
  projectId: string;
  phase: RecordingPhase;
  /** 录了多少秒（暂停的不算） */
  seconds: number;
  /** 麦克风音量 0–1 */
  level: number;
  width?: number;
  height?: number;
  /** 不致命的问题（摄像头打不开、录制源断开） */
  notes: string[];
  error?: string;
}

/** 实时主题上的两种消息 */
export type RecordingMessage = { type: "draft"; draft: Draft } | { type: "recording"; state: RecordingState | null };
export const RECORDING_TOPIC = "recording";
