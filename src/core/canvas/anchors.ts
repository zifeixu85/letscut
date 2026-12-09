import { z } from "zod";
import { Anchor } from "../storyboard/model.ts";
import type { AnchorUse } from "./model.ts";

/**
 * 资产（界面上叫「资产」，代码里叫锚点，因为 Project.assets 已经是素材）：人物、场景、物品、风格、品牌。
 * 本片资产存在 project.anchors（2026-11-11 起，从 project.storyboard.anchors 搬上来，没有分镜的项目也能用）。
 * 资产每改一次外观 rev 加 1；用过它的生成记下当时的 rev，后来变大了就标「资产改过」，不自动重做。
 */

export const ProjectAnchor = Anchor.extend({
  rev: z.number().int().positive().default(1),
  /** 钉住的：这个项目每次生成都自动带上 */
  pinned: z.boolean().optional(),
  /** 从「我的资产」拿来的：那一条的 id 和拿来时的版本（我的资产后来改了，这里提示有新版，不自动跟着变） */
  mine: z.object({ id: z.string(), rev: z.number().int().positive() }).optional(),
});
export type ProjectAnchor = z.infer<typeof ProjectAnchor>;
export type ProjectAnchorInput = z.input<typeof ProjectAnchor>;

/** 资产库里的五个文件夹（照 TapNow 的 Library） */
export const FOLDERS = ["人物", "场景", "物品", "风格", "品牌"] as const;
export type Folder = (typeof FOLDERS)[number];
/** a folder's key in the interface's word list (canvas.folder.*): the folder names themselves are data */
export const FOLDER_KEY: Readonly<Record<Folder, "person" | "scene" | "object" | "style" | "brand">> = { 人物: "person", 场景: "scene", 物品: "object", 风格: "style", 品牌: "brand" };

const FOLDER_OF: ReadonlyArray<readonly [Folder, readonly string[]]> = [
  ["人物", ["人物", "角色", "主持人", "人"]],
  ["场景", ["场景", "地点", "空间", "背景"]],
  ["风格", ["风格", "画风", "配色", "字体", "色调", "质感"]],
  ["品牌", ["品牌", "logo", "标志"]],
];

/** 种类是一个自由的词，归到哪个文件夹：品牌事实来的（id 以 brand: 开头）进品牌，认不出的进物品 */
export function folderOf(a: Pick<ProjectAnchor, "id" | "kind">): Folder {
  if (a.id.startsWith("brand:")) return "品牌";
  const kind = a.kind.trim().toLowerCase();
  for (const [folder, words] of FOLDER_OF) if (words.some((w) => kind.includes(w))) return folder;
  return "物品";
}

/**
 * 读本片资产：有 project.anchors 就用它；还没有（11-11 以前的项目）就从分镜里的锚点搬过来，rev 都是 1。
 * 坏掉的一条各自丢掉。
 */
export function readAnchors(project: { anchors?: unknown; storyboard?: Readonly<Record<string, unknown>> }): ProjectAnchor[] {
  const raw = Array.isArray(project.anchors) ? project.anchors : Array.isArray(project.storyboard?.anchors) ? project.storyboard.anchors : [];
  const out: ProjectAnchor[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    const parsed = ProjectAnchor.safeParse(value);
    if (parsed.success && !seen.has(parsed.data.id)) {
      seen.add(parsed.data.id);
      out.push(parsed.data);
    }
  }
  return out;
}

/** 这几样变了才算「外观改了」，rev 加 1；改名字、钉不钉不算 */
const LOOK_KEYS = ["kind", "look", "refAssetIds", "photos", "state", "stateOf"] as const;

/** 改一个资产，返回新的列表；没有这个 id 就原样返回 */
export function updateAnchor(list: readonly ProjectAnchor[], id: string, patch: Partial<Omit<ProjectAnchor, "id" | "rev">>): ProjectAnchor[] {
  return list.map((a) => {
    if (a.id !== id) return a;
    const next = { ...a, ...patch };
    const changed = LOOK_KEYS.some((k) => JSON.stringify(a[k]) !== JSON.stringify(next[k]));
    return { ...next, rev: changed ? a.rev + 1 : a.rev };
  });
}

/** 这次生成用了哪些资产：钉住的总带上，再加上点名的（参考栏里的、@ 的），记下当时的 rev */
export function anchorUses(list: readonly ProjectAnchor[], named: readonly string[]): AnchorUse[] {
  const want = new Set(named);
  return list.filter((a) => a.pinned || want.has(a.id)).map((a) => ({ id: a.id, rev: a.rev }));
}

/** 做好以后改过的资产（rev 变大了，或者删掉了）：有就在卡角标「资产改过」 */
export function changedSince(list: readonly ProjectAnchor[], used: readonly AnchorUse[]): ProjectAnchor["id"][] {
  const now = new Map(list.map((a) => [a.id, a.rev]));
  return used.filter((u) => (now.get(u.id) ?? Number.POSITIVE_INFINITY) > u.rev).map((u) => u.id);
}

/** 「我的资产」：跨项目用的人物、场景、物品、风格。图片是复制在 DATA_ROOT/anchors/files 里的（不依赖哪个项目） */
export const MyAsset = z.object({
  id: z.string().min(1).max(40),
  kind: z.string().min(1).max(12),
  name: z.string().min(1).max(40),
  look: z.string().max(400).default(""),
  /** 复制保存的图片（绝对路径），最要紧的在前 */
  files: z.array(z.string()).max(12).default([]),
  state: z.string().max(40).optional(),
  stateOf: z.string().optional(),
  rev: z.number().int().positive().default(1),
  at: z.string(),
});
export type MyAsset = z.infer<typeof MyAsset>;
