import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Box } from "../../core/checkup/model.ts";
import { rendererCommand } from "../graphics.ts";
import { run } from "../process.ts";

/** Where text ends up on a page: an offscreen Electron window seeks it like the export does and reads the letters' boxes. */

export interface MeasuredText { text: string; rect: Box; clipped: boolean; cut: boolean; /** the caption or text clip this belongs to */ clip?: string }
export interface MeasurePage { name: string; html: string; width: number; height: number; times: number[] }
export interface MeasuredPage { name: string; seen?: Array<{ t: number; texts: MeasuredText[] }>; error?: string }
export interface MeasuredCaption { id: string; texts: MeasuredText[] }

export interface MeasureJob {
  width: number;
  height: number;
  /** the caption page and what it may load */
  url?: string;
  allow?: string;
  redirect?: { from: string; to: string };
  captions?: Array<{ id: string; kind: "caption" | "text"; us: number }>;
  pages?: MeasurePage[];
}

export interface Measured { captions: MeasuredCaption[]; pages: MeasuredPage[]; /** the caption page could not be read */ captionError?: string }

const LIMIT_MS = 15 * 60_000;

export async function measureText(job: MeasureJob, opts: { signal?: AbortSignal; onProgress?: (x: number) => void } = {}): Promise<Measured> {
  const dir = await mkdtemp(join(tmpdir(), "aicut-layout-"));
  try {
    const file = join(dir, "job.json");
    const out = join(dir, "out.json");
    await writeFile(file, JSON.stringify({ ...job, mode: "layout", out, outDir: dir }));
    const r = rendererCommand();
    const signal = AbortSignal.any([AbortSignal.timeout(LIMIT_MS), ...(opts.signal ? [opts.signal] : [])]);
    await run(r.cmd, r.args(file), {
      env: r.env, signal, nice: true,
      // progress lines, read as they come: nothing of them is kept
      keepStdout: false,
      onStdout: (chunk) => {
        const m = /layout=(\d+)\/(\d+)\s*$/.exec(chunk.trim());
        if (m) opts.onProgress?.(Number(m[1]) / Math.max(1, Number(m[2])));
      },
    });
    return JSON.parse(await readFile(out, "utf8")) as Measured;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
