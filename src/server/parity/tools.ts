import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { EXPORTS_DIR } from "../config.ts";
import { registerTool } from "../tools.ts";
import { GOLDEN_IDS, loadGolden, projectEnd, projectSide } from "./golden.ts";
import { backgroundStem, parityReport } from "./report.ts";

/** The newest MP4 export of a project. */
async function latestExport(projectId: string): Promise<string | null> {
  const dir = join(EXPORTS_DIR, projectId);
  const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(".mp4"));
  const dated = await Promise.all(files.map(async (f) => ({ f: join(dir, f), t: (await stat(join(dir, f))).mtimeMs })));
  return dated.sort((a, b) => b.t - a.t)[0]?.f ?? null;
}

registerTool({
  name: "parity_report",
  title: "对齐检查",
  description: `Compare a video made in the editor with a golden sample made outside it (${GOLDEN_IDS.join(", ") || "none in this build"}) on the same checks: length within 5 %, loudness −16 LUFS ±1, picture size, captions word for word as the script, narration leaking into the music bed (the bed is recognised by speech recognition), text outside the frame or cut off (pages seeked like the export), and frames side by side with SSIM (psnr=true adds the frame-by-frame PSNR of the whole stretch). Writes report.md with images and returns the checks. Uses the project's newest export unless \`video\` is given.`,
  input: z.object({ projectId: z.string(), golden: z.string().describe(`a golden sample of this build: ${GOLDEN_IDS.join(", ") || "none (set AICUT_GOLDEN_DIR and list samples in the edition)"}`), video: z.string().optional(), frames: z.number().int().min(1).max(40).default(12), psnr: z.boolean().default(false) }),
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    const video = i.video ?? (await latestExport(i.projectId));
    if (!video) throw new Error("这个项目还没有导出过成片：先导出（export_parallel 或 render_video），再做对齐检查");
    const golden = await loadGolden(i.golden);
    const side = { ...projectSide(p, video, { from: 0, to: Math.min(projectEnd(p), golden.range?.to ?? Infinity) }, golden.captionsUntil), bed: (await backgroundStem(p)) ?? undefined };
    const r = await parityReport(golden, side, { frames: i.frames, psnr: i.psnr });
    return { ok: r.ok, report: r.file, checks: r.checks, psnr: r.psnr };
  },
});
