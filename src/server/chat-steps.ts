import { chatToolId, visibleChatStep, type ChatChange, type ChatStep, type ChatStepMark } from "../core/chat-steps.ts";
import { US } from "../core/model.ts";
import type { StoreEvent, TransactionInfo } from "./store.ts";
import { TOOLS } from "./tools.ts";
import { toolCost, type UsageEntry } from "./usage.ts";
export { finishChatSteps } from "../core/chat-steps.ts";

type Cost = Omit<UsageEntry, "at">;
type Fields = Record<string, unknown>;
const record = (value: unknown): Fields | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Fields : undefined;
const string = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

function jsonRecord(text: string | undefined): Fields | undefined {
  if (!text || text.length > 64_000) return;
  try { return record(JSON.parse(text)); } catch { return undefined; }
}

/** Short names already used in stored replies. The browser localizes known actions by ID. */
const TOOL_LABEL: Record<string, string> = {
  get_project: "读取项目", get_transcript: "读取文字稿", edit_timeline: "修改时间线", cut_transcript: "按文字删减",
  offer_choices: "给出选项", create_audio: "生成声音", create_voiceover: "AI 配音", clean_speech: "口播精修", search_library: "搜索音乐音效", add_audio: "添加音频", import_media: "导入素材", transcribe: "识别文字", undo: "撤销",
  render_video: "导出视频", export_jianying: "导出剪映草稿", import_jianying_draft: "导入剪映草稿", list_jianying_drafts: "查看剪映草稿", get_history: "查看修改记录",
  create_project: "新建项目", open_editor: "打开编辑器", list_projects: "查看项目",
  look_at_video: "查看画面", create_motion_graphic: "生成动态图形", get_captions: "读取字幕", set_caption_template: "设置字幕模板",
  set_caption_translations: "写入译文", set_caption_keywords: "标记重点词",
  list_scenes: "查看风格库", get_scene: "读取场景风格", set_scene: "设置场景风格", set_canvas: "调整画布", confirm_plan: "整理方案",
  make_sample: "出样片", set_caption_emphasis: "调整字幕重点",
};

const CLAUDE_LABEL: Record<string, string> = {
  Read: "读取文件", Glob: "查找文件", Grep: "搜索文件内容", Bash: "运行命令", WebSearch: "联网搜索", WebFetch: "读取网页",
};
const registeredLabel = (id: string) => TOOL_LABEL[id] ?? TOOLS.find((tool) => tool.name === id)?.title ?? id;

function micros(sec: unknown): number | undefined {
  if (typeof sec !== "number" || sec < 0) return;
  const us = Math.round(sec * US);
  if (Number.isSafeInteger(us)) return us;
}

function points(values: unknown[]): ChatStepMark[] {
  const unique = new Set(values.map(micros));
  unique.delete(undefined);
  return [...unique].flatMap((startUs) => startUs === undefined ? [] : [{ startUs }]);
}

function timelineMarks(toolId: string | undefined, data: Fields | undefined, fromResult: boolean): ChatStepMark[] | undefined {
  if (!data) return;
  if (toolId === "look_at_video" || toolId === "look_at_format") {
    return fromResult
      ? Array.isArray(data.frames) ? points(data.frames.map((frame) => record(frame)?.time)) : undefined
      : points(list(data.times));
  }
  if (toolId === "review_sheet" && fromResult && Array.isArray(data.tiles)) return points(data.tiles.map((tile) => record(tile)?.at));
  if (toolId === "make_sample") {
    const startUs = micros(data.start ?? (fromResult ? undefined : 0));
    const lengthUs = micros(data.seconds ?? (fromResult ? undefined : 8));
    if (startUs === undefined || lengthUs === undefined || !lengthUs) return;
    const endUs = startUs + lengthUs;
    if (Number.isSafeInteger(endUs)) return [{ startUs, endUs }];
  }
}

function timelineProject(toolId: string, args: Fields | undefined): string | undefined {
  if (toolId === "review_sheet" && args?.file !== undefined) return;
  return string(args?.projectId);
}

function setStep(steps: ChatStep[], step: ChatStep): void {
  if (!visibleChatStep(step)) return;
  const previous = steps.find((entry) => entry.id === step.id);
  if (!previous) steps.push(step);
  else if (previous.status === "running") Object.assign(previous, step, { at: previous.at });
}

function resultText(content: unknown, separator = ""): string {
  if (typeof content === "string") return content;
  return list(content).flatMap((entry) => string(record(entry)?.text) ?? []).join(separator);
}

export function toolErrorText(content: unknown): string {
  return resultText(content, " ").replace(/<\/?tool_use_error>/g, "").replace(/\s+/g, " ").trim().slice(0, 160) || "工具出错";
}

function mcpStep(id: string, toolId: string, args: Fields | undefined, at: string): ChatStep {
  const step: ChatStep = { id, toolId, at, name: registeredLabel(toolId), status: "running" };
  const projectId = timelineProject(toolId, args);
  if (projectId) {
    step.projectId = projectId;
    step.marks = timelineMarks(toolId, args, false);
  }
  return step;
}

function completeStep(step: ChatStep, isError: boolean, text: string): void {
  step.status = isError ? "error" : "done";
  if (isError) step.summary = toolErrorText(text);
  else if (step.projectId) step.marks = timelineMarks(step.toolId, jsonRecord(text), true) ?? step.marks;
}

function codexMcpStep(steps: ChatStep[], item: Fields, id: string, completed: boolean, at: string): Cost | null {
  const previous = steps.find((step) => step.id === id);
  if (previous && previous.status !== "running") return null;
  const tool = string(item.tool);
  const toolId = tool && chatToolId(tool);
  if (!toolId) return null;
  const args = record(item.arguments) ?? jsonRecord(string(item.arguments));
  const ours = item.server === "aicut" || (item.server === undefined && toolId !== tool);
  const step = mcpStep(id, toolId, ours ? args : undefined, at);
  if (previous?.projectId && args?.projectId === undefined && args?.file === undefined) {
    step.projectId = previous.projectId;
    step.marks = previous.marks;
  }
  const result = record(item.result);
  const isError = item.status === "failed" || Boolean(item.error) || result?.isError === true;
  const text = resultText(result?.content);
  if (completed) completeStep(step, isError, string(record(item.error)?.message) ?? text);
  setStep(steps, step);
  return completed && !isError ? toolCost(toolId, text) : null;
}

export function applyCodexStepEvent(steps: ChatStep[], ev: Fields, at: string): Cost | null {
  const item = record(ev.item);
  const id = string(item?.id);
  if (!item || !id) return null;
  const completed = ev.type === "item.completed";
  if (item.type === "mcp_tool_call") return codexMcpStep(steps, item, id, completed, at);
  const status = completed ? "done" : "running";
  if (item.type === "web_search") {
    const action = record(item.action);
    const name = action?.type === "open_page" || action?.type === "find_in_page" ? "读取网页" : "联网搜索";
    const summary = string(action?.url) || string(action?.query) || string(item.query);
    setStep(steps, { id, name, status, at, ...(summary ? { summary } : {}) });
  } else if (item.type === "command_execution") {
    const summary = string(item.command);
    setStep(steps, { id, name: "运行命令", status, at, ...(summary ? { summary } : {}) });
  }
  return null;
}

function claudeStart(steps: ChatStep[], part: Fields, at: string): void {
  const id = string(part.id);
  const name = string(part.name);
  if (part.type !== "tool_use" || !id || !name || steps.some((step) => step.id === id)) return;
  const input = record(part.input);
  if (name.startsWith("mcp__aicut__")) {
    setStep(steps, mcpStep(id, chatToolId(name), input, at));
    return;
  }
  const label = CLAUDE_LABEL[name];
  if (!label) return;
  const summary = name === "WebSearch" || name === "WebFetch" ? string(input?.query) ?? string(input?.url)
    : string(input?.[name === "Read" ? "file_path" : name === "Bash" ? "description" : "pattern"])?.slice(0, 120)
      ?? (name === "Bash" ? string(input?.command)?.slice(0, 120) : undefined);
  setStep(steps, { id, name: label, status: "running", at, summary });
}

export function applyClaudeStepEvent(steps: ChatStep[], ev: Fields, at: string): Cost[] {
  const costs: Cost[] = [];
  if (ev.type !== "assistant" && ev.type !== "user") return costs;
  for (const raw of list(record(ev.message)?.content)) {
    const part = record(raw);
    if (!part) continue;
    if (ev.type === "assistant") claudeStart(steps, part, at);
    else if (part.type === "tool_result") {
      const step = steps.find((entry) => entry.id === part.tool_use_id);
      if (!step || step.status !== "running") continue;
      const failed = part.is_error === true;
      const text = resultText(part.content, failed ? " " : "");
      completeStep(step, failed, text);
      if (!failed && step.toolId) {
        const cost = toolCost(step.toolId, text);
        if (cost) costs.push(cost);
      }
    }
  }
  return costs;
}

export function chatChange(tx: TransactionInfo, kind: StoreEvent["reason"] = "edit"): ChatChange {
  return { label: tx.label, summary: tx.diff.summary, before: tx.diff.durationBefore, after: tx.diff.durationAfter, ...(kind === "edit" && tx.reason ? { reason: tx.reason } : {}) };
}
