import { z } from "zod";
import { originalOf } from "../../core/derived.ts";
import type { Asset, Clip, FollowPath, Project, Track } from "../../core/model.ts";
import { clipGeometry, type ClipGeometry, type Rect } from "../../core/visuals/layout.ts";
import { registerTool } from "../tools.ts";
import { vision, visionCapabilities } from "./vision.ts";

/**
 * Text that sticks to something moving in the picture: track it on this Mac (Vision object tracking, or the largest
 * face), turn the source-frame motion into canvas offsets through the picture clip's layout, smooth it, and store it
 * on the text clip as a follow path (preview and export both draw from it).
 */

type Box = [number, number, number, number];
const us = (s: number) => Math.round(s * 1e6);

/** Canvas px ↔ source px through a clip's layout (rotation ignored). */
function mapper(g: ClipGeometry) {
  const full: Rect = g.crop ?? { x: 0, y: 0, w: g.source.width, h: g.source.height };
  return {
    toSource: (x: number, y: number) => ({ x: full.x + ((x - g.box.x) * full.w) / g.box.w, y: full.y + ((y - g.box.y) * full.h) / g.box.h }),
    toCanvas: (x: number, y: number) => ({ x: g.box.x + ((x - full.x) * g.box.w) / full.w, y: g.box.y + ((y - full.y) * g.box.h) / full.h }),
  };
}

/** The picture clip under a canvas point at timeline time `t` (top track first). */
function pictureAt(p: Project, t: number, point: { x: number; y: number }, canvas: { width: number; height: number }): { track: Track; clip: Clip; asset: Asset } | null {
  for (const track of p.tracks.filter((x) => (x.kind === "overlay" || x.kind === "video") && !x.hidden)) {
    for (const clip of track.clips) {
      const asset = clip.assetId ? p.assets.find((a) => a.id === clip.assetId) : undefined;
      if (!asset || asset.kind !== "video" || t < clip.start || t >= clip.start + clip.duration) continue;
      const g = clipGeometry(canvas, track.kind, clip, asset);
      if (point.x >= g.box.x && point.x <= g.box.x + g.box.w && point.y >= g.box.y && point.y <= g.box.y + g.box.h) return { track, clip, asset };
    }
  }
  return null;
}

/** Moving average over `n` samples each side (keeps the ends). */
function smooth(pts: Array<{ t: number; x: number; y: number }>, n: number) {
  return pts.map((p, i) => {
    const w = pts.slice(Math.max(0, i - n), i + n + 1);
    return { t: p.t, x: w.reduce((s, q) => s + q.x, 0) / w.length, y: w.reduce((s, q) => s + q.y, 0) / w.length };
  });
}

export async function followObject(p: Project, input: { clipId: string; target: "face" | "box"; box?: Box; at?: number; smoothing: number }): Promise<{ clipId: string; follow: FollowPath; seconds: number; lost: boolean }> {
  const canvas = { width: p.settings.width, height: p.settings.height };
  const text = p.tracks.flatMap((t) => t.clips).find((c) => c.id === input.clipId);
  if (!text || text.text === undefined) throw new Error("follow_object 要给一个文字片段（字幕或文字轨上的片段）");
  const at = input.at !== undefined ? us(input.at) : text.start;
  if (at < text.start || at >= text.start + text.duration) throw new Error("at 要在这个文字片段显示的时间里");
  // the target's canvas box at `at` (a face: found below, its box comes from the picture)
  const canvasBox = input.box ? { x: input.box[0] * canvas.width, y: input.box[1] * canvas.height, w: input.box[2] * canvas.width, h: input.box[3] * canvas.height } : null;
  if (input.target === "box" && !canvasBox) throw new Error("target=box 要给 box：[x, y, w, h]（0–1，画布左上角为原点），先用 look_at_video 看这一帧");
  const probe = canvasBox ? { x: canvasBox.x + canvasBox.w / 2, y: canvasBox.y + canvasBox.h / 2 } : { x: canvas.width / 2, y: canvas.height / 2 };
  const pic = pictureAt(p, at, probe, canvas);
  if (!pic) throw new Error("那个位置下面没有视频画面可以跟踪");
  const { clip: v, track } = pic;
  // a processed copy plays the same picture; a transparent one (.webm) is read from its original
  const copy = pic.asset.derivedFrom;
  const readable = copy && pic.asset.path.endsWith(".webm") ? originalOf(p, pic.asset) : pic.asset;
  const shift = readable === pic.asset ? 0 : copy?.offset ?? 0;
  const g = clipGeometry(canvas, track.kind, v, pic.asset);
  const map = mapper(g);
  const W = g.source.width, H = g.source.height;
  const srcAt = (tl: number) => (v.in + (tl - v.start) * v.speed + shift) / 1e6;
  const tlOf = (src: number) => v.start + (us(src) - shift - v.in) / v.speed;
  const from = Math.max(text.start, v.start), to = Math.min(text.start + text.duration, v.start + v.duration);

  // samples: centre of the followed thing in canvas px, by timeline time
  let samples: Array<{ t: number; x: number; y: number }> = [];
  let lost = false;
  if (input.target === "box" && canvasBox) {
    const a = map.toSource(canvasBox.x, canvasBox.y), b = map.toSource(canvasBox.x + canvasBox.w, canvasBox.y + canvasBox.h);
    const nb = [a.x / W, a.y / H, (b.x - a.x) / W, (b.y - a.y) / H].map((n) => Math.min(1, Math.max(0, n)).toFixed(4));
    const r = await vision<{ points: Array<{ t: number; box: Box; confidence: number }> }>(["track", "--in", readable.path, "--start", srcAt(at).toFixed(3), "--end", srcAt(to).toFixed(3), "--box", nb.join(",")]);
    lost = r.points.some((q) => q.confidence < 0.3);
    samples = r.points.filter((q) => q.confidence >= 0.3).map((q) => {
      const c = map.toCanvas((q.box[0] + q.box[2] / 2) * W, (q.box[1] + q.box[3] / 2) * H);
      return { t: tlOf(q.t), ...c };
    });
  } else {
    const r = await vision<{ samples: Array<{ t: number; faces: Array<{ box: Box }> }> }>(["faces", "--in", readable.path, "--start", srcAt(from).toFixed(3), "--end", srcAt(to).toFixed(3), "--step", "0.1"]);
    let last: { x: number; y: number } | null = null as { x: number; y: number } | null;
    for (const s of r.samples) {
      // the face nearest to the one followed so far (the largest one to begin with)
      const centres = s.faces.map((f) => ({ c: map.toCanvas((f.box[0] + f.box[2] / 2) * W, (f.box[1] + f.box[3] / 2) * H), size: f.box[3] }));
      const prev: { x: number; y: number } | null = last;
      const pick: { c: { x: number; y: number }; size: number } | undefined = prev
        ? centres.sort((m, n) => Math.hypot(m.c.x - prev.x, m.c.y - prev.y) - Math.hypot(n.c.x - prev.x, n.c.y - prev.y))[0]
        : centres.sort((m, n) => n.size - m.size)[0];
      if (!pick) { lost = true; continue; }
      last = pick.c;
      samples.push({ t: tlOf(s.t), ...pick.c });
    }
  }
  if (samples.length < 2) throw new Error(input.target === "face" ? "这段画面里没找到人脸" : "跟丢了：换一个更清楚的框，或者换个时间点再试");
  // offsets from where the thing is at `at` (the text keeps its place relative to it), smoothed, ~15 per second
  const calm = smooth(samples.sort((a, b) => a.t - b.t), Math.max(0, Math.round(input.smoothing)));
  const anchor = calm.reduce((best, q) => (Math.abs(q.t - at) < Math.abs(best.t - at) ? q : best), calm[0]!);
  const rel = calm.map((q) => ({
    t: Math.max(0, Math.round(q.t - text.start)),
    x: Math.round(((q.x - anchor.x) / canvas.width) * 10_000) / 10_000,
    y: Math.round(((q.y - anchor.y) / canvas.height) * 10_000) / 10_000,
  }));
  // thin to ~15 a second, keeping every point that moved noticeably since the last one kept
  const points: typeof rel = [];
  for (const [i, q] of rel.entries()) {
    const kept = points[points.length - 1];
    if (!kept || i === rel.length - 1 || q.t - kept.t >= 66_000 || Math.abs(q.x - kept.x) + Math.abs(q.y - kept.y) > 0.003) points.push(q);
  }
  return { clipId: text.id, follow: { points, target: input.target }, seconds: (to - from) / 1e6, lost };
}

registerTool({
  name: "follow_object",
  title: "文字跟随",
  description: "Make a text clip (title, label, sticker text, caption) move with something in the picture, tracked on this Mac. target face = the main face; target box = box [x, y, w, h] (0–1 of the canvas, top-left origin) around the thing at timeline time `at` (look_at_video first to see that frame and place the box). The text keeps its current position relative to the thing; place the text first (edit_timeline), then call this. smoothing 0–10 (default 3) calms the path. off=true makes it stand still again. In a 剪映 draft the text stays at its starting position.",
  input: z.object({
    projectId: z.string(),
    clipId: z.string(),
    target: z.enum(["face", "box"]).default("face"),
    box: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0.005).max(1), z.number().min(0.005).max(1)]).optional(),
    at: z.number().min(0).optional(),
    smoothing: z.number().min(0).max(10).default(3),
    off: z.boolean().default(false),
  }),
  mutates: true,
  handler: async (ctx, i) => {
    if (i.off) {
      await ctx.services.store.edit(i.projectId, [{ type: "unsetClipFields", clipId: i.clipId, fields: ["follow"] }], { author: ctx.author, label: "文字不再跟随", turnId: ctx.turnId });
      return { clipId: i.clipId, follow: null };
    }
    const caps = await visionCapabilities();
    if (!caps?.track || !caps.faces) throw new Error("这台电脑不支持画面跟踪（需要 macOS 14 或更新）");
    const p = await ctx.services.store.get(i.projectId);
    const r = await followObject(p, i);
    await ctx.services.store.edit(i.projectId, [{ type: "updateClip", clipId: r.clipId, patch: { follow: r.follow } }], { author: ctx.author, label: i.target === "face" ? "文字跟随人脸" : "文字跟随画面里的物体", turnId: ctx.turnId });
    return { clipId: r.clipId, points: r.follow.points.length, seconds: r.seconds, ...(r.lost ? { note: "中间有一段没跟上，那段保持在最后看到的位置" } : {}) };
  },
});
