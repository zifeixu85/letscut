import { z } from "zod";
import { CanvasKind, GEN_ASPECTS, genCardSize, refProblem, type CanvasItem, type ProjectCanvas } from "../../core/canvas/model.ts";
import type { Project } from "../../core/model.ts";
import { readAnchors, type ProjectAnchor } from "../../core/canvas/anchors.ts";

/**
 * 画布上点加号、在生成栏里点发送：生成什么、用哪几张当参考、说了什么、出几个。
 * 图片、视频花积分，带上按钮上的价钱（expectTotal），价钱变了就不做；代码视频、文本只花 token，点了就开始。
 */

export const ASPECTS = GEN_ASPECTS;

export const CanvasGenAsk = z.object({
  kind: CanvasKind.exclude(["audio"]),
  /** 参考：画布上的卡片 id（选中的、框选的） */
  refs: z.array(z.string()).max(16).default([]),
  /** 点名的本片资产（从资产库拖进参考栏、@ 的）；钉住的不用写，每次自动带上 */
  anchors: z.array(z.string()).max(16).default([]),
  prompt: z.string().trim().min(1, "说一句要什么").max(2000),
  count: z.union([z.literal(1), z.literal(2)]).default(1),
  /** 图片、视频的模型；不给用账号的默认 */
  model: z.string().max(80).optional(),
  aspect: z.enum(ASPECTS).default("16:9"),
  /** 视频、代码视频多长（秒） */
  seconds: z.number().int().min(2).max(15).default(6),
  /** 没有参考时新卡放在哪（画布坐标）：在空白处双击、右键新建时点的那个位置 */
  at: z.object({ x: z.number().finite(), y: z.number().finite() }).optional(),
  /** 从哪张占位卡发出去的（卡片 id）：服务端拿这张卡来用，先校对它记的和这次发的一致 */
  draft: z.string().max(40).optional(),
  /** 花积分的：按钮上写的总价 */
  expectTotal: z.number().nonnegative().optional(),
});
export type CanvasGenAsk = z.infer<typeof CanvasGenAsk>;
export type CanvasGenAskInput = z.input<typeof CanvasGenAsk>;

export const isPaid = (kind: CanvasGenAsk["kind"]): boolean => kind === "image" || kind === "video";

/**
 * 参考里真用得上的：图片素材 id（画面）和文本卡的字；用不上的（refProblem，比如视频当图片参考）不算，
 * 生成栏上同样灰掉、写原因，计数只算用得上的。图片素材已经从项目里删了的也不算。
 */
export function refsOf(canvas: ProjectCanvas, project: Pick<Project, "assets">, ids: readonly string[], kind: CanvasGenAsk["kind"]): { images: string[]; texts: string[]; cards: CanvasItem[] } {
  const cards = ids.map((id) => canvas.items[id]).filter((c): c is CanvasItem => !!c && refProblem(kind, c) === null)
    .filter((c) => c.kind !== "image" || project.assets.some((a) => a.id === c.media && a.kind === "image"));
  const images = cards.filter((c) => c.kind === "image").map((c) => c.media!);
  const texts = cards.filter((c) => c.kind === "text").map((c) => c.text!.trim());
  return { images: [...new Set(images)], texts, cards };
}

/**
 * 这次生成带上的资产：钉住的总带上，加上点名的。图片资产的参考图并进参考（排在卡片后面），
 * 每条资产的名字和要保持一样的地方写进要求里（配色、画风这类没有图的，只靠这句话）。
 */
export function assetsOf(project: Project, named: readonly string[]): { list: ProjectAnchor[]; used: ProjectAnchor[]; images: string[]; words: string } {
  const list = readAnchors(project);
  const want = new Set(named);
  const used = list.filter((a) => a.pinned || want.has(a.id));
  const images = used.flatMap((a) => a.refAssetIds.slice(0, 2)).filter((id) => project.assets.some((x) => x.id === id && x.kind === "image"));
  const words = used.map((a) => `「${a.name}」（${a.kind}）${a.look ? `：${a.look}` : ""}`).join("；");
  return { list, used, images: [...new Set(images)], words };
}

/** 新卡多大（占位卡同一个大小，见 core/canvas/model.ts genCardSize） */
export const cardSize = (kind: CanvasGenAsk["kind"], aspect: CanvasGenAsk["aspect"]): { w: number; h: number } => genCardSize(kind, aspect);

/** 代码视频的画面大小 */
export function frameSize(aspect: CanvasGenAsk["aspect"]): { width: number; height: number } {
  if (aspect === "9:16") return { width: 1080, height: 1920 };
  if (aspect === "1:1") return { width: 1080, height: 1080 };
  return { width: 1920, height: 1080 };
}

/** 撤销记录里这一步叫什么；花了积分的写上批准时的总价（撤销不退积分，在修改记录里一眼看得到） */
export const stepLabel = (ask: Pick<CanvasGenAsk, "kind" | "count">, credits?: number | null): string =>
  `画布：生成${{ image: "图片", video: "视频", code: "代码视频", text: "文本" }[ask.kind]}${ask.count > 1 ? ` ${ask.count} 个` : ""}${credits ? ` · 花了 ${credits} 积分` : ""}`;

/** 从撤销记录的名字里读回花了多少积分（画布撤销到这一步时提示一次） */
export function spentIn(label: string): number | null {
  const m = /^画布：.*· 花了 ([\d.]+) 积分$/.exec(label);
  return m ? Number(m[1]) : null;
}
