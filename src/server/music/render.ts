import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { FitPlan } from "../../core/music/fit.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";

/** Sample rate of every file the music module writes. */
export const OUT_RATE = 48_000;

const samples = (us: number) => Math.max(0, Math.round((us * OUT_RATE) / 1e6));

/**
 * The FFmpeg filter that plays a plan's segments back to back with equal-power crossfades at the seams, cut to the
 * plan's length, with its outer fades. Every time is in samples so seams fall exactly on the planned bar lines.
 */
export function fitFilter(plan: Pick<FitPlan, "segments" | "crossfade" | "length" | "fadeIn" | "fadeOut">): string {
  const n = plan.segments.length;
  const parts = [`[0:a]aresample=${OUT_RATE}${n > 1 ? `,asplit=${n}${plan.segments.map((_, k) => `[in${k}]`).join("")}` : "[in0]"}`];
  plan.segments.forEach((s, k) => parts.push(`[in${k}]atrim=start_sample=${samples(s.from)}:end_sample=${samples(s.to)},asetpts=N/SR/TB[s${k}]`));
  let last = "s0";
  for (let k = 1; k < n; k++) {
    parts.push(`[${last}][s${k}]acrossfade=ns=${samples(plan.crossfade)}:c1=qsin:c2=qsin[x${k}]`);
    last = `x${k}`;
  }
  const len = samples(plan.length);
  const fadeOut = Math.min(samples(plan.fadeOut), len);
  parts.push(`[${last}]atrim=end_sample=${len},asetpts=N/SR/TB,afade=t=in:ss=0:ns=${Math.min(samples(plan.fadeIn), len)},afade=t=out:ss=${len - fadeOut}:ns=${fadeOut}[out]`);
  return parts.join(";\n");
}

/** Render a plan of `src` into a 48 kHz stereo WAV at `out`. */
export async function renderFit(src: string, plan: FitPlan, out: string): Promise<void> {
  await mkdir(dirname(out), { recursive: true });
  const script = `${out}.filter.txt`;
  await writeFile(script, fitFilter(plan));
  try {
    // `-/filter_complex file` reads the graph from a file (FFmpeg 7.1 and 8.x; long loops make long graphs)
    await run(FFMPEG, ["-y", "-v", "error", "-nostdin", "-i", src, "-/filter_complex", script, "-map", "[out]", "-ar", String(OUT_RATE), "-ac", "2", "-c:a", "pcm_s16le", out], { nice: true, pool: "ffmpeg" });
  } finally {
    await rm(script, { force: true });
  }
}

/** Loudness-normalize music for the music track (-18 LUFS, true peak -1.5 dB, like the editor's own AI music). */
export async function masterMusic(src: string, out: string): Promise<void> {
  await mkdir(dirname(out), { recursive: true });
  await run(FFMPEG, ["-y", "-v", "error", "-nostdin", "-i", src, "-vn", "-af", `loudnorm=I=-18:TP=-1.5:LRA=11,aresample=${OUT_RATE}`, "-ar", String(OUT_RATE), "-ac", "2", "-c:a", "pcm_s16le", out], { nice: true, pool: "ffmpeg" });
}
