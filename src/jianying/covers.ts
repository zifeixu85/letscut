import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { nanoid } from "nanoid";
import { coverRect, edgeStrip, isCoverTrack, SIDE_NAME, type Cover, type Rect } from "../core/cover.ts";
import { clipEnd, type Asset, type Clip, type Project } from "../core/model.ts";
import { baseSize, clipGeometry, transformFor } from "../core/visuals/layout.ts";
import { DATA_ROOT } from "../server/config.ts";
import { FFMPEG } from "../server/media.ts";
import { run } from "../server/process.ts";
import { writeAtomic } from "../server/base/json-file.ts";

/**
 * Covers (core/cover.ts) for a 剪映 draft: each becomes a picture of its colour, exactly where the cover is, on its own
 * track. A cover that takes its colour from one side follows the picture frame by frame in our export; 剪映 has nothing
 * like it, so the draft gets that side's average colour in the footage, and the export says so.
 */

const DIR = join(DATA_ROOT, "graphics", "covers");

function uint32(n: number): Buffer { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; }
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(b: Buffer): number { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type: string, data: Buffer): Buffer { const t = Buffer.from(type, "latin1"); return Buffer.concat([uint32(data.length), t, data, uint32(crc32(Buffer.concat([t, data])))]); }

/** An opaque PNG of one colour. */
export function solidPng(width: number, height: number, hex: string): Buffer {
  const rgb = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set(rgb, 1 + x * 3);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", Buffer.concat([uint32(width), uint32(height), Buffer.from([8, 2, 0, 0, 0])])),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function pngFor(width: number, height: number, hex: string): Promise<string> {
  const file = join(DIR, `cover-${hex.slice(1).toUpperCase()}-${width}x${height}.png`);
  if (existsSync(file)) return file;
  await mkdir(DIR, { recursive: true });
  await writeAtomic(file, solidPng(width, height, hex));
  return file;
}

const hexOf = (rgb: number[]) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`.toUpperCase();

/** The average colour of a strip of the main picture at a few moments of the cover's time (null: nothing there). */
async function footageColour(p: Project, c: Clip, strip: Rect): Promise<string | null> {
  const canvas = { width: p.settings.width, height: p.settings.height };
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const main = p.tracks.filter((t) => t.kind === "video" && !t.hidden).flatMap((t) => t.clips.map((x) => ({ t, x })));
  const samples: number[][] = [];
  for (const f of [0.15, 0.5, 0.85]) {
    const at = c.start + (clipEnd(c) - c.start) * f;
    const hit = main.find(({ x }) => at >= x.start && at < clipEnd(x));
    const a: Asset | undefined = hit?.x.assetId ? assets.get(hit.x.assetId) : undefined;
    if (!hit || !a || a.kind === "audio" || !a.width || !a.height || !existsSync(a.path)) continue;
    // the strip in the source's pixels: through where the picture shows on the canvas and the part of it shown
    const g = clipGeometry(canvas, hit.t.kind, hit.x, a);
    const crop = g.crop ?? { x: 0, y: 0, w: a.width, h: a.height };
    const kx = crop.w / g.box.w;
    const ky = crop.h / g.box.h;
    const sx = Math.max(0, Math.round(crop.x + (strip.x - g.box.x) * kx));
    const sy = Math.max(0, Math.round(crop.y + (strip.y - g.box.y) * ky));
    const sw = Math.max(1, Math.min(a.width - sx, Math.round(strip.w * kx)));
    const sh = Math.max(1, Math.min(a.height - sy, Math.round(strip.h * ky)));
    if (sx >= a.width || sy >= a.height) continue;
    const time = a.kind === "image" ? 0 : (hit.x.in + (at - hit.x.start) * hit.x.speed) / 1e6;
    const out = join(DIR, `.${nanoid(6)}.rgb`);
    await mkdir(DIR, { recursive: true });
    try {
      await run(FFMPEG, ["-y", "-v", "error", ...(a.kind === "image" ? [] : ["-ss", time.toFixed(3)]), "-i", a.path, "-frames:v", "1", "-vf", `crop=${sw}:${sh}:${sx}:${sy},format=rgb24,scale=1:1:flags=area`, "-f", "rawvideo", out]);
      const b = await readFile(out);
      if (b.length >= 3) samples.push([b[0]!, b[1]!, b[2]!]);
    } catch { /* this moment could not be read: the others still count */ } finally {
      await rm(out, { force: true });
    }
  }
  if (!samples.length) return null;
  return hexOf([0, 1, 2].map((i) => samples.reduce((n, s) => n + s[i]!, 0) / samples.length));
}

/** The project with its covers as pictures, and what the export should say about them. */
export async function bakeCovers(p: Project): Promise<{ project: Project; notes: string[] }> {
  if (!p.tracks.some((t) => isCoverTrack(t) && t.clips.some((c) => c.cover))) return { project: p, notes: [] };
  const canvas = { width: p.settings.width, height: p.settings.height };
  const added: Asset[] = [];
  const edged: string[] = [];
  const blurred: string[] = [];
  const tracks = [];
  for (const t of p.tracks) {
    if (!isCoverTrack(t)) { tracks.push(t); continue; }
    const clips: Clip[] = [];
    for (const c of t.clips) {
      if (!c.cover) { clips.push(c); continue; }
      const cover: Cover = c.cover;
      const r = coverRect(cover, canvas);
      const w = Math.max(1, Math.round(r.w));
      const h = Math.max(1, Math.round(r.h));
      let colour = cover.fill.mode === "solid" ? cover.fill.color : null;
      if (cover.fill.mode === "edge") {
        colour = (await footageColour(p, c, edgeStrip(r, cover.fill.side, canvas))) ?? p.settings.background ?? "#000000";
        edged.push(`${SIDE_NAME[cover.fill.side]} ${colour}`);
      } else if (cover.fill.mode === "blur") {
        // a blur strong enough to hide words is close to the place's own average colour
        colour = (await footageColour(p, c, r)) ?? p.settings.background ?? "#000000";
        blurred.push(colour);
      }
      const asset: Asset = { id: `ast_cover_${c.id}`, kind: "image", name: `${c.label ?? "遮挡"}.png`, path: await pngFor(w, h, colour!), duration: c.duration, width: w, height: h, hasAudio: false, role: "image", tags: [] };
      added.push(asset);
      const base = baseSize("overlay", {}, asset, { width: w, height: h }, canvas);
      const { cover: _cover, ...rest } = c;
      clips.push({ ...rest, assetId: asset.id, in: 0, speed: 1, volume: 0, transform: transformFor({ x: r.x, y: r.y, w: r.w, h: r.h }, base, canvas) });
    }
    tracks.push({ ...t, clips });
  }
  const notes = [
    ...(edged.length ? [`遮挡块的「取边色」在剪映里做不到跟着画面变，换成了这条边在素材里的平均色（${edged.join("，")}），需要时在剪映里改颜色。`] : []),
    ...(blurred.length ? [`遮挡块的「模糊」在剪映里做不到，换成了这块地方在素材里的平均色（${blurred.join("，")}），需要时在剪映里改颜色或加模糊特效。`] : []),
  ];
  return { project: { ...p, assets: [...p.assets, ...added], tracks }, notes };
}
