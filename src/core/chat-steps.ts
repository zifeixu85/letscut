export interface ChatStepMark { startUs: number; endUs?: number }

export interface ChatStep {
  id: string;
  name: string;
  status: "running" | "done" | "error";
  summary?: string;
  at?: string;
  toolId?: string;
  projectId?: string;
  marks?: ChatStepMark[];
}

export interface ChatChange { label: string; summary: string; before?: number; after?: number; reason?: string }

export const chatToolId = (name: string): string => name.replace(/^mcp__aicut__/, "").replace(/^aicut\./, "");

const INTERNAL_TOOLS = new Set(["set_conversation_title", "get_editor_state", "locate_files", "ToolSearch"]);
const INTERNAL_LABELS = new Set(["命名对话", "查看你选中的内容", "读取编辑器状态", "定位文件"]);

export function visibleChatStep(step: ChatStep): boolean {
  if (step.toolId) return !INTERNAL_TOOLS.has(step.toolId);
  return !INTERNAL_LABELS.has(step.name) && !INTERNAL_TOOLS.has(chatToolId(step.name));
}

export function finishChatSteps(steps: ChatStep[] | undefined, status: "done" | "error"): void {
  for (const step of steps ?? []) if (step.status === "running") step.status = status;
}

export function chatStepMarks(step: ChatStep | undefined, projectId: string, durationUs: number): ChatStepMark[] {
  if (!step || step.projectId !== projectId || durationUs <= 0) return [];
  return (step.marks ?? []).filter(({ startUs, endUs }) =>
    Number.isSafeInteger(startUs) && startUs >= 0 && startUs <= durationUs &&
    (endUs === undefined || (Number.isSafeInteger(endUs) && endUs > startUs && endUs <= durationUs)));
}
