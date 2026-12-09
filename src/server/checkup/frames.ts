import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { meanLuma } from "../../core/brand/rulecard.ts";
import { pixelText, type FirstLook } from "../../core/checkup/first-frame.ts";
import type { Project } from "../../core/model.ts";
import { timelineFrames } from "../graphics.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";

/** Pictures for the checks: frames of the finished file, or of the timeline as it is now (graphics in, captions not). */

/** rgb24 pixels of `file` at `t` seconds, `w`×`h` (crop first when given, in the file's own px). */
export async function fileFrame(file: string, t: number, w: number, h: number, crop?: { x: number; y: number; w: number; h: number }, signal?: AbortSignal): Promise<Uint8Array> {
  const dir = await mkdtemp(join(tmpdir(), "aicut-frame-"));
  try {
    const raw = join(dir, "f.rgb");
    const pre = crop ? `crop=${Math.max(2, Math.round(crop.w))}:${Math.max(2, Math.round(crop.h))}:${Math.round(crop.x)}:${Math.round(crop.y)},` : "";
    await run(FFMPEG, ["-y", "-v", "error", "-ss", t.toFixed(3), "-i", file, "-frames:v", "1", "-vf", `${pre}scale=${w}:${h}:flags=area,format=rgb24`, "-f", "rawvideo", raw], { signal, nice: true });
    return new Uint8Array(await readFile(raw));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A JPEG (base64) as rgb24, `w`×`h`. */
async function jpegPixels(data: string, w: number, h: number, signal?: AbortSignal): Promise<Uint8Array> {
  const dir = await mkdtemp(join(tmpdir(), "aicut-frame-"));
  try {
    const jpg = join(dir, "f.jpg");
    const raw = join(dir, "f.rgb");
    await writeFile(jpg, Buffer.from(data, "base64"));
    await run(FFMPEG, ["-y", "-v", "error", "-i", jpg, "-vf", `scale=${w}:${h}:flags=area,format=rgb24`, "-f", "rawvideo", raw], { signal, nice: true });
    return new Uint8Array(await readFile(raw));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const LATER = 0.5;

/** the first frame is looked at this wide for text in its pixels */
const TEXT_W = 360;

/**
 * Brightness of the first frame and of half a second in, and whether readable text is in its pixels: from the
 * finished file (captions included), else from the timeline (pictures and graphics, captions measured apart).
 */
export async function firstLook(p: Project, file?: string, signal?: AbortSignal): Promise<FirstLook | null> {
  const textH = Math.max(2, Math.round((TEXT_W * p.settings.height) / p.settings.width / 2) * 2);
  if (file) {
    const [a, b, t] = await Promise.all([fileFrame(file, 0, 64, 64, undefined, signal), fileFrame(file, LATER, 64, 64, undefined, signal), fileFrame(file, 0, TEXT_W, textH, undefined, signal)]);
    return { luma: meanLuma(a), later: meanLuma(b), text: pixelText(t, TEXT_W, textH).length > 0 };
  }
  const frames = await timelineFrames(p, [0, LATER]);
  if (!frames[0]?.data) return { luma: 0, later: frames[1]?.data ? meanLuma(await jpegPixels(frames[1].data, 64, 64, signal)) : 0 };
  const [a, b] = await Promise.all(frames.map((f) => (f.data ? jpegPixels(f.data, 64, 64, signal) : Promise.resolve(new Uint8Array()))));
  // the timeline's frame has no captions: finding no text here proves nothing, finding some does
  const words = pixelText(await jpegPixels(frames[0].data, TEXT_W, textH, signal), TEXT_W, textH).length > 0;
  return { luma: meanLuma(a!), later: meanLuma(b!), ...(words ? { text: true } : {}) };
}
