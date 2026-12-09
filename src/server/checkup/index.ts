import { z } from "zod";
import { balanceFindings, voiceOverMusic } from "../../core/checkup/balance.ts";
import { faceFindings } from "../../core/checkup/faces.ts";
import { layoutFindings } from "../../core/checkup/layout.ts";
import { buildReport, type CheckupReport, type Finding, type Measured } from "../../core/checkup/model.ts";
import { freezeFindings, pictureFindings } from "../../core/checkup/timeline.ts";
import { projectDuration, type Project } from "../../core/model.ts";
import { playable } from "../../core/playable.ts";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";
import { TOOL_WAIT_MS, type Job, type Services } from "../services.ts";
import { registerTool } from "../tools.ts";
import { declaredColorFindings, declaredColors, explainedBrandColors, measuredColorFindings } from "../../core/checkup/colors.ts";
import { fileFindings } from "../../core/checkup/file.ts";
import { firstFrameFindings } from "../../core/checkup/first-frame.ts";
import { addedRuleFindings } from "../../core/checkup/ledger.ts";
import { nameFindings, shownTexts } from "../../core/checkup/names.ts";
import { beats, heldToWords, spokenWords, syncFindings, type Spoken } from "../../core/checkup/sync.ts";
import { heardSpans, IDLE_S, idleFindings, idleSpans, stillSpans, withoutIdle, type Span } from "../../core/checkup/idle.ts";
import { readingFindings } from "../../core/checkup/reading.ts";
import { speechSeamFindings } from "../../core/checkup/seams.ts";
import { bedFindings, quietShare, REFERENCE_QUIET, REFERENCE_SFX, sfxPerMinute, type FilmKind } from "../../core/checkup/bed.ts";
import { declareFilm, filmKind, mixLevels } from "./bed.ts";
import type { EffectiveFacts } from "../../core/brand/facts.ts";
import { readRuleCard } from "../brand/reference.ts";
import { effectiveFacts, PROJECT_DIRS } from "../brand/store.ts";
import { faceLayers } from "./faces.ts";
import { measureColors, measureFile, soundOnsets } from "./file.ts";
import { firstLook } from "./frames.ts";
import { addedRules } from "./ledger.ts";
import { onscreenText } from "./onscreen.ts";
import { measureSeams } from "./seams.ts";
import { soundLevels } from "./sound.ts";
import { keptKind } from "../base/tasks/kept.ts";

/**
 * 出片体检: looks at a project the way a viewer would, without exporting it (the AI does not export on its own), and once more on the finished file. A part that cannot run is reported as skipped; it never fails the
 * check or the export.
 */

export interface CheckupOptions {
  /** the exported file, when there is one: also looks for frozen picture, measures colours, sound and picture length */
  file?: string;
  /** the brand facts to check against; read from the project's folder when not given */
  facts?: EffectiveFacts;
  /** what kind of film this is, when the user said so (else worked out: core/checkup/bed.ts) */
  film?: FilmKind;
  signal?: AbortSignal;
  onProgress?: (x: number, detail: string) => void;
}

/** Most a check may take: footage on a stuck disk must not leave it running for good (the app does not update while busy). */
const CHECK_MS = 20 * 60_000;
/** Picture standing still this long (seconds), in the upper part of the frame where captions do not change it. */
const FROZEN_SECONDS = 5;

/**
 * Stretches of `file` (seconds) that do not change, at least `d` seconds. Footage freezing is looked for in the upper
 * part of the frame (captions changing below do not hide it); standing still for 空转 is the whole frame. A freeze
 * running to the end of the file has no end mark.
 */
async function frozenStretches(file: string, seconds: number, signal?: AbortSignal, opts: { whole?: boolean; d?: number } = {}): Promise<Array<{ start: number; end: number }>> {
  const area = opts.whole ? "" : "crop=iw:ih*0.6:0:0,";
  const r = await run(FFMPEG, ["-v", "info", "-i", file, "-an", "-vf", `${area}scale=320:-2,fps=6,freezedetect=n=0.002:d=${opts.d ?? FROZEN_SECONDS},metadata=print:file=-`, "-f", "null", "-"], { signal, nice: true });
  const text = `${r.stdout}\n${r.stderr}`;
  const marks = (name: string) => [...new Set([...text.matchAll(new RegExp(`${name}[=:]\\s*([\\d.]+)`, "g"))].map((m) => Number(m[1])))];
  const ends = marks("freeze_end");
  return marks("freeze_start").map((start, i) => ({ start, end: ends[i] ?? seconds }));
}

/**
 * The words heard in the film, when that can be known: a transcript of every voice, or nothing that speaks at all
 * (empty). Speech without a transcript yet: undefined (captions then count as read out, nothing is called idle).
 */
function knownSpeech(p: Project): Spoken[] | undefined {
  const words = spokenWords(p);
  if (words.length) return words;
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const speaks = p.tracks.some((t) => (t.kind === "voice" || t.kind === "video") && !t.muted && (t.volume ?? 1) > 0 && t.clips.some((c) => {
    const a = c.assetId ? assets.get(c.assetId) : undefined;
    return c.volume > 0 && !c.sync && a && (a.kind === "audio" || a.hasAudio) && a.role !== "graphic";
  }));
  return speaks ? undefined : [];
}

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 160);

export async function runCheckup(source: Project, opts: CheckupOptions = {}): Promise<CheckupReport> {
  // the project as it plays: switched-off clips are not there (core/playable.ts), here as in the export and its check
  const p = playable(source);
  const findings: Finding[] = [...pictureFindings(p)];
  const covered = ["画面空洞", "素材长度"];
  const spoken = knownSpeech(p);
  const skipped: CheckupReport["skipped"] = [];
  const attempt = async (name: string, work: () => Promise<Finding[] | null>, why = "这个项目用不上") => {
    try {
      const found = await work();
      if (found) { findings.push(...found); covered.push(name); } else skipped.push({ name, why });
    } catch (e) {
      // out of time: what was found so far still counts, and the rest says it was not looked at
      skipped.push({ name, why: opts.signal?.aborted ? "时间到了，没查完" : reason(e), failed: true });
    }
  };

  opts.onProgress?.(0.05, "正在量文字位置");
  let samples: Awaited<ReturnType<typeof onscreenText>>["samples"] = [];
  let opening: typeof samples | null = null;
  await attempt("文字位置", async () => {
    const seen = await onscreenText(p, { signal: opts.signal, onProgress: (x) => opts.onProgress?.(0.05 + 0.5 * x, "正在量文字位置") });
    samples = seen.samples;
    opening = seen.opening;
    if (seen.left.length) skipped.push({ name: "部分文字", why: seen.left.slice(0, 3).join("、") });
    if (seen.broken.length) skipped.push({ name: "部分文字", why: seen.broken.slice(0, 3).join("、"), failed: true });
    return layoutFindings(seen.samples, { width: p.settings.width, height: p.settings.height });
  });
  opts.onProgress?.(0.55, "正在找人脸");
  await attempt("文字盖脸", async () => {
    if (!samples.length) return [];
    const faces = await faceLayers(p, { signal: opts.signal });
    if (faces?.unread.length) skipped.push({ name: "部分素材的人脸", why: `读不了：${faces.unread.slice(0, 3).join("、")}` });
    return faces && faceFindings(samples, faces.layers);
  }, "这台电脑不支持找人脸（需要 macOS 14 或更新）");
  // 读得完: captions, titles and graphics' text, by whether the voice reads them out
  findings.push(...readingFindings(p, spoken, samples));
  covered.push("读得完");
  // 事实与自检 (2026-11-10): facts are not made up, the first frame is the cover, what can be measured is measured
  const facts = opts.facts ?? await effectiveFacts(PROJECT_DIRS, p.id).catch(() => null);
  const texts = shownTexts(p, samples);
  await attempt("名字写法", async () => (facts?.names.length ? nameFindings(texts, facts.names) : null), "品牌事实里还没有名字写法");
  await attempt("错题本", async () => addedRuleFindings(await addedRules(p.id), texts));
  opts.onProgress?.(0.7, "正在看第一帧");
  await attempt("第一帧", async () => firstFrameFindings(p, await firstLook(p, opts.file, opts.signal), opening));
  opts.onProgress?.(0.75, "正在量卡点");
  // an explainer's sound effects follow the picture and the music's beat, not the words: only pops are held to words there
  const kind = opts.film ?? await filmKind(p).catch(() => null);
  let hits: ReturnType<typeof beats> = [];
  await attempt("卡点", async () => {
    hits = beats(p, await soundOnsets(p, opts.signal));
    const held = heldToWords(hits, kind);
    if (kind === "explainer" && hits.some((b) => b.kind === "sound")) skipped.push({ name: "音效卡字", why: "讲解片的音效卡画面和音乐拍点，不按字比" });
    return spoken?.length && held.length ? syncFindings(spoken, held) : null;
  }, "没有音效或动效，或者还没有逐字时间");
  const brand = facts?.colors ?? [];
  const declared = declaredColors(p);
  await attempt("品牌色", async () => (brand.length ? declaredColorFindings(declared, brand) : null), "品牌事实里还没有颜色");
  opts.onProgress?.(0.8, "正在比配乐和人声");
  await attempt("配乐和人声", async () => {
    const balance = voiceOverMusic(p, await soundLevels(p, opts.signal));
    return balance && balanceFindings(balance);
  }, "没有配乐或没有人声");
  // 剪在连读处: a cut someone chose (or a trim by hand) with running speech on a side, for a person to listen to
  await attempt("剪在连读处", async () => {
    const seams = await measureSeams(p);
    if (seams.unmeasured) skipped.push({ name: "部分接缝", why: `${seams.unmeasured} 处量不了声音（没有声音或文件读不了）` });
    return seams.measured ? speechSeamFindings(seams.seams) : null;
  }, "没有剪开的说话，或者剪开处都量不了声音");
  const { file } = opts;
  // 空转: picture standing still with nothing new heard; before export only stills are known to stand still
  let idle: Span[] = [];
  const heard = heardSpans(spoken ?? [], hits);
  if (!file) {
    await attempt("空转", async () => {
      if (spoken === undefined) return null;
      idle = idleSpans(stillSpans(p), heard);
      return idleFindings(p, idle, false);
    }, "还没有逐字时间，听不出哪里在说话");
  }
  if (file) {
    opts.onProgress?.(0.85, "正在看画面有没有冻住");
    await attempt("画面冻住", async () => freezeFindings(await frozenStretches(file, projectDuration(p) / 1e6, opts.signal), p));
    await attempt("空转", async () => {
      if (spoken === undefined) return null;
      idle = idleSpans(await frozenStretches(file, projectDuration(p) / 1e6, opts.signal, { whole: true, d: IDLE_S }), heard);
      return idleFindings(p, idle, true);
    }, "还没有逐字时间，听不出哪里在说话");
    opts.onProgress?.(0.9, "正在量成片文件");
    await attempt("成片文件", async () => {
      const card = facts?.ruleCard ? await readRuleCard(facts.ruleCard).catch(() => null) : null;
      return fileFindings(await measureFile(file, opts.signal), { lufs: card?.loudness.lufs, name: card?.name });
    });
    opts.onProgress?.(0.95, "正在量成片里的颜色");
    await attempt("成片颜色", async () => {
      const captionBrand = brand.find((c) => c.role === "caption");
      const caption = captionBrand ? { hex: captionBrand.hex, from: "brand" as const } : { hex: p.settings.captionStyle.color, from: "style" as const };
      const seen = await measureColors(p, file, samples, projectDuration(p) / 1e6, opts.signal);
      return measuredColorFindings(seen.frames, seen.captions, { brand, caption, explained: explainedBrandColors(declared, brand) });
    });
  } else skipped.push({ name: "画面冻住、成片文件、成片颜色", why: "要看成片，导出时再查" });
  // a suggestion set aside for this project stays set aside; what must be fixed always comes back
  // 背景声: an explainer keeps a music bed; sound effects per minute are a number to compare, not a finding
  const numbers: Measured[] = [];
  if (p.tracks.some((t) => t.clips.length)) numbers.push({ name: "音效密度", value: `每分钟 ${sfxPerMinute(p)} 个`, ...(kind === "explainer" ? { reference: REFERENCE_SFX } : {}) });
  await attempt("背景声", async () => {
    if (kind !== "explainer") return null;
    const quiet = file ? quietShare(await mixLevels(file, opts.signal)) : undefined;
    if (quiet !== undefined) numbers.push({ name: "几乎无声的时间", value: `${Math.round(quiet * 1000) / 10}%`, reference: REFERENCE_QUIET });
    return bedFindings(p, quiet);
  }, kind === "talking" ? "口播片不查背景声" : "只查讲解片（分镜台做的，或用户说了是讲解片）");
  const ignored = new Set(p.settings.checkupIgnored ?? []);
  const report = buildReport(withoutIdle(findings, idle).filter((f) => f.level === "must" || !ignored.has(f.kind)), covered, skipped);
  return numbers.length ? { ...report, numbers } : report;
}

/** A check of the project as it is now; asking again for the same version joins the one running. */
const checking = new Map<string, string>();

/**
 * Kept on disk (base/tasks/kept.ts): cut off by a restart it says 「上次没做完」; 重试 checks the project as it is then.
 * Waiting for the same version joins the one running (`checking`).
 */
const CHECKUP = keptKind<{ projectId: string; version: number }>({
  key: "checkup.run",
  kind: "analyze",
  run: async (raw, ctx) => {
    const services = raw as Services;
    try {
      return await runCheckup(await services.store.get(ctx.input.projectId), { onProgress: (x, m) => ctx.report(x, m), signal: AbortSignal.any([AbortSignal.timeout(CHECK_MS), ctx.signal]) });
    } finally {
      checking.delete(`${ctx.input.projectId}:${ctx.input.version}`);
    }
  },
});

export async function checkupJob(services: Services, projectId: string): Promise<Job> {
  const p = await services.store.get(projectId);
  const key = `${projectId}:${p.version}`;
  const running = services.jobs.get(checking.get(key) ?? "");
  if (running?.status === "running") return running;
  const view = CHECKUP.start(services, { topic: projectId, label: "出片体检", input: { projectId, version: p.version }, quiet: true });
  checking.set(key, view.id);
  return services.jobs.get(view.id)!;
}

registerTool({
  name: "check_video",
  title: "出片体检",
  description: "Check the edit the way a viewer would, without exporting: text off the frame or cut off, text in the platform's button areas (vertical video), text over faces, captions and on-screen text shown too briefly to read (words read out: 9 a second; words nobody reads out: 4.5 a second), stretches with no picture, clips longer than their footage, stills standing too long, more than 3 s with nothing changing (idle), the first frame (black, fading in, no readable text: it is the cover in a feed), names written unlike the brand facts, rules from the 错题本, sound effects and pops off their word, colours a little off the brand's, music over the voice, cuts in speech that land in running speech (a person listens to those: you cannot judge how they sound), and for an explainer (made in 分镜台, or film=explainer when the user said so) a music bed from the first frame to the last. Returns must (mistakes a viewer will see: fix them) and suggest (worth a look, can be a choice), each with timeline times, how (the smallest fix) and basis (observed / inferred), plus numbers (sound effects per minute next to the references'), covered and skipped. Frozen picture, the file's colours, sound and picture length, clipping and near-silence are checked on export. Runs on this Mac, costs nothing. Still running after the wait = call wait_job.",
  input: z.object({
    projectId: z.string(),
    film: z.enum(["explainer", "talking"]).optional().describe("只在用户说了片子类型时填：explainer = 知识讲解 / vibe 类（查背景音乐），talking = 口播；会记在项目里"),
  }),
  handler: async (ctx, i) => {
    if (i.film) await declareFilm(i.projectId, i.film, ctx.services.store);
    const job = await checkupJob(ctx.services, i.projectId);
    return ctx.services.jobs.settle(job.id, TOOL_WAIT_MS);
  },
});
