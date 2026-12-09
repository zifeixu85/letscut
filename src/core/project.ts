import { nanoid } from "nanoid";
import { DEFAULT_TRACKS, Project, Settings, TextStyle, projectDuration, type Track } from "./model.ts";
import { applyOps, type OpInput } from "./ops.ts";
import { captionYFor } from "./safe-area.ts";

/**
 * A new project starts with music ducking off (口播里用处不大); a caller that picks a ducking level
 * (duckTo) or says so (ducking) keeps its choice. Projects made before this keep ducking on (unset = on).
 */
function placeCaptions(s: Settings, asked: Partial<Settings>): Settings {
  return asked.captionStyle ? s : { ...s, captionStyle: TextStyle.parse({ ...s.captionStyle, y: captionYFor(s) }) };
}

export function createProject(name: string, settings: Partial<Settings> = {}): Project {
  const at = new Date().toISOString();
  const tracks: Track[] = DEFAULT_TRACKS.map((t) => ({
    id: `trk_${nanoid(8)}`,
    kind: t.kind,
    name: t.name,
    muted: false,
    hidden: false,
    locked: false,
    clips: [],
  }));
  return Project.parse({
    id: `prj_${nanoid(10)}`,
    name,
    createdAt: at,
    updatedAt: at,
    settings: placeCaptions(Settings.parse("duckTo" in settings || "ducking" in settings ? settings : { ...settings, ducking: false }), settings),
    assets: [],
    tracks,
    memory: [],
    version: 0,
  });
}

/** Canvas presets offered in the editor (the canvas can change at any time). */
export const CANVAS_PRESETS = [
  { id: "9:16", name: "竖屏 9:16", hint: "抖音 · 视频号 · 小红书", width: 1080, height: 1920 },
  { id: "16:9", name: "横屏 16:9", hint: "B站 · YouTube · 西瓜", width: 1920, height: 1080 },
  { id: "1:1", name: "方形 1:1", hint: "信息流 · 朋友圈", width: 1080, height: 1080 },
  { id: "4:5", name: "竖版 4:5", hint: "小红书图文 · Instagram", width: 1080, height: 1350 },
  { id: "4:3", name: "4:3", hint: "课程录屏 · 怀旧", width: 1440, height: 1080 },
] as const;

const RATIOS: Array<[number, number]> = [[16, 9], [9, 16], [1, 1], [4, 3], [3, 4], [4, 5], [5, 4], [21, 9], [2, 1], [1, 2]];
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/**
 * Canvas for footage of w×h: the short side is 1080 (never upscaled beyond 1080p-class), common ratios snap
 * to their exact size, unusual ones (screen recordings) keep their own shape.
 */
export function canvasForFootage(w: number, h: number): { width: number; height: number } {
  if (!(w > 0 && h > 0)) return { width: 1920, height: 1080 };
  const r = w / h;
  const snap = RATIOS.find(([a, b]) => Math.abs(r / (a / b) - 1) < 0.03);
  const ratio = snap ? snap[0] / snap[1] : r;
  return ratio >= 1 ? { width: even(1080 * ratio), height: 1080 } : { width: 1080, height: even(1080 / ratio) };
}

/** "16:9", "9:16"… for a canvas, or the reduced ratio of an unusual one. */
export function aspectLabel(width: number, height: number): string {
  const hit = RATIOS.find(([a, b]) => Math.abs(width / height / (a / b) - 1) < 0.01);
  if (hit) return `${hit[0]}:${hit[1]}`;
  return width >= height ? `${(width / height).toFixed(2)}:1` : `1:${(height / width).toFixed(2)}`;
}

/** The part of a project between `start` and `end` (µs), moved to time 0 on every track. */
export function trimToRange(p: Project, start: number, end: number): Project {
  const total = projectDuration(p);
  const ops: OpInput[] = [];
  if (end < total) ops.push({ type: "rippleDelete", range: { start: end, end: total } });
  if (start > 0) ops.push({ type: "rippleDelete", range: { start: 0, end: start } });
  return ops.length ? applyOps(p, ops) : p;
}
