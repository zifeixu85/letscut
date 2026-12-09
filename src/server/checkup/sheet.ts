import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { clockOf } from "../../core/checkup/model.ts";
import { lookForRules } from "../../core/checkup/ledger.ts";
import { sheetMoments, type SheetMoment } from "../../core/checkup/sheet.ts";
import type { Project } from "../../core/model.ts";
import { CACHE_DIR } from "../config.ts";
import { timelineFrames } from "../graphics.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";
import { registerTool } from "../tools.ts";
import { addedRules } from "./ledger.ts";
import { AppError } from "../base/app-error.ts";
import { requestPath } from "../base/request-path.ts";

/** The contact sheet as a picture: frames from the finished file when there is one, else from the timeline. */

const LABEL_FONT = ["/System/Library/Fonts/Helvetica.ttc", "/System/Library/Fonts/Supplemental/Arial.ttf"].find((f) => existsSync(f));
const SHEETS = join(CACHE_DIR, "checkup", "sheets");

export interface Sheet {
  /** the picture, in the app's cache */
  file: string;
  /** what each tile is, in reading order (left to right, top to bottom), numbered as on the picture */
  tiles: Array<SheetMoment & { n: number }>;
  /** frames came from this exported file; otherwise from the timeline, without captions */
  from: "file" | "timeline";
}

const label = (n: number, t: number) => `${n}  ${clockOf(t)}`.replace(/:/g, "\\:");

export async function makeSheet(p: Project, opts: { file?: string; signal?: AbortSignal } = {}): Promise<Sheet> {
  const moments = sheetMoments(p);
  if (!moments.length) throw new AppError("errors.checkupEmpty");
  const tall = p.settings.height > p.settings.width;
  const W = tall ? 216 : 320;
  const H = Math.round((W * p.settings.height) / p.settings.width / 2) * 2;
  const cols = Math.min(tall ? 8 : 5, moments.length);
  const rows = Math.ceil(moments.length / cols);
  const dir = await mkdtemp(join(tmpdir(), "aicut-sheet-"));
  try {
    const frames = opts.file ? null : await timelineFrames(p, moments.map((m) => m.t));
    for (const [i, m] of moments.entries()) {
      const tile = join(dir, `t${String(i).padStart(3, "0")}.jpg`);
      const text = LABEL_FONT ? `,drawtext=fontfile='${LABEL_FONT}':text='${label(i + 1, m.t)}':x=6:y=h-th-8:fontsize=${tall ? 17 : 16}:fontcolor=white:box=1:boxcolor=black@0.62:boxborderw=5` : "";
      const fit = `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black${text}`;
      if (opts.file) {
        await run(FFMPEG, ["-y", "-v", "error", "-ss", m.t.toFixed(3), "-i", opts.file, "-frames:v", "1", "-vf", fit, "-q:v", "4", tile], { signal: opts.signal, nice: true });
      } else {
        const f = frames![i];
        const src = join(dir, `s${i}.jpg`);
        if (f?.data) await writeFile(src, Buffer.from(f.data, "base64"));
        const input = f?.data ? ["-i", src] : ["-f", "lavfi", "-i", `color=c=black:s=${W}x${H}`];
        await run(FFMPEG, ["-y", "-v", "error", ...input, "-frames:v", "1", "-vf", fit, "-q:v", "4", tile], { signal: opts.signal, nice: true });
      }
    }
    await mkdir(SHEETS, { recursive: true });
    const out = join(SHEETS, `${p.id}-v${p.version}-${opts.file ? "file" : "timeline"}.jpg`);
    const tmp = join(dir, "sheet.jpg");
    await run(FFMPEG, ["-y", "-v", "error", "-framerate", "1", "-i", join(dir, "t%03d.jpg"), "-vf", `tile=${cols}x${rows}:padding=4:margin=4:color=0x222222`, "-frames:v", "1", "-q:v", "3", tmp], { signal: opts.signal, nice: true });
    await rename(tmp, out).catch(async () => { await writeFile(out, await readFile(tmp)); });
    return { file: out, tiles: moments.map((m, i) => ({ ...m, n: i + 1 })), from: opts.file ? "file" : "timeline" };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

registerTool({
  name: "review_sheet",
  title: "看整片小样",
  description: "Before you say a video is done (先小样后成片): get the whole film on one picture — the first frame, one frame per part, one per transition, the last frame, numbered with their times — and look it over yourself. Report every problem as: time, what you see, how you know it (亲眼看到 observed / 推断 inferred / 不确定 unknown), the smallest fix. Fix the ones that are clearly mistakes and look again; leave taste (is it pretty, is it clear) to the user. Pass `file` (an exported or sample video) to see captions too; without it the frames come from the timeline and have no captions (check_video measures those). Also returns lookFor: rules from the 错题本 only a look can check.",
  input: z.object({ projectId: z.string(), file: requestPath(z.string()).optional() }),
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    if (i.file && !existsSync(i.file)) throw new AppError("errors.checkupNoVideo", { status: 404 });
    const sheet = await makeSheet(p, { file: i.file });
    return {
      sheet: sheet.file,
      from: sheet.from === "file" ? "成片（有字幕）" : "时间线（没有字幕）",
      tiles: sheet.tiles.map(({ n, t, what }) => ({ n, at: Math.round(t * 100) / 100, what })),
      lookFor: lookForRules(await addedRules(i.projectId)),
      report: "逐条写：时间 · 看到什么 · 亲眼看到/推断/不确定 · 最小改法。是错就改完再看一次；好不好看、好不好懂留给用户判断。",
      __images: [{ mimeType: "image/jpeg", data: (await readFile(sheet.file)).toString("base64") }],
    };
  },
});
