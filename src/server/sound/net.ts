import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebStream } from "node:stream/web";

/**
 * The plugin's only way out to the internet: plain requests that say who they are, to the sources' own hosts.
 * It presents no other browser's fingerprint and answers no human check: a site that refuses is simply reported.
 */

const HOSTS = new Set(["freesound.org", "cdn.freesound.org", "mixkit.co", "assets.mixkit.co", "kenney.nl"]);
const USER_AGENT = "AICut/2.0 online-sound-plugin";
const MAX_FILE = 60 * 1024 * 1024;
const REDIRECTS = 4;

export function allowedUrl(url: string): URL {
  const u = new URL(url);
  if (u.protocol !== "https:" || !HOSTS.has(u.hostname) || u.port) throw new Error(`在线音效不能访问这个地址：${u.hostname}`);
  return u;
}

export interface Visit { cookie?: string; referer?: string; timeoutMs?: number }

/** Fetch following at most a few redirects, each checked before it is followed. */
async function visit(url: string, o: Visit): Promise<Response> {
  let at = allowedUrl(url);
  for (let hop = 0; hop <= REDIRECTS; hop++) {
    const res = await fetch(at, {
      redirect: "manual", signal: AbortSignal.timeout(o.timeoutMs ?? 25_000),
      headers: { "user-agent": USER_AGENT, ...(o.cookie ? { cookie: o.cookie } : {}), ...(o.referer ? { referer: o.referer } : {}) },
    });
    if (res.status < 300 || res.status >= 400) {
      if (!res.ok) throw new Error(`${at.hostname} 拒绝了请求（${res.status}），稍后再试`);
      return res;
    }
    const next = res.headers.get("location");
    if (!next) break;
    at = allowedUrl(new URL(next, at).href);
  }
  throw new Error(`${at.hostname} 跳转太多次`);
}

export async function getText(url: string, o: Visit = {}): Promise<{ text: string; cookie: string; url: string }> {
  const res = await visit(url, o);
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return { text: await res.text(), cookie, url: res.url || url };
}

/** Download to `dest`, whole or not at all. */
export async function saveFile(url: string, dest: string, o: Visit = {}): Promise<void> {
  const res = await visit(url, { timeoutMs: 180_000, ...o });
  if (!res.body) throw new Error("下载内容是空的");
  if (Number(res.headers.get("content-length") ?? 0) > MAX_FILE) throw new Error("这个文件太大（超过 60 MB）");
  await mkdir(dirname(dest), { recursive: true });
  const part = `${dest}.${randomBytes(4).toString("hex")}.part`;
  let bytes = 0;
  const cap = new Transform({ transform(chunk: Buffer, _enc, done) { bytes += chunk.length; done(bytes > MAX_FILE ? new Error("这个文件太大（超过 60 MB）") : null, chunk); } });
  try {
    await pipeline(Readable.fromWeb(res.body as WebStream<Uint8Array>), cap, createWriteStream(part));
    await rename(part, dest);
  } catch (e) {
    await rm(part, { force: true });
    throw e;
  }
}
