import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FFMPEG, FFPROBE } from "../media.ts";
import { run } from "../process.ts";

/**
 * 画面多久换一次（信息增量的画面那一半），量成片文件；参考片和我们的片子用同一把尺子。
 *
 * 每 0.25 秒取一帧，缩到 96 px 宽的灰度图，去掉字幕那条带子（竖屏 62–80%，横屏 80–97% 的高度）。只看「有东西的地方」：
 * 和这一帧的底色（灰度中位数）差 12 级以上的像素。从上一次「画面更新」那一帧起算，两帧有东西的地方合起来，一半以上变了
 * （差 10 级以上）就记一次新的画面更新：硬切、转场、换构图、镜头大幅移动都算；同一张图上加一个标注、一行字不算。
 * 参考片（2026-11-10 量）：每分钟 49–110 次，中间隔 0.25–0.75 秒，最长 3–14 秒。
 */

const FPS = 4;
const W = 96;

export interface PictureFrame { gray: Uint8Array }
export interface PicturePace { seconds: number; updates: number; perMin: number; medianGap: number; longestGap: number; staleShare: number }

/** 画面里有东西的像素：和底色（中位数）差 12 级以上 */
function content(f: Uint8Array): Uint8Array {
  const med = Uint8Array.from(f).sort()[f.length >> 1]!;
  return f.map((v) => (Math.abs(v - med) > 12 ? 1 : 0));
}

/** 一串灰度帧（每秒 FPS 帧）里的画面更新时刻 */
export function pictureUpdates(frames: Uint8Array[], fps = FPS): number[] {
  if (!frames.length) return [];
  const events = [0];
  let ref = frames[0]!, refC = content(ref);
  for (let k = 1; k < frames.length; k++) {
    const f = frames[k]!, c = content(f);
    let union = 0, moved = 0;
    for (let i = 0; i < f.length; i++) {
      if (!(refC[i] || c[i])) continue;
      union += 1;
      if (Math.abs(ref[i]! - f[i]!) > 10) moved += 1;
    }
    if (union >= 0.01 * f.length && moved / union >= 0.5) {
      events.push(k / fps);
      ref = f;
      refC = c;
    }
  }
  return events;
}

export function paceFromUpdates(events: number[], seconds: number): PicturePace {
  const gaps = events.map((t, i) => (events[i + 1] ?? seconds) - t).filter((g) => g > 0);
  const sorted = [...gaps].sort((a, b) => a - b);
  return {
    seconds: +seconds.toFixed(1),
    updates: events.length,
    perMin: +((events.length * 60) / Math.max(1, seconds)).toFixed(1),
    medianGap: +(sorted[Math.floor(sorted.length / 2)] ?? seconds).toFixed(2),
    longestGap: +(sorted[sorted.length - 1] ?? seconds).toFixed(2),
    staleShare: +(gaps.reduce((a, g) => a + Math.max(0, g - 3), 0) / Math.max(1, seconds)).toFixed(3),
  };
}

/** 量一个视频文件 */
export async function picturePace(file: string, signal?: AbortSignal): Promise<PicturePace> {
  const probe = await run(FFPROBE, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "json", file], { signal });
  const st = (JSON.parse(probe.stdout) as { streams: Array<{ width: number; height: number }> }).streams[0]!;
  const h = Math.round((W * st.height) / st.width / 2) * 2;
  const dir = await mkdtemp(join(tmpdir(), "aicut-pace-"));
  let buf: Buffer;
  try {
    const raw = join(dir, "frames.gray");
    await run(FFMPEG, ["-y", "-v", "error", "-i", file, "-vf", `fps=${FPS},scale=${W}:${h}`, "-f", "rawvideo", "-pix_fmt", "gray", raw], { signal });
    buf = await readFile(raw);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  const tall = st.height / st.width >= 1.6;
  const [b0, b1] = tall ? [Math.floor(h * 0.62), Math.floor(h * 0.8)] : [Math.floor(h * 0.8), Math.floor(h * 0.97)];
  const n = W * h;
  const frames: Uint8Array[] = [];
  for (let off = 0; off + n <= buf.length; off += n) {
    // 去掉字幕带那几行
    frames.push(Uint8Array.from([...buf.subarray(off, off + b0 * W), ...buf.subarray(off + b1 * W, off + n)]));
  }
  return paceFromUpdates(pictureUpdates(frames), frames.length / FPS);
}
