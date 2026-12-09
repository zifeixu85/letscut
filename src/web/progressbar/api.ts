import type { SegmentInput } from "../../core/progressbar/ops.ts";

export interface CoverDone { found: boolean; note?: string; segments?: Array<{ start: number; title: string }>; error?: string }

/** 盖住原进度条: reads the footage and puts ours over the bar burned into it. */
export async function coverBurned(projectId: string, signal?: AbortSignal): Promise<CoverDone> {
  const r = await fetch(`/api/progressbar/projects/${projectId}/cover`, { method: "POST", headers: { "x-aicut-client": "1" }, signal });
  const data = (await r.json().catch(() => ({}))) as CoverDone;
  if (!r.ok || data.error) throw new Error(data.error ?? `识别失败（${r.status}）`);
  return data;
}

/** 按文稿自动分段. Everything else about the bar is an ordinary edit. */
export async function outline(projectId: string, signal?: AbortSignal, count?: number): Promise<SegmentInput[]> {
  const r = await fetch(`/api/progressbar/projects/${projectId}/outline`, { method: "POST", headers: { "content-type": "application/json", "x-aicut-client": "1" }, body: JSON.stringify({ count }), signal });
  const data = (await r.json().catch(() => ({}))) as { segments?: SegmentInput[]; error?: string };
  if (!r.ok || !data.segments) throw new Error(data.error ?? `分段失败（${r.status}）`);
  return data.segments;
}
