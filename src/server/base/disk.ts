import { existsSync } from "node:fs";
import { stat, statfs } from "node:fs/promises";
import { dirname } from "node:path";
import { BUNDLED } from "../config.ts";

/**
 * Room on the disk before writing something big: an export, a downloaded generation, a file sent in
 * the chat, a model pack. Said before the work starts, in Chinese, instead of failing halfway with ENOSPC; and when a
 * disk does fill up halfway anyway, the error says so in the same words (diskFullText, used by the task runner).
 */

/** kept free on top of what a write needs: the system and the app's own small files need room too */
export const RESERVE = 512 * 1024 * 1024;

export const DISK_FULL = "磁盘空间不够了，清出一些空间后再试";

/** the nearest folder of `path` that exists (the one a new file would land in) */
function existing(path: string): string {
  let p = path;
  while (!existsSync(p) && dirname(p) !== p) p = dirname(p);
  return p;
}

/**
 * Bytes free for this user on the disk `path` is (or would be) on; null when it cannot be told. Tests set
 * AICUT_TEST_FREE_BYTES to stand in for a full disk; a packaged app ignores it.
 */
export async function freeBytes(path: string): Promise<number | null> {
  const fake = process.env.AICUT_TEST_FREE_BYTES;
  if (fake !== undefined && !BUNDLED) return Number(fake);
  try {
    const s = await statfs(existing(path));
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null; // not told: the write goes ahead, and a full disk is reported when it happens
  }
}

const size = (bytes: number): string => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`);

/** Throw a Chinese error when the disk under `path` has less than `need` bytes (plus RESERVE) free. */
export async function ensureRoom(path: string, need: number, what: string): Promise<void> {
  const free = await freeBytes(path);
  if (free === null || free >= need + RESERVE) return;
  throw Object.assign(new Error(`磁盘空间不够${what}：大约要 ${size(need)}，这块磁盘只剩 ${size(Math.max(0, free))}。清出一些空间后再试`), { code: "ENOSPC" });
}

/** two paths on the same disk: a clone (APFS) there takes no room, so no check is needed */
export async function sameDisk(a: string, b: string): Promise<boolean> {
  try {
    return (await stat(existing(a))).dev === (await stat(existing(b))).dev;
  } catch {
    return false;
  }
}

/** a failure because the disk is full: ENOSPC, or a program (FFmpeg) saying so in its own words */
export function isDiskFull(e: unknown): boolean {
  const x = e as { code?: string; message?: string } | null;
  return x?.code === "ENOSPC" || /No space left on device|ENOSPC|磁盘空间不够/i.test(x?.message ?? "");
}

/** what to tell the user about a failure: a full disk in plain words (with our own estimate when we made one) */
export function diskFullText(e: unknown): string | null {
  if (!isDiskFull(e)) return null;
  const message = (e as { message?: string } | null)?.message ?? "";
  return message.startsWith("磁盘空间不够") ? message : DISK_FULL;
}
