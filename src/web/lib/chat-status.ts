import { visibleChatStep, type ChatStep } from "../../core/chat-steps.ts";
import { t, tIn } from "../../core/i18n/index.ts";
import { chosenAnswer } from "../storyboard/chat-answer.ts";
import { taskWords } from "../ui/tasks.ts";
import type { ChatMessage, Job } from "./api.ts";

const QUIET_MS = 60_000;
const ACTIVE_PREFIX = tIn("zh", "editor.chat.working.doing", { what: "", pct: "" });

export function chatWorkingLabel(text: string, tool: string | undefined, job: Job | null): string {
  const message = taskWords(job?.message, job?.messageMsg);
  const hasAction = job?.message?.startsWith(ACTIVE_PREFIX) || message?.startsWith(ACTIVE_PREFIX);
  const told = hasAction ? message : undefined;
  const pct = job && job.progress > 0.005 && !/\d/.test(told ?? "") ? ` ${Math.round(job.progress * 100)}%` : "";
  if (told) return `${told}${pct}`;
  const what = taskWords(job?.label, job?.labelMsg) ?? tool;
  if (what) return t("editor.chat.working.doing", { what, pct });
  return text ? t("editor.chat.working.continuing") : t("editor.chat.working.thinking");
}

export function chatWorkingTime(turnAt: string, toolAt: string | undefined, progressAt: number, now: number) {
  const actionStart = toolAt ? Date.parse(toolAt) : NaN;
  const started = Number.isFinite(actionStart) ? actionStart : Date.parse(turnAt);
  return { seconds: Number.isFinite(started) ? Math.max(0, Math.floor((now - started) / 1000)) : 0, quiet: now - progressAt >= QUIET_MS };
}

export function waitingForChatCard(m: ChatMessage, live: boolean, storyboard?: unknown): boolean {
  if (!live || m.pending || m.role !== "assistant") return false;
  if (m.sample) return m.flow !== "auto" && m.sample.status === "ready";
  if (m.plan) return m.flow !== "auto";
  return Boolean(m.choices && chosenAnswer(storyboard, m.choices.options.map((o) => o.label)) === undefined);
}

export function runningChatStep(steps: readonly ChatStep[]): ChatStep | undefined {
  return steps.findLast((step) => step.status === "running" && visibleChatStep(step));
}

export function stepLabel(step: ChatStep): string {
  switch (step.toolId) {
    case "look_at_video": return t("editor.chat.tools.look");
    case "look_at_format": return t("editor.chat.tools.lookFormat");
    case "review_sheet": return t("editor.chat.tools.reviewSheet");
    case "make_sample": return t("editor.chat.tools.makeSample");
    case "render_video": return t("editor.chat.tools.renderVideo");
    default: return step.name;
  }
}

/** Repeated CLI snapshots and jobs with the same reported progress do not reset the quiet timer. */
export function chatActivityKey(m: ChatMessage, job: Job | null): string {
  const steps = m.tools?.filter(visibleChatStep).map(({ id, status, marks }) => [id, status, marks]);
  return JSON.stringify([m.id, m.text, steps, m.changes?.length, m.choices, m.plan, m.sample,
    job && [job.id, job.progress, job.message, job.messageMsg]]);
}
