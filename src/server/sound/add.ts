import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rm } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { clipEnd, US, type Asset } from "../../core/model.ts";
import type { OpInput } from "../../core/ops.ts";
import { creditLine, LICENSES, SOURCE_NAMES, type OnlineSound, type OnlineSource } from "../../core/sound/online.ts";
import { FFMPEG, probe } from "../media.ts";
import { run } from "../process.ts";
import type { ToolContext } from "../tools.ts";
import { kenneyWav } from "./kenney.ts";
import { saveFile } from "./net.ts";

/** Putting a chosen sound into a project: the one file is downloaded into that project, with its source on the asset. */

export const ONLINE_TAG = "在线音效";

export interface Placement { role: "sfx" | "music"; at?: number[]; start?: number; volume?: number }

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "sound";

/** what is being added to which file: the same sound asked for twice waits for the first */
const busy = new Map<string, Promise<unknown>>();

function oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
  const next = (busy.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
  busy.set(key, next);
  const done = () => { if (busy.get(key) === next) busy.delete(key); };
  next.then(done, done);
  return next;
}

const soundsDir = (ctx: ToolContext, projectId: string) => join(ctx.services.store.projectDir(projectId), "online-sounds");

function fileFor(ctx: ToolContext, projectId: string, s: OnlineSound): string {
  const id = s.key.slice(s.key.indexOf(":") + 1).replace(/\W+/g, "-").slice(-48);
  const ext = s.pack ? ".wav" : extname(new URL(s.file!).pathname) || ".mp3";
  return join(soundsDir(ctx, projectId), `${s.source}-${id}-${safeName(s.title.replace(/\.\w{2,4}$/, ""))}${ext}`);
}

async function download(s: OnlineSound, dest: string): Promise<void> {
  if (s.pack && s.entry) await kenneyWav(s.pack, s.entry, dest);
  else await saveFile(s.file!, dest);
}

/** An asset for a file that must really be sound; anything else is removed again. */
async function soundAsset(file: string, role: Placement["role"]): Promise<Asset> {
  const asset = await probe(file, role).catch(() => null);
  if (!asset || asset.kind !== "audio" || !asset.hasAudio || asset.duration <= 0) {
    await rm(file, { force: true });
    throw new Error("下载到的不是能用的声音，这个来源可能暂时不可用，换一个试试");
  }
  return asset;
}

/** Where the sound really starts (µs): recordings often open with a moment of room tone, and a cue must land on its time. */
async function soundStart(file: string, length: number): Promise<number> {
  const r = await run(FFMPEG, ["-v", "info", "-nostdin", "-i", file, "-vn", "-af", "silencedetect=n=-40dB:d=0.01", "-f", "null", "-"], { check: false });
  const quiet = /silence_start: (-?[\d.e-]+)[\s\S]*?silence_end: ([\d.]+)/.exec(r.stderr);
  if (!quiet || Number(quiet[1]) > 0.001) return 0;
  const start = Math.round(Number(quiet[2]) * US);
  return start < length - 50_000 ? start : 0;
}

async function place(ctx: ToolContext, projectId: string, asset: Asset, isNew: boolean, label: string, p: Placement) {
  const times = p.at?.length ? p.at : [p.start ?? 0];
  const skip = p.role === "sfx" ? await soundStart(asset.path, asset.duration) : 0;
  const before = new Set((await ctx.services.store.get(projectId)).tracks.flatMap((t) => t.clips.map((c) => c.id)));
  const ops: OpInput[] = isNew ? [{ type: "addAssets", assets: [asset] }] : [];
  for (const t of times) ops.push({ type: "addClip", trackKind: p.role, clip: { assetId: asset.id, start: Math.round(t * US), in: skip, duration: asset.duration - skip, volume: p.volume ?? (p.role === "music" ? 0.6 : 1) } });
  const r = await ctx.services.store.edit(projectId, ops, { author: ctx.author, label: `添加在线音效：${label}`, turnId: ctx.turnId });
  const clips = r.project.tracks.flatMap((t) => t.clips).filter((c) => c.assetId === asset.id && !before.has(c.id));
  return { version: r.project.version, assetId: asset.id, skippedSeconds: skip / US, clips: clips.map((c) => ({ start: c.start / US, end: clipEnd(c) / US })) };
}

export function addOnlineSound(ctx: ToolContext, projectId: string, s: OnlineSound, p: Placement) {
  const dest = fileFor(ctx, projectId, s);
  return oneAtATime(dest, async () => {
    const had = (await ctx.services.store.get(projectId)).assets.find((a) => a.path === dest);
    const credit = creditLine(s);
    let asset = had;
    if (!asset) {
      if (!existsSync(dest)) {
        await mkdir(soundsDir(ctx, projectId), { recursive: true });
        await download(s, dest);
      }
      asset = { ...(await soundAsset(dest, p.role)), name: s.title, credit, tags: [ONLINE_TAG, SOURCE_NAMES[s.source], LICENSES[s.license].name] };
    }
    const placed = await place(ctx, projectId, asset, !had, s.title, p);
    return { ...placed, seconds: asset.duration / US, credit, license: LICENSES[s.license].name, needsCredit: LICENSES[s.license].needsCredit };
  });
}

/** A file the person downloaded themselves (Pixabay): copied into the project, the original stays where it was. */
export async function addDownloaded(ctx: ToolContext, projectId: string, path: string, source: OnlineSource, p: Placement) {
  const name = basename(path);
  // named by content: another file with a similar name stays another file, the same file is not copied twice
  const hash = createHash("sha1").update(await readFile(path)).digest("hex").slice(0, 10);
  const dest = join(soundsDir(ctx, projectId), `${source}-${hash}-${safeName(name.replace(/\.\w+$/, ""))}${extname(name)}`);
  return oneAtATime(dest, async () => {
    const had = (await ctx.services.store.get(projectId)).assets.find((a) => a.path === dest);
    const credit = `${SOURCE_NAMES[source]} · ${name} · 用户自己下载`;
    let asset = had;
    if (!asset) {
      await mkdir(soundsDir(ctx, projectId), { recursive: true });
      await copyFile(path, dest);
      asset = { ...(await soundAsset(dest, p.role)), credit, tags: [ONLINE_TAG, SOURCE_NAMES[source]] };
    }
    const placed = await place(ctx, projectId, asset, !had, name, p);
    return { ...placed, seconds: asset.duration / US, credit };
  });
}
