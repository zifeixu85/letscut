import { existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { CACHE_DIR } from "../config.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";
import { getText, saveFile } from "./net.ts";

/**
 * Kenney gives out packs, not single sounds, through a short-lived link tied to the visit, the same steps as pressing
 * 「Continue without donating」 on its page. A pack waits in the cache for a day (it is a few MB) and goes away.
 */

const PACKS_DIR = join(CACHE_DIR, "online-sounds");
const KEEP_MS = 24 * 3_600_000;

const hex = (s: string) => Buffer.from(s, "utf8").toString("hex");

async function fetchPack(pack: string, zip: string): Promise<void> {
  const referer = `https://kenney.nl/assets/${pack}`;
  const { cookie } = await getText(referer);
  const { text } = await getText(`https://kenney.nl/download-link/${hex(`assets/${pack}`)}`, { cookie, referer });
  const url = (JSON.parse(text) as { url?: string }).url;
  if (!url) throw new Error("Kenney 没有给下载链接，稍后再试");
  await saveFile(url, zip, { cookie, referer });
}

/** A pack is cached only once it has been read through as a zip. */
async function freshPack(pack: string, zip: string): Promise<void> {
  const unchecked = `${zip}.unchecked`;
  try {
    await fetchPack(pack, unchecked);
    await run("/usr/bin/unzip", ["-tq", unchecked]).catch(() => { throw new Error("Kenney 给的不是声音包，稍后再试"); });
    await rename(unchecked, zip);
  } finally {
    await rm(unchecked, { force: true });
  }
}

/** packs on their way: everyone who needs one waits for the same download */
const fetching = new Map<string, Promise<string>>();

function packZip(pack: string): Promise<string> {
  const zip = join(PACKS_DIR, `${pack}.zip`);
  if (existsSync(zip) && Date.now() - statSync(zip).mtimeMs < KEEP_MS) return Promise.resolve(zip);
  let job = fetching.get(pack);
  if (!job) {
    job = freshPack(pack, zip).then(() => zip).finally(() => fetching.delete(pack));
    fetching.set(pack, job);
  }
  return job;
}

/** One sound out of a pack, as it is in the pack. */
async function extract(pack: string, entry: string, dir: string): Promise<string> {
  await run("/usr/bin/unzip", ["-o", "-j", await packZip(pack), entry, "-d", dir]);
  const file = join(dir, basename(entry));
  if (!existsSync(file)) throw new Error("Kenney 的声音包里没有这个文件");
  return file;
}

/** The sound as a WAV at `dest`: its packs are .ogg, which 剪映 may not take. */
export async function kenneyWav(pack: string, entry: string, dest: string): Promise<void> {
  await mkdir(PACKS_DIR, { recursive: true });
  const dir = await mkdtemp(join(PACKS_DIR, "x-"));
  try {
    const out = join(dir, "sound.wav");
    await run(FFMPEG, ["-y", "-v", "error", "-nostdin", "-i", await extract(pack, entry, dir), "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", out]);
    await rename(out, dest);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Bytes of a sound for the player; Kenney has no links to single sounds. */
export async function kenneyPreview(pack: string, entry: string): Promise<{ type: string; data: Buffer }> {
  await mkdir(PACKS_DIR, { recursive: true });
  const dir = await mkdtemp(join(PACKS_DIR, "p-"));
  try {
    return { type: "audio/ogg", data: await readFile(await extract(pack, entry, dir)) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
