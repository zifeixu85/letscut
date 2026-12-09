import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { inside } from "../base/paths.ts";
import type { Asset, Project } from "../../core/model.ts";
import { captionBand } from "../../core/motion/captions.ts";
import type { MustRead } from "../../core/motion/inspect.ts";
import { styleFromTheme, type StyleSpec } from "../../core/motion/style.ts";
import { buildTemplateShot } from "../../core/motion/templates/index.ts";
import { motionTheme } from "../../core/motion/themes.ts";
import type { CharTime } from "../../core/motion/voice.ts";
import type { ShotResult, ShotReview, ShotSpec } from "../../core/storyboard/contract.ts";
import { DATA_ROOT } from "../config.ts";
import type { Services } from "../services.ts";
import type { Author } from "../store.ts";
import { craftShot, type CraftResult, type Problem } from "./craft.ts";
import type { Direction, strictReview, WriteBrief, writePage } from "./craft-ai.ts";
import { contentArea } from "./film.ts";
import { writeAtomic } from "../base/json-file.ts";

/**
 * 代码动画这种做法：renderCodeShot(services, spec) → ShotResult。
 *
 * 第二轮起不套模板：AI 按这一镜的旁白、时间和风格数字自由写页面 → 小样（新页面渲两次）+ 每 0.25 秒量字和画面 + 手机宽度截图
 * → 没看过创作过程的 AI 严格复查，每轮最多 3 个问题 → 改，同一类问题最多修 5 次 → 成片，修不好的随结果交回。
 * 模板只当可选的起点（plan.template）。
 */

export const MOTION_DIR = join(DATA_ROOT, "motion");

/** 这一镜从什么起步：一整页 HTML（上一版、用户给的）或者一个模板加参数；都不给就由 AI 写 */
export interface CodePlan {
  html?: string;
  template?: string;
  params?: Record<string, unknown>;
  theme?: string;
  /** 写成数字的风格（上一版用的） */
  style?: StyleSpec;
}

export interface CodeShotOptions {
  plan?: CodePlan;
  /** 创意方向定下的风格数字；不给就按 spec.style 找一套现成风格换成数字 */
  style?: StyleSpec;
  /** 配音：旁白每个字的时间（从配音开头算）和配音在这一镜里从第几秒开始 */
  voice?: { chars: CharTime[]; offset?: number };
  /** 观众这时必须读懂什么；不给就用 spec.beats 的「必须看清」 */
  mustRead?: MustRead[];
  topic?: string;
  direction?: Pick<Direction, "name" | "oneLine" | "beats">;
  /** 把字幕画进画面（默认不画：分镜台的项目里字幕是单独一层） */
  captions?: boolean;
  writer?: typeof writePage;
  /** false：不做严格复查，只用脚本量 */
  reviewer?: typeof strictReview | false;
  maxRounds?: number;
  author?: Author;
  onProgress?: (p: number, message: string) => void;
  /** 不用缓存，重新做 */
  force?: boolean;
}

/** 分镜里写明的图片素材（事实）：渲染器按名字提供给页面 */
export function shotImages(p: Project, spec: ShotSpec): Record<string, string> {
  // 事实里的图（logo、产品截图）和锚点的参考图
  const ids = new Set([...(spec.facts?.assetIds ?? []), ...(spec.anchors ?? []).flatMap((a) => a.refAssetIds)]);
  const out: Record<string, string> = {};
  for (const a of p.assets) if (ids.has(a.id) && a.kind === "image" && existsSync(a.path)) out[`${a.id}${extname(a.path).toLowerCase() || ".png"}`] = a.path;
  return out;
}

/** ShotSpec 换成写页面的说明：时间都是这一镜里的秒数 */
export function specBrief(spec: ShotSpec, o: { style: StyleSpec; images: string[]; mustRead?: MustRead[]; topic?: string; direction?: CodeShotOptions["direction"]; voice?: CodeShotOptions["voice"] }): WriteBrief {
  const size = { width: spec.width, height: spec.height };
  const beats = [...(spec.beats ?? [])].sort((a, b) => a.at - b.at);
  const mustRead = o.mustRead ?? beats.filter((b) => b.mustSee).map((b, k, all) => ({ text: b.mustSee!, from: b.at, to: Math.min(spec.seconds, all[k + 1]?.at ?? spec.seconds), visual: true }));
  return {
    topic: o.topic ?? "（分镜里的一镜）", direction: o.direction, style: o.style,
    index: spec.index, total: Math.max(spec.index, 1), size, seconds: spec.seconds, narration: spec.narration, picture: spec.picture,
    cues: beats.map((b) => ({ phrase: b.words, at: b.at, action: b.mustSee ?? "" })), mustRead,
    safe: contentArea(size), caption: captionBand(size), opening: spec.isOpening, images: o.images,
    anchors: spec.anchors?.map((a) => ({ name: a.name, kind: a.kind, look: a.look, state: a.state })),
  };
}

/** 修不好的问题换成交回分镜台的样子（脚本量的、复查 AI 在截图上看到的，都是亲眼看到） */
export const toFindings = (known: Problem[]): ShotReview["findings"] => known.map((p) => ({ at: p.at, what: p.what, kind: "observed" as const, fix: p.fix }));

/** 同一镜同时只做一次（AI 等不及又调一次时，接着等前一次） */
const inflight = new Map<string, Promise<{ sheet: string; known: Problem[] }>>();

export async function renderCodeShot(services: Services, spec: ShotSpec, signal?: AbortSignal, opts: CodeShotOptions = {}): Promise<ShotResult> {
  const project = await services.store.get(spec.projectId);
  const projectDir = services.store.projectDir(spec.projectId);
  const images = shotImages(project, spec);
  // 风格：创意方向给的数字 > 上一版用的 > 现成风格换成数字；有品牌色时品牌色当主色（事实）
  const base = opts.style ?? opts.plan?.style ?? styleFromTheme(motionTheme(opts.plan?.theme ?? spec.style));
  const brand = spec.facts?.colors?.find((c) => /^#[0-9a-f]{6}$/i.test(c));
  const style: StyleSpec = brand ? { ...base, colors: { ...base.colors, main: brand.toUpperCase() } } : base;
  const brief = specBrief(spec, { style, images: Object.keys(images), mustRead: opts.mustRead, topic: opts.topic, direction: opts.direction, voice: opts.voice });
  const initialHtml = opts.plan?.html ?? (opts.plan?.template ? buildTemplateShot(opts.plan.template, opts.plan.params ?? {}, { size: brief.size, seconds: spec.seconds, fps: spec.fps, theme: opts.plan.theme ?? spec.style, brandColors: spec.facts?.colors }).html : undefined);
  const captions = opts.captions ?? false;
  const key = createHash("sha1").update(JSON.stringify({ v: 2, brief, images, initialHtml, captions, voice: opts.voice ?? null })).digest("hex").slice(0, 16);
  const dir = join(MOTION_DIR, "shots", key);

  let job = inflight.get(key);
  if (!job) {
    job = (async () => {
      if (!opts.force && existsSync(join(dir, "shot.mp4")) && existsSync(join(dir, "source.json"))) {
        const s = JSON.parse(await readFile(join(dir, "source.json"), "utf8")) as { sheet: string; known: Problem[] };
        return { sheet: s.sheet, known: s.known };
      }
      const r: CraftResult = await craftShot({
        brief, voiceOffset: opts.voice?.offset ?? 0, chars: opts.voice?.chars ?? [], fps: spec.fps, dir, images, initialHtml, captions,
        writer: opts.writer, reviewer: opts.reviewer, maxRounds: opts.maxRounds, usage: { projectDir, label: `代码动画：第 ${spec.index} 镜` }, signal,
        onProgress: (p, m) => opts.onProgress?.(p * 0.97, m),
      });
      await writeAtomic(join(dir, "source.json"), JSON.stringify({ sheet: r.sheet, phoneSheet: r.phoneSheet, known: r.known, plan: { html: r.html, style } satisfies CodePlan, spec, rounds: r.rounds.map((x) => ({ round: x.round, sees: x.sees, problems: x.problems })) }, null, 1));
      return { sheet: r.sheet, known: r.known };
    })().finally(() => inflight.delete(key));
    inflight.set(key, job);
  }
  const { sheet, known } = await job;

  opts.onProgress?.(0.98, "放进项目");
  const asset: Asset = {
    id: `ast_mo_${key.slice(0, 12)}`, kind: "video", name: `第${spec.index}镜·代码动画.mp4`, path: join(dir, "shot.mp4"),
    duration: Math.round(spec.seconds * 1e6), width: spec.width, height: spec.height, fps: spec.fps, hasAudio: false, role: "footage",
    tags: ["代码动画", `shot:${spec.storyboardId}/${spec.shotId}`],
  };
  // 渲染可能很久，项目在这期间可能被改过：现读
  if (!(await services.store.get(spec.projectId)).assets.some((a) => a.id === asset.id)) {
    await services.store.edit(spec.projectId, [{ type: "addAssets", assets: [asset] }], { author: opts.author ?? "system", label: `代码动画：第 ${spec.index} 镜` });
  }
  opts.onProgress?.(1, "完成");
  return { shotId: spec.shotId, assetId: asset.id, seconds: spec.seconds, review: { sheet, findings: toFindings(known) } };
}

/** 一个代码镜头素材的自查结果（小样图、修不好的问题）和它的做法（页面 + 风格数字，按新长度重渲时沿用） */
export async function shotReviewOf(asset: Pick<Asset, "path">): Promise<{ sheet: string; findings: ShotReview["findings"]; plan?: CodePlan } | null> {
  const dir = join(asset.path, "..");
  if (!inside(MOTION_DIR, asset.path) || !existsSync(join(dir, "source.json"))) return null;
  const s = JSON.parse(await readFile(join(dir, "source.json"), "utf8")) as { sheet: string; known: Problem[]; plan?: CodePlan };
  return { sheet: s.sheet, findings: toFindings(s.known ?? []), plan: s.plan };
}
