import { PRODUCT } from "../../core/product.ts";
import { existsSync } from "node:fs";
import { VISION_BIN } from "../config.ts";
import { run } from "../process.ts";

/** What the on-device helper can do on this Mac (depends on the macOS version). */
export interface VisionCaps {
  os: string;
  segment: boolean;
  subject: boolean;
  faces: boolean;
  track: boolean;
  score: boolean;
  classifyAudio: boolean;
  interpolate: boolean;
  superResolution: boolean;
  temporalDenoise: boolean;
}

let caps: Promise<VisionCaps | null> | null = null;

/** Capabilities of `aicut-vision`, or null when the helper is missing (e.g. a build without it). */
export function visionCapabilities(): Promise<VisionCaps | null> {
  if (!existsSync(VISION_BIN)) return Promise.resolve(null);
  caps ??= run(VISION_BIN, ["capabilities"], { check: false, signal: AbortSignal.timeout(15_000) })
    .then((r) => (r.code === 0 ? (JSON.parse(r.stdout) as VisionCaps) : null))
    .catch(() => null)
    // a helper that did not answer (busy Mac) is asked again next time
    .then((c) => { if (!c) caps = null; return c; });
  return caps;
}

/** Run one helper command; its JSON result, or its error message as an exception. */
export async function vision<T>(args: string[], opts: { onProgress?: (x: number) => void; signal?: AbortSignal } = {}): Promise<T> {
  if (!existsSync(VISION_BIN)) throw new Error(`这台电脑上没有画面分析组件（aicut-vision），请重新安装 ${PRODUCT.name}`);
  const r = await run(VISION_BIN, args, {
    check: false,
    nice: true,
    signal: opts.signal,
    onStderr: (chunk) => {
      const m = /progress=([\d.]+)\s*$/.exec(chunk.trim());
      if (m) opts.onProgress?.(Number(m[1]));
    },
  });
  const last = r.stdout.trim().split("\n").pop() ?? "";
  let out: (T & { error?: string }) | null = null;
  try { out = JSON.parse(last) as T & { error?: string }; } catch { /* reported below */ }
  if (r.code !== 0 || !out || out.error) throw new Error(out?.error ?? `画面分析失败：${(r.stderr || last).trim().split("\n").pop()?.slice(0, 200) ?? ""}`);
  return out;
}
