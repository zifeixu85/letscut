import { existsSync } from "node:fs";
import { mkdir, readdir, rm, stat, symlink } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { localAbsolutePath } from "../base/os.ts";
import { nanoid } from "nanoid";
import type { Asset } from "../../core/model.ts";
import type { Author } from "../store.ts";
import { DATA_ROOT } from "../config.ts";
import { FFMPEG, FFPROBE } from "../media.ts";
import { run } from "../process.ts";
import type { Services } from "../services.ts";

/**
 * Bring a transparent render made outside the editor (a Skill's renderer, HyperFrames, Blender) onto the timeline as a
 * graphic: copied into the app's cache as VP9-alpha WebM (what preview and export read), full frame on the overlay
 * track like create_motion_graphic's output. The 剪映 ProRes copy is made on demand by ensureAltFiles (altPath).
 */

const GRAPHICS_DIR = join(DATA_ROOT, "graphics");
/** same encode as src/server/graphics.ts, so imported and generated graphics behave alike */
const VP9_ALPHA = ["-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "30", "-auto-alt-ref", "0", "-row-mt", "1", "-deadline", "realtime", "-cpu-used", "8"];

interface Probe { width: number; height: number; fps: number; seconds: number; alpha: boolean }

async function probeVideo(path: string): Promise<Probe> {
  const { stdout } = await run(FFPROBE, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-select_streams", "v:0", path]);
  const info = JSON.parse(stdout) as { streams?: Array<{ width?: number; height?: number; pix_fmt?: string; avg_frame_rate?: string; duration?: string; tags?: Record<string, string> }>; format?: { duration?: string } };
  const v = info.streams?.[0];
  if (!v?.width || !v.height) throw new Error(`读不出画面：${basename(path)}`);
  const [n, d] = (v.avg_frame_rate ?? "30/1").split("/").map(Number);
  const tags = Object.fromEntries(Object.entries(v.tags ?? {}).map(([k, x]) => [k.toLowerCase(), x]));
  return {
    width: v.width,
    height: v.height,
    fps: n && d ? n / d : 30,
    seconds: Number(info.format?.duration ?? v.duration ?? 0),
    // VP9 keeps alpha in a side channel the stream's pix_fmt does not show; ProRes 4444 / PNG show it directly
    alpha: /^(yuva|rgba|argb|bgra|abgr|ya8|ya16|gbrap|ayuv)/.test(v.pix_fmt ?? "") || tags.alpha_mode === "1",
  };
}

/** at most this many frames or this long a source (a graphic, not a film) */
const MAX_FRAMES = 3600;
const MAX_SECONDS = 120;

/**
 * The input arguments for one source: a video file, or a folder of PNG frames in name order. Frames are linked as
 * 000001.png… in the work folder, so odd characters in the user's names never reach ffmpeg's pattern matching.
 */
async function inputArgs(path: string, work: string, fps?: number): Promise<{ args: string[]; probeTarget: string; frames?: number }> {
  const st = await stat(path);
  if (st.isDirectory()) {
    const pngs = (await readdir(path)).filter((f) => f.toLowerCase().endsWith(".png")).sort();
    if (!pngs.length) throw new Error("这个文件夹里没有 PNG 帧");
    if (pngs.length > MAX_FRAMES) throw new Error(`帧太多（${pngs.length}），最多 ${MAX_FRAMES} 帧`);
    const seq = join(work, "seq");
    await mkdir(seq, { recursive: true });
    for (const [i, f] of pngs.entries()) await symlink(join(path, f), join(seq, `${String(i + 1).padStart(6, "0")}.png`));
    return { args: ["-framerate", String(fps ?? 30), "-start_number", "1", "-i", join(seq, "%06d.png")], probeTarget: join(path, pngs[0]!), frames: pngs.length };
  }
  const ext = extname(path).toLowerCase();
  if (![".webm", ".mov", ".mkv", ".mp4", ".gif", ".png"].includes(ext)) throw new Error(`不支持的文件：${basename(path)}（要透明 webm、ProRes 4444 mov 或 PNG 序列文件夹）`);
  // the default VP9 decoder drops alpha: name libvpx explicitly
  return { args: [...(ext === ".webm" ? ["-c:v", "libvpx-vp9"] : []), "-i", path], probeTarget: path };
}

export interface ImportedOverlay { assetId: string; clipId?: string; version: number; seconds: number }

export async function importOverlay(services: Services, projectId: string, source: string, opts: { start: number; label: string; fps?: number; author: Author; turnId?: string; opaque?: boolean }): Promise<ImportedOverlay> {
  if (!localAbsolutePath(source)) throw new Error("要给完整路径（以 / 开头）");
  if (!existsSync(source)) throw new Error(`找不到：${source}`);
  const p = await services.store.get(projectId);
  const id = `ext_${nanoid(8)}`;
  const dir = join(GRAPHICS_DIR, id);
  await mkdir(dir, { recursive: true });
  try {
    const input = await inputArgs(source, join(dir, "in"), opts.fps);
    const pr = await probeVideo(input.probeTarget);
    if (!pr.alpha && !opts.opaque) throw new Error("这段画面没有透明通道，放上去会挡住下面的画面。要透明的 webm（VP9 alpha）、ProRes 4444 或 RGBA PNG；确实要不透明就传 opaque: true");
    if (!input.frames && pr.seconds > MAX_SECONDS) throw new Error(`太长（${Math.round(pr.seconds)} 秒），叠加图形最多 ${MAX_SECONDS} 秒`);
    const webm = join(dir, "graphic.webm");
    await run(FFMPEG, ["-y", "-v", "error", ...input.args, "-an", "-t", String(MAX_SECONDS), ...VP9_ALPHA, webm], { nice: true, signal: AbortSignal.timeout(10 * 60_000) });
    await rm(join(dir, "in"), { recursive: true, force: true });
    return await place(services, p, projectId, { id, dir, webm, frames: input.frames, fpsIn: opts.fps, probe: pr }, opts);
  } catch (e) {
    // nothing half-made stays in the cache
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
}

async function place(services: Services, p: Awaited<ReturnType<Services["store"]["get"]>>, projectId: string, made: { id: string; dir: string; webm: string; frames?: number; fpsIn?: number; probe: Probe }, opts: { start: number; label: string; author: Author; turnId?: string }): Promise<ImportedOverlay> {
  const { id, dir, webm } = made;
  const out = await probeVideo(webm);
  const fps = made.frames ? (made.fpsIn ?? 30) : made.probe.fps;
  const seconds = made.frames ? made.frames / fps : out.seconds || made.probe.seconds;
  if (!(seconds > 0)) throw new Error("这段画面没有长度");
  const asset: Asset = { id: `ast_${id}`, kind: "video", name: opts.label, path: webm, altPath: join(dir, "graphic.mov"), duration: Math.round(seconds * 1e6), width: out.width, height: out.height, fps: Math.round(fps * 1000) / 1000, hasAudio: false, role: "graphic", tags: ["外部渲染"] };
  const r = await services.store.edit(projectId, [
    { type: "addAssets", assets: [asset] },
    { type: "addClip", trackKind: "overlay", clip: { assetId: asset.id, start: Math.round(opts.start * 1e6), duration: asset.duration, label: opts.label } },
  ], { author: opts.author, label: `放上外部图形：${opts.label}`, turnId: opts.turnId });
  const clip = r.project.tracks.flatMap((t) => t.clips).find((c) => c.assetId === asset.id && !p.tracks.some((t) => t.clips.some((x) => x.id === c.id)));
  return { assetId: asset.id, clipId: clip?.id, version: r.project.version, seconds };
}
