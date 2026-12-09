/**
 * The workbenches that share this app and backend. The editor (剪辑台) is the hands-on timeline; the others are
 * result-first tools that create ordinary projects, so any result can be opened in the editor to refine.
 *
 * Two kinds:
 * - part of the editor, always there: 剪辑台 itself and 分镜 (a view of the editor; its code still lives in
 *   src/workbenches/storyboard/ until it moves to the editor's side);
 * - pluggable modules: each folder under src/workbenches/ with a manifest.ts (see define.ts), listed in the generated
 *   installed.ts. A build without one of them simply does not have it.
 */

import type { AccentId } from "../web/ui/accent.ts";
import type { OpenWith, WorkbenchIcon, WorkbenchManifest } from "./define.ts";
import { INSTALLED } from "./installed.ts";

/** A workbench's id: "editor", "storyboard", or an installed module's folder name. */
export type WorkbenchId = string;

export interface WorkbenchInfo {
  id: WorkbenchId;
  name: string;
  /** one line under the name */
  tagline: string;
  /** shown on hover / in the launcher card */
  description: string;
  /** who it is for */
  audience: string;
  /** default 主题色 preset (src/web/ui/accent.ts); the user may change it in 设置 › 外观. The only place a workbench's colour is set. */
  color: AccentId;
  status: "ready" | "beta" | "building";
  /** a pluggable module (a card on the home page); false for the editor and its views */
  module: boolean;
  icon?: WorkbenchIcon;
  order: number;
  open: OpenWith;
  /** for the AI: how to open it (see WorkbenchManifest.ai) */
  ai?: string;
}

const EDITOR_PARTS: WorkbenchInfo[] = [
  { id: "editor", name: "剪辑台", tagline: "对话 + 模板，比剪映更顺手", description: "文稿式剪辑、AI 对话改片、字幕模板、配乐音效、动态图形，导出成片或剪映草稿。", audience: "会剪辑、想更快出片的人", color: "tangerine", status: "ready", module: false, order: 0, open: "project", ai: "takes projectId" },
  { id: "storyboard", name: "分镜台", tagline: "一个想法，做成完整视频", description: "先写脚本、再定分镜，每一步确认后再做：知识讲解用代码动画，写实画面用 AI 生图生视频，人物和场景前后一致，配音、字幕一起合成。", audience: "做知识科普、讲解和剧情短片的人", color: "tangerine", status: "beta", module: false, order: 90, open: "session", ai: "takes sessionId to reopen a session" },
];

const fromManifest = (m: WorkbenchManifest): WorkbenchInfo => ({
  id: m.id, name: m.name, tagline: m.tagline, description: m.description, audience: m.audience, color: m.color, status: m.status,
  module: true, icon: m.icon, order: m.order, open: m.open, ...(m.ai ? { ai: m.ai } : {}),
});

const modules = INSTALLED.map(fromManifest);

/** the editor first, then the installed modules by `order`, then the editor's other views */
export const WORKBENCHES: readonly WorkbenchInfo[] = [EDITOR_PARTS[0]!, ...modules.sort((a, b) => a.order - b.order), ...EDITOR_PARTS.slice(1)];

/** the pluggable ones installed in this build, in order (the home page's cards) */
export const MODULES: readonly WorkbenchInfo[] = WORKBENCHES.filter((w) => w.module);

export const workbenchById = (id: string | null | undefined): WorkbenchInfo | undefined => WORKBENCHES.find((w) => w.id === id);
