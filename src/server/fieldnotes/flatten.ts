import { createHash } from "node:crypto";
import { spawnTracked } from "../process.ts";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, open, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { nanoid } from "nanoid";
import { US, clipEnd, type Asset, type Clip, type Project, type Track } from "../../core/model.ts";
import { CACHE_DIR } from "../config.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";

/**
 * Export-only merge of tracks made of many short clips. The FFmpeg pass in render.ts opens one input and one
 * overlay per clip; measured on this machine, 100 graphics took 3.8 GB and ~0.4 s per second of video, growing
 * with the clip count, so the ~400 graphics of a 24-minute 「现场手记」 video would not finish. Here every
 * graphics track becomes one video (the clips' WebM files joined without re-encoding, exact timing kept with
 * per-file duration/outpoint, transparent filler in gaps) and every voice track one WAV. The stored project
 * is not changed; the merged files are cached by what went into them.
 */

const DIR = join(CACHE_DIR, "fieldnotes", "flat");
const sha = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 16);
const secs = (us: number) => (us / US).toFixed(6);

/**
 * Why a track of graphics cannot be joined into one file (null when it can): it must hold plain full-canvas
 * graphics of one size and rate, each played whole from its start (no shape, crop, transform or speed).
 */
function joinProblem(t: Track, assets: Map<string, Asset>): string | null {
  let size = "";
  for (const c of t.clips) {
    const a = c.assetId ? assets.get(c.assetId) : undefined;
    const what = `「${c.label ?? a?.name ?? c.id}」`;
    if (!a || a.role !== "graphic" || !a.path.endsWith(".webm")) return `${what}不是图形`;
    if (!existsSync(a.path)) return `${what}还没有渲染`;
    if (c.in !== 0 || c.speed !== 1 || c.duration > a.duration + 1000) return `${what}被裁剪或变速过`;
    if (c.mask || c.transform || c.fit || c.backdrop) return `${what}改过位置、形状或铺法`;
    const s = `${a.width}x${a.height}@${a.fps}`;
    size ||= s;
    if (s !== size) return `${what}的尺寸或帧率和同轨其他图形不同`;
  }
  return null;
}

const joinable = (t: Track, assets: Map<string, Asset>) => (t.kind === "video" || t.kind === "overlay") && !t.hidden && t.clips.length >= 2 && !joinProblem(t, assets);

/** One second of fully transparent video matching the graphics (VP9 with alpha), cached. */
async function filler(width: number, height: number, fps: number): Promise<string> {
  const file = join(DIR, `blank-${width}x${height}@${fps}.webm`);
  if (existsSync(file)) return file;
  await mkdir(DIR, { recursive: true });
  const tmp = `${file}.${nanoid(5)}.webm`;
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", `color=c=black@0.0:s=${width}x${height}:r=${fps}:d=1,format=rgba`, "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "30", "-auto-alt-ref", "0", "-row-mt", "1", "-deadline", "realtime", "-cpu-used", "8", tmp]);
  await rename(tmp, file);
  return file;
}

const quote = (p: string) => `'${p.replace(/'/g, "'\\''")}'`;

/**
 * ffconcat list that plays `clips` (µs, sorted, no overlap) back to back from time 0: each file is cut at its
 * clip length (`duration` sets where the next one starts, `outpoint` drops extra frames), and gaps are filled
 * with a 1-second `blank` file, as often as needed. Returns the list and where it ends (µs).
 */
export function concatList(clips: Array<{ start: number; duration: number; path: string }>, blank: string): { list: string; end: number } {
  const lines = ["ffconcat version 1.0"];
  let cursor = 0;
  const entry = (path: string, us: number) => { const d = secs(us); lines.push(`file ${quote(path)}`, `duration ${d}`, `outpoint ${d}`); };
  for (const c of clips) {
    for (let gap = c.start - cursor; gap > 0; gap -= US) entry(blank, Math.min(US, gap));
    entry(c.path, c.duration);
    cursor = Math.max(cursor, c.start + c.duration);
  }
  return { list: `${lines.join("\n")}\n`, end: cursor };
}

async function joinGraphics(t: Track, assets: Map<string, Asset>): Promise<{ asset: Asset; clip: Clip }> {
  const clips = [...t.clips].sort((a, b) => a.start - b.start);
  const first = assets.get(clips[0]!.assetId!)!;
  const { width = 1920, height = 1080, fps = 30 } = first;
  const blank = await filler(width, height, fps);
  const { list, end: cursor } = concatList(clips.map((c) => ({ start: c.start, duration: c.duration, path: assets.get(c.assetId!)!.path })), blank);
  const key = sha(list);
  const out = join(DIR, `${t.id}-${key}.webm`);
  if (!existsSync(out)) {
    await mkdir(DIR, { recursive: true });
    const listFile = join(DIR, `${key}.ffconcat`);
    await writeFile(listFile, list);
    const tmp = `${out}.${nanoid(5)}.webm`;
    try {
      await run(FFMPEG, ["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", tmp], { nice: true, pool: "ffmpeg" });
      await rename(tmp, out);
    } finally {
      await rm(tmp, { force: true });
      await rm(listFile, { force: true });
    }
  }
  const asset: Asset = { id: `ast_fnflat_${key}`, kind: "video", name: `${t.name}（合并）.webm`, path: out, duration: cursor, width, height, fps, hasAudio: false, role: "graphic", tags: [] };
  return { asset, clip: { id: `${t.id}_flat`, start: 0, duration: cursor, assetId: asset.id, in: 0, speed: 1, volume: 0, fadeIn: 0, fadeOut: 0 } };
}

const RATE = 48_000;
const CH = 2;

function atempo(speed: number): string[] {
  const out: string[] = [];
  let r = speed;
  while (r > 2) { out.push("atempo=2"); r /= 2; }
  while (r < 0.5) { out.push("atempo=0.5"); r /= 0.5; }
  if (Math.abs(r - 1) > 1e-3) out.push(`atempo=${r.toFixed(4)}`);
  return out;
}

/** A clip's sound as 16-bit stereo PCM, exactly as many samples as the clip lasts (volume, speed and fades applied). */
function clipPcm(c: Clip, a: Asset, samples: number): Promise<Buffer> {
  const af = [...atempo(c.speed), `volume=${c.volume}`, c.fadeIn ? `afade=t=in:st=0:d=${secs(c.fadeIn)}` : "", c.fadeOut ? `afade=t=out:st=${secs(Math.max(0, c.duration - c.fadeOut))}:d=${secs(c.fadeOut)}` : ""].filter(Boolean).join(",");
  const args = ["-v", "error", "-ss", secs(c.in), "-t", ((c.duration * c.speed) / US).toFixed(6), "-i", a.path, "-af", af, "-ac", String(CH), "-ar", String(RATE), "-f", "s16le", "-"];
  return new Promise((resolve, reject) => {
    const child = spawnTracked(FFMPEG, args, { stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.setEncoding("utf8").on("data", (s: string) => { err = (err + s).slice(-2000); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) { reject(new Error(`合并人声失败（${a.name}）：${err.trim()}`)); return; }
      const want = samples * CH * 2;
      const got = Buffer.concat(out);
      resolve(got.length >= want ? got.subarray(0, want) : Buffer.concat([got, Buffer.alloc(want - got.length)]));
    });
  });
}

function wavHeader(dataBytes: number): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + dataBytes, 4); h.write("WAVE", 8); h.write("fmt ", 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(CH, 22); h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * CH * 2, 28); h.writeUInt16LE(CH * 2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(dataBytes, 40);
  return h;
}

/** A voice track without overlapping clips as one WAV (silence between the clips). */
async function joinVoice(t: Track, assets: Map<string, Asset>): Promise<{ asset: Asset; clip: Clip } | null> {
  const clips = [...t.clips].filter((c) => c.assetId && assets.get(c.assetId)?.kind !== "image" && c.volume > 0).sort((a, b) => a.start - b.start);
  if (clips.length < 2 || clips.some((c, i) => i > 0 && c.start < clipEnd(clips[i - 1]!))) return null;
  const facts = await Promise.all(clips.map(async (c) => { const a = assets.get(c.assetId!)!; const st = await stat(a.path); return [a.path, st.size, st.mtimeMs, c.start, c.in, c.duration, c.speed, c.volume, c.fadeIn, c.fadeOut]; }));
  const key = sha(JSON.stringify(facts));
  const out = join(DIR, `${t.id}-${key}.wav`);
  const end = clipEnd(clips[clips.length - 1]!);
  if (!existsSync(out)) {
    await mkdir(DIR, { recursive: true });
    const tmp = `${out}.${nanoid(5)}.wav`;
    const sample = (us: number) => Math.round((us / US) * RATE);
    const total = sample(end);
    try {
      const stream = createWriteStream(tmp);
      let failed: Error | null = null;
      stream.on("error", (e) => { failed = e; });
      const write = (b: Buffer) => new Promise<void>((ok, bad) => { if (failed) { bad(failed); return; } stream.write(b, (e) => (e ? bad(e) : ok())); });
      await write(wavHeader(total * CH * 2));
      let at = 0;
      // decode a few clips ahead while writing in order
      const pcm = clips.map(() => null as Promise<Buffer> | null);
      const ahead = (i: number) => {
        const c = clips[i];
        if (c && !pcm[i]) {
          pcm[i] = clipPcm(c, assets.get(c.assetId!)!, sample(clipEnd(c)) - sample(c.start));
          // awaited in order below; until then a failure must not count as unhandled
          pcm[i]!.catch(() => undefined);
        }
      };
      for (let i = 0; i < clips.length; i++) {
        for (let k = i; k < i + 6; k++) ahead(k);
        const c = clips[i]!;
        const s0 = sample(c.start);
        if (s0 > at) await write(Buffer.alloc((s0 - at) * CH * 2));
        const buf = await pcm[i]!;
        pcm[i] = null;
        await write(buf);
        at = s0 + buf.length / (CH * 2);
      }
      if (total > at) await write(Buffer.alloc((total - at) * CH * 2));
      await new Promise<void>((ok, bad) => stream.end((e?: Error | null) => (e ? bad(e) : ok())));
      const fh = await open(tmp, "r+");
      try { await fh.write(wavHeader(Math.max(at, total) * CH * 2), 0, 44, 0); } finally { await fh.close(); }
      await rename(tmp, out);
    } finally {
      await rm(tmp, { force: true });
    }
  }
  const asset: Asset = { id: `ast_fnflat_${key}`, kind: "audio", name: `${t.name}（合并）.wav`, path: out, duration: end, hasAudio: true, role: "voice", tags: [] };
  return { asset, clip: { id: `${t.id}_flat`, start: 0, duration: end, assetId: asset.id, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0 } };
}

/** The project with its many-clip graphics and voice tracks merged into one file each, for render.ts. */
export async function flattenForExport(p: Project): Promise<{ project: Project; merged: string[] }> {
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const extra: Asset[] = [];
  const merged: string[] = [];
  const tracks: Track[] = [];
  for (const t of p.tracks) {
    let done: { asset: Asset; clip: Clip } | null = null;
    // the 现场手记 tracks hold hundreds of clips: without joining them the export would not finish
    const problem = t.id.startsWith("trk_fn_") && (t.kind === "video" || t.kind === "overlay") && !t.hidden && t.clips.length >= 2 ? joinProblem(t, assets) : null;
    if (problem) throw new Error(`「${t.name}」轨道没法合并成一个文件导出：${problem}。先运行一次同步（sync_fieldnotes_layers）再导出`);
    if (joinable(t, assets)) done = await joinGraphics(t, assets);
    else if (t.kind === "voice" && !t.muted) done = await joinVoice(t, assets);
    if (!done) { tracks.push(t); continue; }
    extra.push(done.asset);
    merged.push(`${t.name}：${t.clips.length} 段合成 1 个文件`);
    tracks.push({ ...t, clips: [done.clip] });
  }
  return { project: { ...p, assets: [...p.assets, ...extra], tracks }, merged };
}
