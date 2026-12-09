import { t } from "../../core/i18n/index.ts";
import { FORMATS_TASK } from "../../core/visuals/formats.ts";
import type { ChatMessage } from "./api.ts";

/** 逐步确认: one question, a plan to confirm, a sample to approve. 一镜到底: one prompt, the AI decides and finishes (the server still marks such a message ［自由探索］, src/server/agent-prompt.ts). */
export type ChatFlow = "guided" | "auto";
/** Where 一镜到底 looks for its approach when no style is named: the open web (the app always asks for "web"). */
export type ExploreSource = "styles" | "web";
/** 开放: the AI's shell may use the network and install tools in its own folder; 受限: offline. Your files stay read-only either way. */
export type ChatAccess = "open" | "limited";

const KEY = "aicut-flow";

const read = (key: string): string | null => {
  try { return localStorage.getItem(key); } catch { return null; }
};
const write = (key: string, value: string): void => {
  try { localStorage.setItem(key, value); } catch { /* private window: the choice still holds for this session */ }
};


/** The flow this project's chat was last used with, or null (then the editor's default from the settings applies). */
export function projectFlow(projectId: string): ChatFlow | null {
  const v = read(`${KEY}:${projectId}`);
  return v === "auto" || v === "guided" ? v : null;
}

export const saveFlow = (projectId: string, flow: ChatFlow): void => write(`${KEY}:${projectId}`, flow);

/** The editor's default for projects that have not picked a flow yet (Settings › 工作台 › 剪辑台). */
export const defaultFlow = (s: { workbenches?: Record<string, Record<string, unknown>> } | null | undefined): ChatFlow =>
  s?.workbenches?.editor?.defaultFlow === "auto" ? "auto" : "guided";

/** Settings changed in the dialog: open editors pick up the permission level and defaults. */
export const SETTINGS_EVENT = "aicut:settings";

// the AI stops at 自检: exporting is the user's click
export const AUTO_STEPS = [t("editor.chat.autoStep.survey"), t("editor.chat.autoStep.research"), t("editor.chat.autoStep.plan"), t("editor.chat.autoStep.try"), t("editor.chat.autoStep.build"), t("editor.chat.autoStep.check")] as const;

// tool names as the chat shows them (src/server/agent.ts TOOL_LABEL)
const READ = new Set(["读取项目", "读取文字稿", "查看你选中的内容", "读取场景风格", "查看风格库", "读取字幕", "查看画面", "查看项目"]);
const RESEARCH = new Set(["联网搜索", "读取网页", "读取文件", "查找文件", "搜索文件内容", "运行命令", "查看文件"]);
const PLAN = new Set(["设置场景风格", "调整画布", "整理方案", "设置字幕模板"]);
const BUILD = new Set(["修改时间线", "生成动态图形", "生成声音", "AI 配音", "添加音频", "口播精修", "按文字删减", "标记重点词", "调整字幕重点", "导入素材", "搜索音乐音效", "写入译文"]);

/**
 * Where a 一镜到底 turn is, from the tools it has used so far (1-based index into AUTO_STEPS; 0 = not a 一镜到底 turn).
 * Edits before the first sample build the experiments; after a sample they build the full video, and another
 * sample means it went back to compare versions. Looking at the video once the full version is being built is the
 * self-check (fixes found there keep it at 自检).
 */
export function autoStage(chat: readonly ChatMessage[]): { stage: number; finished: boolean } {
  const reply = [...chat].reverse().find((m) => m.role !== "user");
  if (!reply || reply.flow !== "auto") return { stage: 0, finished: false };
  let stage = 1;
  let sampled = false;
  for (const t of reply.tools ?? []) {
    if (t.status === "error") continue;
    if (t.name === "查看画面" && stage >= 5) stage = 6;
    else if (READ.has(t.name)) stage = Math.max(stage, 1);
    else if (RESEARCH.has(t.name)) stage = Math.max(stage, 2);
    else if (PLAN.has(t.name)) stage = Math.max(stage, 3);
    else if (t.name === "出样片") { stage = 4; sampled = true; }
    else if (BUILD.has(t.name)) stage = Math.max(stage, sampled ? 5 : 4);
  }
  return { stage, finished: !reply.pending };
}

/** First requests for an empty chat in 一镜到底. */
export const AUTO_STARTERS = [t("editor.chat.starter.auto1"), t("editor.chat.starter.auto2"), t("editor.chat.starter.auto3")];

/** Jobs the user cares about (exports, graphics, voice…), not quiet housekeeping like thumbnails. */
export function busyJobs<J extends { status: string; quiet?: boolean }>(jobs: Record<string, J>): J[] {
  return Object.values(jobs).filter((j) => j.status === "running" && !j.quiet);
}

/** an export: one video, a 剪映 draft, or every size of the edit (visuals.formats, 2026-11-13) — 导出中 in the top bar */
export const isExportJob = (j: { kind: string }): boolean => j.kind === "render" || j.kind === "jianying-export" || j.kind === FORMATS_TASK;

/** What decides where a job shows: the export cards open in this window, the chat panel, an AI turn under way. */
export interface JobView {
  cards: readonly string[];
  chatOpen: boolean;
  turnRunning: boolean;
}

export interface JobPlaces<J> {
  /** on the AI's status line: what it is waiting on */
  turn: J | null;
  /** under 「后台同时在做」 */
  chat: J[];
  /** in the top bar */
  chip: J[];
}

/**
 * Where each running job shows, so the same work is said once. An export has its card, and the top bar
 * when that is folded: the chip is how the card comes back. The rest belong to the chat while it is open, on the status
 * line when the AI is waiting on them. Quiet work and everything with the chat folded is left for the top bar.
 */
export function jobPlaces<J extends { id: string; kind: string; status: string; quiet?: boolean; awaited?: boolean }>(jobs: Record<string, J>, view: JobView): JobPlaces<J> {
  const running = Object.values(jobs).filter((j) => j.status === "running" && !view.cards.includes(j.id));
  const inChip = (j: J) => isExportJob(j) || Boolean(j.quiet) || !view.chatOpen;
  const inChat = running.filter((j) => !inChip(j));
  const turn = view.turnRunning ? inChat.find((j) => j.awaited) ?? null : null;
  return { turn, chat: inChat.filter((j) => j !== turn), chip: running.filter(inChip) };
}

/** "3 分 12 秒" / "48 秒" */
export function spent(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 60 ? t("editor.chat.spent.min", { m: Math.floor(s / 60), s: s % 60 }) : t("editor.chat.spent.sec", { s });
}

/** A step shorter than this needs no notice. */
const STEP_NOTICE_MS = 30_000;

/** Under the status line while one step takes long, so a quiet chat does not read as stuck: how long, and doing what. */
export function stepNote(tool: { at?: string; summary?: string } | undefined, now: number): string | null {
  if (!tool?.at) return null;
  const took = now - Date.parse(tool.at);
  if (took < STEP_NOTICE_MS) return null;
  return t("editor.chat.stepNote", { time: spent(took), summary: tool.summary ?? "" });
}
