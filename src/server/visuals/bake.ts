import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { nanoid } from "nanoid";
import { clipEnd, type Asset, type Clip, type Project } from "../../core/model.ts";
import { baseSize, clipGeometry, evenRect, transformFor } from "../../core/visuals/layout.ts";
import { CACHE_DIR } from "../config.ts";
import { PREMULTIPLY, PRORES_4444 } from "../graphics.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";
import { maskPng, platePng, windowFilters } from "./masks.ts";

/**
 * Shaped pictures for editors that cannot draw our masks (剪映): the clip's part of the source is rendered
 * once, already cut to its shape with border and shadow, as a transparent ProRes 4444 file the size of the
 * picture (premultiplied alpha, like every ProRes made for 剪映). The clip then points at that file and keeps
 * its exact place on the canvas.
 */

const DIR = join(CACHE_DIR, "baked");
/** Longer shaped clips are not baked (file size); they export unshaped with a note. */
export const BAKE_LIMIT_US = 180_000_000;

export async function bakeShapedClip(p: Project, kind: "video" | "overlay", c: Clip, a: Asset): Promise<{ asset: Asset; clip: Clip } | null> {
  if (!c.mask || a.kind === "audio") return null;
  const canvas = { width: p.settings.width, height: p.settings.height };
  const g = clipGeometry(canvas, kind, c, a);
  const box = evenRect(g.box);
  const crop = g.crop!;
  const src = g.source;
  const m = g.mask!;
  const plate = await platePng(box.w, box.h, m);
  const pad = plate?.pad ?? 0;
  // "pm": premultiplied alpha (files baked before that were straight and are made again)
  const key = createHash("sha1").update(JSON.stringify(["pm", a.path, c.in, c.duration, c.speed, crop, box.w, box.h, m])).digest("hex").slice(0, 16);
  await mkdir(DIR, { recursive: true });
  const file = join(DIR, `${key}.mov`);
  if (!existsSync(file)) {
    const seconds = c.duration / 1e6;
    const input = a.kind === "image" ? ["-loop", "1", "-t", seconds.toFixed(3), "-i", a.path] : [...(a.path.endsWith(".webm") ? ["-c:v", "libvpx-vp9"] : []), "-ss", (c.in / 1e6).toFixed(3), "-t", ((c.duration * c.speed) / 1e6).toFixed(3), "-i", a.path];
    const args = ["-y", "-v", "error", ...input];
    const filters = [`[0:v]setpts=(PTS-STARTPTS)/${c.speed},fps=${p.settings.fps},${windowFilters(crop, src, box.w, box.h).join(",")},format=rgba[c]`];
    let last = "[c]";
    let n = 1;
    if (m.radius > 0.5) {
      args.push("-loop", "1", "-t", (seconds + 0.5).toFixed(3), "-i", await maskPng(box.w, box.h, m.radius));
      filters.push(`[${n}:v]format=gray[m]`, `[c][m]alphamerge[am]`);
      last = "[am]";
      n++;
    }
    if (plate) {
      args.push("-loop", "1", "-t", (seconds + 0.5).toFixed(3), "-i", plate.path);
      filters.push(`[${n}:v]format=rgba[pl]`, `[pl]${last}overlay=${pad}:${pad}:format=auto:shortest=1[pm]`);
      last = "[pm]";
    }
    const tmp = join(DIR, `.${nanoid(6)}.mov`);
    try {
      filters.push(`${last}${PREMULTIPLY}[out]`);
      await run(FFMPEG, [...args, "-filter_complex", filters.join(";"), "-map", "[out]", "-t", seconds.toFixed(3), "-an", ...PRORES_4444, tmp], { nice: true });
      await rename(tmp, file);
    } finally {
      await rm(tmp, { force: true });
    }
  }
  const w = box.w + 2 * pad;
  const h = box.h + 2 * pad;
  const asset: Asset = { id: `ast_bake_${key}`, kind: "video", name: `${a.name}（形状）`, path: file, duration: c.duration, width: w, height: h, fps: p.settings.fps, hasAudio: false, role: "footage", tags: ["形状画面"] };
  const target = { x: box.x - pad, y: box.y - pad, w, h };
  const base = baseSize("overlay", {}, asset, { width: w, height: h }, canvas);
  const { mask: _m, fit: _f, focus: _fo, ...rest } = c;
  return { asset, clip: { ...rest, assetId: asset.id, in: 0, speed: 1, duration: c.duration, transform: transformFor(target, base, canvas, { opacity: g.opacity, rotation: g.rotation }) } };
}

/** The project with every shaped clip replaced by its baked picture; notes say what could not be baked. */
export async function bakeShapes(p: Project): Promise<{ project: Project; notes: string[] }> {
  const notes: string[] = [];
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const extra: Asset[] = [];
  const sound: Clip[] = [];
  const tracks: Project["tracks"] = [];
  for (const t of p.tracks) {
    if (t.kind !== "video" && t.kind !== "overlay") { tracks.push(t); continue; }
    const clips: Clip[] = [];
    for (const c of t.clips) {
      const a = c.assetId ? assets.get(c.assetId) : undefined;
      if (!c.mask || !a) { clips.push(c); continue; }
      if (c.duration > BAKE_LIMIT_US) {
        notes.push(`「${c.label ?? a.name}」${Math.round(c.duration / 1e6)} 秒的形状画面太长，剪映草稿里按普通画面导出，形状请在剪映里加蒙版`);
        const { mask: _m, ...plain } = c;
        clips.push(plain);
        continue;
      }
      const baked = await bakeShapedClip(p, t.kind, c, a);
      if (!baked) { clips.push(c); continue; }
      // baked pictures are silent: the original sound moves to an audio track of its own
      if (c.volume > 0 && a.hasAudio && !t.muted) { const { mask: _m, transform: _t, ...audio } = c; sound.push({ ...audio, id: `${c.id}_aud` }); }
      extra.push(baked.asset);
      clips.push(baked.clip);
    }
    tracks.push({ ...t, clips: clips.sort((x, y) => x.start - y.start || clipEnd(x) - clipEnd(y)) });
  }
  if (sound.length) tracks.push({ id: "trk_baked_sound", kind: "voice", name: "形状画面原声", muted: false, hidden: false, locked: false, clips: sound });
  return { project: { ...p, assets: [...p.assets, ...extra], tracks }, notes };
}
