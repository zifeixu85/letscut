import { Mask, type Asset, type Project } from "../model.ts";
import type { OpInput } from "../ops.ts";
import { baseSize, cornerBox, maskWindow, sourceSize, transformFor, type Corner } from "../visuals/layout.ts";

/**
 * 一次手动录屏怎么摆上时间线：屏幕放主视频轨从 0 开始；摄像头做圆形小窗放叠加轨，跟着口播一起剪（sync）；
 * 麦克风放人声轨。各条按录制器记下的开始时刻对齐（offset，相对屏幕第一帧，微秒，可以是负的）。
 */

export interface PlacedTrack {
  asset: Pick<Asset, "id" | "duration" | "width" | "height" | "role">;
  /** 这一条的第一帧比屏幕第一帧晚多少（µs）；早于屏幕的那一截剪掉 */
  offset: number;
}

export interface RecordingPlacement {
  screen: PlacedTrack;
  camera?: PlacedTrack;
  mic?: PlacedTrack;
  /** 同一次录制的片段一起选、一起删 */
  group: string;
  label: string;
  /** 人像小窗放在哪个角、多大（画面短边的几分之几） */
  corner?: Corner;
  size?: number;
}

export const CAMERA_CORNER: Corner = "bl";
export const CAMERA_SIZE = 0.26;

/** 早于屏幕开始的那一截剪掉，晚的往后挪 */
function span(t: PlacedTrack): { start: number; in: number; duration: number } | null {
  const start = Math.max(0, t.offset);
  const skip = Math.max(0, -t.offset);
  const duration = t.asset.duration - skip;
  return duration > 40_000 ? { start, in: skip, duration } : null;
}

export function placeRecordingOps(p: Project, r: RecordingPlacement): OpInput[] {
  const canvas = { width: p.settings.width, height: p.settings.height };
  const ops: OpInput[] = [];
  const screen = span(r.screen);
  if (!screen) throw new Error("录到的屏幕太短");
  ops.push({ type: "addClip", trackKind: "video", clip: { assetId: r.screen.asset.id, ...screen, volume: 0, group: r.group, label: r.label } });
  const cam = r.camera && span(r.camera);
  if (r.camera && cam) {
    const mask = Mask.parse({ shape: "circle", zoom: 1.15, border: 6, borderColor: "#FFFFFF", shadow: 0.5 });
    const win = maskWindow(sourceSize(r.camera.asset, canvas), mask);
    const box = cornerBox(canvas, r.corner ?? CAMERA_CORNER, r.size ?? CAMERA_SIZE, win.w / win.h);
    const base = baseSize("overlay", {}, r.camera.asset, { width: win.w, height: win.h }, canvas);
    ops.push({ type: "addClip", trackKind: "overlay", clip: { assetId: r.camera.asset.id, ...cam, volume: 0, sync: true, group: r.group, mask, transform: transformFor(box, base, canvas), label: "人像" } });
  }
  const mic = r.mic && span(r.mic);
  if (r.mic && mic) ops.push({ type: "addClip", trackKind: "voice", clip: { assetId: r.mic.asset.id, ...mic, group: r.group, label: "麦克风" } });
  return ops;
}
