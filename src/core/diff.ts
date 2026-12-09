import { canvasChange } from "./canvas/model.ts";
import { projectDuration, type Clip, type Project, type TrackKind } from "./model.ts";

export interface ProjectDiff {
  added: string[];
  removed: string[];
  changed: string[];
  /** project length before and after (µs) */
  durationBefore: number;
  durationAfter: number;
  /** plain-language summary: length change and which parts of the edit were touched */
  summary: string;
}

const key = (c: Clip) => JSON.stringify(c);

const PART: Record<TrackKind, string> = { video: "画面", overlay: "画中画", text: "文字", caption: "字幕", voice: "人声", music: "音乐", sfx: "音效" };

/** 1分19秒 / 3.2秒 */
export function spokenDuration(us: number): string {
  const s = Math.abs(us) / 1e6;
  if (s < 60) return `${s < 10 ? s.toFixed(1).replace(/\.0$/, "") : Math.round(s)}秒`;
  const m = Math.floor(s / 60);
  const r = Math.round(s % 60);
  return r ? `${m}分${r}秒` : `${m}分钟`;
}

/** mm:ss (h:mm:ss past an hour) */
export function clock(us: number): string {
  const s = Math.round(us / 1e6);
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** How the project length changed, e.g. "缩短 1分19秒（16:11 → 14:52）"; empty when it did not. */
export function durationChange(before: number, after: number): string {
  if (Math.abs(after - before) < 50_000) return "";
  return `${after < before ? "缩短" : "延长"} ${spokenDuration(after - before)}（${clock(before)} → ${clock(after)}）`;
}

/** Clip-level diff used to highlight what an edit (or an AI turn) changed. */
export function diffProjects(before: Project, after: Project): ProjectDiff {
  const a = new Map<string, Clip>();
  const b = new Map<string, Clip>();
  const part = new Map<string, TrackKind>();
  for (const t of before.tracks) for (const c of t.clips) { a.set(c.id, c); part.set(c.id, t.kind); }
  for (const t of after.tracks) for (const c of t.clips) { b.set(c.id, c); part.set(c.id, t.kind); }
  const added = [...b.keys()].filter((id) => !a.has(id));
  const removed = [...a.keys()].filter((id) => !b.has(id));
  const changed = [...b.keys()].filter((id) => a.has(id) && key(a.get(id)!) !== key(b.get(id)!));
  const durationBefore = projectDuration(before);
  const durationAfter = projectDuration(after);
  const parts: string[] = [];
  const length = durationChange(durationBefore, durationAfter);
  if (length) parts.push(length);
  const touched = [...new Set([...added, ...removed, ...changed].map((id) => part.get(id)!))].map((k) => PART[k]);
  if (touched.length) parts.push(`涉及${touched.join("、")}`);
  const assetsAdded = after.assets.length - before.assets.length;
  if (assetsAdded > 0) parts.push(`导入素材 ${assetsAdded} 个`);
  const flags = (t: Project["tracks"][number]) => `${t.name}|${t.muted}|${t.hidden}|${t.locked}`;
  const prevTracks = new Map(before.tracks.map((t) => [t.id, flags(t)]));
  if (!parts.length && after.tracks.some((t) => prevTracks.has(t.id) && prevTracks.get(t.id) !== flags(t))) parts.push("改了轨道设置");
  if (!parts.length && JSON.stringify(before.settings) !== JSON.stringify(after.settings)) parts.push("更新了项目设置");
  // the canvas and the project's own assets (core/canvas): 「画布：挪了 3 张」「改了资产」
  const canvas = parts.length ? "" : canvasChange(before, after);
  if (canvas) parts.push(canvas);
  // the storyboard (core/storyboard/model.ts): every write of it counts its rev up
  const board = (p: Project) => { const s = p.storyboard as { id?: unknown; rev?: unknown } | undefined; return s ? `${String(s.id)}#${String(s.rev)}` : ""; };
  if (!parts.length && board(before) !== board(after)) parts.push("改了分镜");
  return { added, removed, changed, durationBefore, durationAfter, summary: parts.join(" · ") || "时间线没有变化" };
}
