import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, statSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebStream } from "node:stream/web";
import type { Hono } from "hono";
import { PACKS_DIR, WHISPER_DIR } from "../config.ts";
import { exe as exeName } from "../media-tools.ts";
import { asrAvailable } from "../asr.ts";
import { windowOnly } from "../window-gate.ts";
import { visionCapabilities } from "./vision.ts";
import { ensureRoom } from "../base/disk.ts";

/**
 * Optional local models that are too big for the installer. Each one is downloaded on request into
 * packs/<id>/ in the data folder, resumes after an interruption and is checked against a fixed sha256 before use.
 * Sources are fixed here (with a mirror that works in mainland China); nothing is downloaded on its own: the AI can
 * only ask (offer_model_download), and only a click in the window starts a download, so it is done once for every project.
 */

interface PackFile { name: string; urls: string[]; sha256: string; size: number }
export interface Pack { id: string; name: string; purpose: string; license: string; files: PackFile[] }

/** What the chat's card says about a pack before anything is downloaded. */
export interface ModelOffer {
  packId: string;
  name: string;
  /** bytes */
  size: number;
  /** what this download is for here */
  purpose: string;
  /** how long it would take, only when the speed was measured */
  seconds?: number;
}

export const PACKS: Pack[] = [
  {
    id: "asr-model",
    name: "离线语音识别模型",
    purpose: "口播转文字：字幕、按文字剪辑、口误停顿检测都靠它（Whisper large-v3-turbo，本机运行）",
    license: "MIT",
    files: [{
      name: "ggml-large-v3-turbo-q5_0.bin",
      urls: [
        "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin",
        "https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin",
      ],
      sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
      size: 574_041_195,
    }],
  },
];

/** Where a pack file lives once downloaded (it may also ship inside the app, see `bundled`). */
export const packPath = (id: string, name: string) => join(PACKS_DIR, id, name);

/** Only ids from the registry ever become paths (a request's id is never joined to a folder as is). */
function known(id: string): Pack {
  const p = PACKS.find((x) => x.id === id);
  if (!p) throw new Error(`没有这个组件：${id}`);
  return p;
}

/** Files that can also come with the installer (a full build bundles the speech model). */
const bundled: Record<string, string> = { "asr-model": join(WHISPER_DIR, "ggml-large-v3-turbo-q5_0.bin") };

function installed(p: Pack): boolean {
  if (bundled[p.id] && existsSync(bundled[p.id]!)) return true;
  return p.files.every((f) => existsSync(packPath(p.id, f.name)) && statSync(packPath(p.id, f.name)).size === f.size);
}

interface DownloadState { status: "downloading" | "verifying" | "error"; received: number; total: number; message?: string; abort: AbortController }
const downloads = new Map<string, DownloadState>();

async function sha256(path: string): Promise<string> {
  const h = createHash("sha256");
  await pipeline(createReadStream(path), h);
  return h.digest("hex");
}

async function fetchFile(id: string, f: PackFile, st: DownloadState, before: number): Promise<void> {
  const dest = packPath(id, f.name);
  const part = `${dest}.part`;
  await ensureRoom(dest, f.size - (existsSync(part) ? statSync(part).size : 0), "下载这个模型");
  let lastError = "";
  for (const url of f.urls) {
    const have = existsSync(part) ? statSync(part).size : 0;
    try {
      const res = await fetch(url, { headers: have ? { Range: `bytes=${have}-` } : {}, signal: st.abort.signal, redirect: "follow" });
      if (res.status === 416) {
        // nothing left to fetch: the part is complete (verify it) or bad (start over)
        await res.body?.cancel();
        if (have === f.size && (await sha256(part)) === f.sha256) { await rename(part, dest); return; }
        await rm(part, { force: true });
        lastError = "上次下载的文件不完整，已删除，请重试";
        continue;
      }
      if (!res.ok || !res.body) { lastError = `${new URL(url).host} 返回 ${res.status}`; continue; }
      const resumed = res.status === 206;
      st.received = before + (resumed ? have : 0);
      const body = Readable.fromWeb(res.body as unknown as WebStream<Uint8Array>);
      body.on("data", (chunk: Buffer) => { st.received += chunk.length; });
      await pipeline(body, createWriteStream(part, { flags: resumed ? "a" : "w" }));
      st.status = "verifying";
      if (statSync(part).size !== f.size || (await sha256(part)) !== f.sha256) {
        await rm(part, { force: true });
        throw new Error("下载的文件校验不通过，已删除，请重试");
      }
      await rename(part, dest);
      st.status = "downloading";
      return;
    } catch (e) {
      if (st.abort.signal.aborted) throw new Error("已取消");
      lastError = e instanceof Error ? e.message : String(e);
    }
  }
  throw new Error(`下载失败：${lastError}`);
}

/** A short sample of the download: enough to tell the speed, little enough not to be a download itself. */
const PROBE_BYTES = 2_000_000;
const PROBE_MS = 3000;
const PROBE_MIN_BYTES = 64_000;

/** Bytes per second from here to where a pack comes from; null when that could not be measured. */
async function probeSpeed(p: Pack): Promise<number | null> {
  for (const url of p.files[0]?.urls ?? []) {
    const began = Date.now();
    let got = 0;
    try {
      const res = await fetch(url, { headers: { Range: `bytes=0-${PROBE_BYTES - 1}` }, signal: AbortSignal.timeout(PROBE_MS), redirect: "follow" });
      if (!res.ok || !res.body) continue;
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        got += chunk.length;
        if (got >= PROBE_BYTES) break;
      }
    } catch { /* out of time partway is still a measurement; nothing at all tries the next source */ }
    if (got >= PROBE_MIN_BYTES) return got / (Math.max(1, Date.now() - began) / 1000);
  }
  return null;
}

/** What the chat's card says about a pack (`why` is what the AI wants it for); null when it is already here. */
export async function modelOffer(id: string, why: string): Promise<ModelOffer | null> {
  const p = known(id);
  if (installed(p)) return null;
  const size = p.files.reduce((t, f) => t + f.size, 0);
  const speed = await probeSpeed(p);
  return { packId: p.id, name: p.name, size, purpose: why, ...(speed ? { seconds: Math.round(size / speed) } : {}) };
}

/** Start downloading a pack in the background (no-op when it is installed or already downloading). */
export function downloadPack(id: string): void {
  const p = known(id);
  if (installed(p) || downloads.get(id)?.status === "downloading" || downloads.get(id)?.status === "verifying") return;
  const total = p.files.reduce((t, f) => t + f.size, 0);
  const st: DownloadState = { status: "downloading", received: 0, total, abort: new AbortController() };
  downloads.set(id, st);
  void (async () => {
    await mkdir(join(PACKS_DIR, id), { recursive: true });
    let before = 0;
    for (const f of p.files) {
      if (!(existsSync(packPath(id, f.name)) && statSync(packPath(id, f.name)).size === f.size)) await fetchFile(id, f, st, before);
      before += f.size;
    }
  })().then(() => downloads.delete(id), (e: unknown) => { st.status = "error"; st.message = e instanceof Error ? e.message : String(e); });
}

export function cancelPack(id: string): void {
  downloads.get(known(id).id)?.abort.abort();
}

/** Remove a downloaded pack (bundled files are left alone). */
export async function removePack(id: string): Promise<void> {
  const p = known(id);
  cancelPack(p.id);
  downloads.delete(p.id);
  await rm(join(PACKS_DIR, p.id), { recursive: true, force: true });
}

type Status = "ready" | "download" | "unsupported";
interface Capability { id: string; name: string; detail: string; status: Status; need?: string; pack?: string }

/** What this Mac can do locally, for Settings and for the AI (unavailable ones are hidden from tools). */
export async function capabilities() {
  const v = await visionCapabilities();
  const asr = asrAvailable().ok;
  const exe = existsSync(join(WHISPER_DIR, exeName("whisper-cli")));
  const local: Capability[] = [
    { id: "voice", name: "声音增强", detail: "人声降噪（RNNoise）、清晰度、响度统一到 -16 LUFS", status: "ready" },
    { id: "background", name: "人像抠像与背景", detail: "去掉背景（透明叠加）、虚化、换纯色或图片；角落小人像也能抠", status: v?.segment ? "ready" : "unsupported", need: "macOS 14" },
    { id: "smooth", name: "顺滑慢动作", detail: "慢放时补出中间帧，不卡顿", status: v?.interpolate ? "ready" : "unsupported", need: "macOS 15.4" },
    { id: "faces", name: "人脸与跟踪", detail: "找主讲人位置、竖屏跟随裁切、文字跟随", status: v?.faces && v.track ? "ready" : "unsupported", need: "macOS 14" },
    { id: "sounds", name: "声音分类", detail: "听出人声、音乐、笑声、掌声等，用于切片和混剪选段", status: v?.classifyAudio ? "ready" : "unsupported", need: "macOS 14" },
    { id: "shots", name: "镜头切换检测", detail: "找出换镜头的位置，混剪和自动分段用", status: "ready" },
    { id: "asr", name: "离线语音识别", detail: "口播转文字，不上传", status: asr ? "ready" : exe ? "download" : "unsupported", pack: "asr-model" },
  ];
  const packs = PACKS.map((p) => {
    const d = downloads.get(p.id);
    return {
      id: p.id, name: p.name, purpose: p.purpose, license: p.license, size: p.files.reduce((t, f) => t + f.size, 0),
      installed: installed(p), bundled: Boolean(bundled[p.id] && existsSync(bundled[p.id]!)),
      download: d ? { status: d.status, received: d.received, total: d.total, message: d.message } : null,
    };
  });
  return { os: v?.os ?? null, helper: Boolean(v), local, packs };
}

export function registerCapabilityRoutes(app: Hono): void {
  app.get("/api/capabilities", async (c) => c.json(await capabilities()));
  app.post("/api/packs/:id/download", (c) => {
    // the AI's shell can reach this port too: whether to download is the user's click
    const denied = windowOnly(c);
    if (denied) return denied;
    downloadPack(c.req.param("id"));
    return c.json({ ok: true });
  });
  app.post("/api/packs/:id/cancel", (c) => { cancelPack(c.req.param("id")); return c.json({ ok: true }); });
  app.delete("/api/packs/:id", async (c) => { await removePack(c.req.param("id")); return c.json({ ok: true }); });
}
