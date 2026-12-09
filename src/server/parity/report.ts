import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { diffText, type TextDiff } from "../../core/parity/text.ts";
import { EXPORTS_DIR } from "../config.ts";
import { backgroundStem, voiceLeak, type LeakResult } from "./leak.ts";
import { checkLayout, type PageLayout } from "./layout.ts";
import { compareFrames, streamPsnr, videoFacts, type FramePair } from "./media.ts";
import type { Golden, Side } from "./golden.ts";

/**
 * Parity report: a video made in the editor against a golden sample made outside it, on the same checks —
 * length within 5 %, loudness −16 LUFS ± 1, no narration in the music bed, captions word for word as the script,
 * no text outside the frame, and frames side by side (with PSNR / SSIM) for a person to look at.
 */

export interface Check { name: string; ok: boolean; detail: string }
export interface ParityReport { ok: boolean; dir: string; file: string; checks: Check[]; frames: FramePair[]; psnr?: number }

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const fmtDiff = (d: TextDiff) => d.equal ? `逐字一致（${d.expectedLength} 字）` : `${d.edits.length} 处不同，差 ${d.distance} 字（一致 ${pct(d.match)}）：${d.edits.slice(0, 5).map((e) => `「${e.expected}」→「${e.got}」`).join("，")}${d.edits.length > 5 ? "…" : ""}`;
const fmtLeak = (l: LeakResult) => !l.available ? `没测（${l.note}）` : l.ok ? `背景声里没认出原稿${l.heard ? `（识别出 ${l.heard.length} 字无关内容）` : ""}` : `背景声里认出原稿：${l.matches.slice(0, 3).join("、")}`;
const layoutIssues = (pages: PageLayout[]) => pages.flatMap((p) => p.issues.map((i) => ({ page: p.name, ...i })));
const unopened = (pages: PageLayout[]) => pages.filter((p) => p.error).map((p) => p.name);

export async function parityReport(golden: Golden, candidate: Side, opts: { frames?: number; psnr?: boolean; label?: string } = {}): Promise<ParityReport> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const dir = join(EXPORTS_DIR, "parity", `${golden.id}-${stamp}`);
  await mkdir(dir, { recursive: true });
  const checks: Check[] = [];

  const [g, c] = await Promise.all([videoFacts(golden.video, golden.range), videoFacts(candidate.video, candidate.range)]);
  const dev = Math.abs(c.duration - g.duration) / g.duration;
  checks.push({ name: "时长", ok: dev <= 0.05, detail: `剪辑台 ${c.duration.toFixed(2)} 秒，金样本 ${g.duration.toFixed(2)} 秒，偏差 ${pct(dev)}（≤5%）` });
  const loud = (x: number) => Math.abs(x + 16) <= 1;
  checks.push({ name: "响度", ok: loud(c.lufs) && loud(g.lufs), detail: `剪辑台 ${c.lufs.toFixed(1)} LUFS，金样本 ${g.lufs.toFixed(1)} LUFS（−16 ±1）` });
  checks.push({ name: "画面规格", ok: c.width === g.width && c.height === g.height, detail: `剪辑台 ${c.width}×${c.height} @ ${c.fps}，金样本 ${g.width}×${g.height} @ ${g.fps}` });

  // captions word for word as the script (both sides against the same script)
  const capC = diffText(golden.script, candidate.captions);
  const capG = diffText(golden.script, golden.captions);
  checks.push({ name: "字幕和原稿", ok: capC.equal, detail: `剪辑台：${fmtDiff(capC)}；金样本：${fmtDiff(capG)}` });

  // narration leaking into the music bed
  const seconds = c.duration;
  const leakC = candidate.bed ? await voiceLeak(candidate.bed, golden.script, seconds) : null;
  const leakG = golden.bed ? await voiceLeak(golden.bed, golden.script, g.duration) : null;
  checks.push({ name: "人声泄漏", ok: (leakC?.ok ?? true) && (leakG?.ok ?? true), detail: `剪辑台：${leakC ? fmtLeak(leakC) : "没有背景声轨"}；金样本：${leakG ? fmtLeak(leakG) : "没有背景声文件"}` });

  // text outside the frame or cut off
  const pagesC = await checkLayout(candidate.pages);
  const pagesG = await checkLayout(golden.pages);
  const layC = layoutIssues(pagesC);
  const layG = layoutIssues(pagesG);
  const hard = (l: ReturnType<typeof layoutIssues>) => l.filter((i) => i.kind !== "edge");
  const sayLayout = (l: ReturnType<typeof layoutIssues>) => !l.length ? "没有越界" : `${hard(l).length} 处出画或被截断，${l.length - hard(l).length} 处贴边${hard(l).length ? `：${hard(l).slice(0, 3).map((i) => `${i.page}@${i.t.toFixed(1)}s「${i.text}」`).join("，")}` : ""}`;
  const notOpened = (pages: PageLayout[]) => (unopened(pages).length ? `（没打开：${unopened(pages).slice(0, 3).join("、")}）` : "");
  checks.push({ name: "版式越界", ok: hard(layC).length === 0 && unopened(pagesC).length === 0, detail: `剪辑台：${sayLayout(layC)}${notOpened(pagesC)}；金样本：${sayLayout(layG)}${notOpened(pagesG)}` });

  // frames side by side
  const from = candidate.range?.from ?? 0;
  const span = Math.min(c.duration, g.duration);
  const n = opts.frames ?? 12;
  const times = Array.from({ length: n }, (_, k) => Number((((k + 0.5) * span) / n).toFixed(2)));
  const frames = await compareFrames(candidate.video, golden.video, times, join(dir, "frames"), { a: from, b: golden.range?.from ?? 0 });
  const minSsim = Math.min(...frames.map((f) => f.ssim));
  let psnr: number | undefined;
  if (opts.psnr) {
    psnr = await streamPsnr(candidate.video, golden.video, { from: 0, to: span }, { a: from, b: golden.range?.from ?? 0 });
    checks.push({ name: "画面一致（PSNR）", ok: psnr > 40, detail: `整段逐帧平均 ${psnr.toFixed(2)} dB（>40）` });
  }
  checks.push({ name: "抽帧对照", ok: true, detail: `${frames.length} 对，SSIM 最低 ${minSsim.toFixed(3)}，见 frames/pair-*.jpg（供人工看）` });

  const ok = checks.every((x) => x.ok);
  const md = [
    `# 对齐报告：${opts.label ?? candidate.name} ↔ ${golden.name}`,
    "",
    `- 时间：${new Date().toLocaleString("zh-CN")}`,
    `- 剪辑台：${candidate.video}${candidate.range ? `（${candidate.range.from}–${candidate.range.to} 秒）` : ""}`,
    `- 金样本：${golden.video}${golden.range ? `（${golden.range.from}–${golden.range.to} 秒）` : ""}。${golden.note}`,
    `- 结论：${ok ? "全部通过" : "有不通过的项"}`,
    "",
    "| 检查 | 结果 | 说明 |",
    "|---|---|---|",
    ...checks.map((x) => `| ${x.name} | ${x.ok ? "通过" : "不通过"} | ${x.detail.replace(/\|/g, "｜")} |`),
    "",
    "## 抽帧对照（左：剪辑台，右：金样本）",
    "",
    ...frames.map((f) => `- ${f.t.toFixed(2)} 秒：SSIM ${f.ssim.toFixed(3)}，PSNR ${Number.isFinite(f.psnr) ? f.psnr.toFixed(1) : "∞"} dB — ![](frames/pair-${f.t.toFixed(2)}.jpg)`),
    "",
    ...(capC.edits.length ? ["## 剪辑台字幕和原稿的差别", "", ...capC.edits.slice(0, 40).map((e) => `- 原稿「${e.expected}」→ 字幕「${e.got}」（…${e.context}…）`), ""] : []),
    ...(capG.edits.length ? ["## 金样本字幕和原稿的差别", "", ...capG.edits.slice(0, 40).map((e) => `- 原稿「${e.expected}」→ 字幕「${e.got}」（…${e.context}…）`), ""] : []),
  ].join("\n");
  const file = join(dir, "report.md");
  await writeFile(file, md);
  await writeFile(join(dir, "report.json"), JSON.stringify({ ok, checks, frames, psnr, layout: { candidate: layC, golden: layG }, captions: { candidate: capC, golden: capG }, leak: { candidate: leakC, golden: leakG } }, null, 1));
  return { ok, dir, file, checks, frames, psnr };
}

export { backgroundStem };
