import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { chatStepMarks, visibleChatStep, type ChatStep } from "../src/core/chat-steps.ts";
import { applyClaudeStepEvent, applyCodexStepEvent, chatChange, finishChatSteps } from "../src/server/chat-steps.ts";
import { ProjectStore, type TransactionInfo } from "../src/server/store.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { callTool } from "../src/server/tools.ts";
import { chatWorkingLabel, chatWorkingTime, waitingForChatCard } from "../src/web/lib/chat-status.ts";
import type { ChatMessage, Job } from "../src/web/lib/api.ts";

const at = "2026-12-01T09:00:00.000Z";
const projectId = "prj_here";
const textResult = (value: unknown) => ({ type: "text", text: JSON.stringify(value) });

function codex(type: string, tool: string, args: unknown, result?: unknown) {
  return { type, item: { id: "item_1", type: "mcp_tool_call", server: "aicut", tool, arguments: args, result } };
}

function claude(type: "user" | "assistant", ...content: unknown[]) {
  return { type, message: { content } };
}

describe("chat tool steps", () => {
  it("uses Codex timeline seconds at start and actual frame positions on completion, without restarting the clock", () => {
    const steps: ChatStep[] = [];
    const args = { projectId, times: [0, 12.125, 12.125, -1, Infinity, "12", 1e30] };
    applyCodexStepEvent(steps, codex("item.started", "look_at_video", args), at);
    expect(steps).toMatchObject([{ toolId: "look_at_video", projectId, status: "running", at, marks: [{ startUs: 0 }, { startUs: 12_125_000 }] }]);
    const result = { content: [textResult({ frames: [{ time: 2 }, { time: 8.2 }] })] };
    applyCodexStepEvent(steps, codex("item.completed", "look_at_video", undefined, result), "2026-12-01T09:00:02.000Z");
    expect(steps).toMatchObject([{ status: "done", at, marks: [{ startUs: 2_000_000 }, { startUs: 8_200_000 }] }]);
  });

  it("reads Claude tool inputs and results, including the corrected sample range and a failed call", () => {
    const steps: ChatStep[] = [];
    applyClaudeStepEvent(steps, claude("assistant",
      { type: "tool_use", id: "sample", name: "mcp__aicut__make_sample", input: { projectId, start: 12, seconds: 8 } },
      { type: "tool_use", id: "view", name: "mcp__aicut__look_at_format", input: { projectId, times: [4] } }), at);
    expect(steps[0]?.marks).toEqual([{ startUs: 12_000_000, endUs: 20_000_000 }]);
    applyClaudeStepEvent(steps, claude("user",
      { type: "tool_result", tool_use_id: "sample", content: [textResult({ start: 10, seconds: 2 })] },
      { type: "tool_result", tool_use_id: "view", is_error: true, content: "<tool_use_error>  Render failed  </tool_use_error>" }), at);
    expect(steps).toMatchObject([
      { status: "done", marks: [{ startUs: 10_000_000, endUs: 12_000_000 }] },
      { status: "error", summary: "Render failed" },
    ]);
  });

  it("keeps a failed Codex tool visible with its error message", () => {
    const steps: ChatStep[] = [];
    applyCodexStepEvent(steps, codex("item.started", "look_at_video", { projectId }), at);
    const event = codex("item.completed", "look_at_video", {}, { isError: true, content: [{ type: "text", text: "Render failed" }] });
    applyCodexStepEvent(steps, event, at);
    expect(steps).toMatchObject([{ status: "error", summary: "Render failed", projectId }]);
  });

  it("hides internal steps even in older chats and retains named older editing steps", () => {
    const steps: ChatStep[] = [];
    applyCodexStepEvent(steps, codex("item.started", "set_conversation_title", {}), at);
    applyClaudeStepEvent(steps, claude("assistant",
      { type: "tool_use", id: "search", name: "ToolSearch" },
      { type: "tool_use", id: "edit", name: "mcp__aicut__edit_timeline", input: { projectId } }), at);
    expect(steps.filter(visibleChatStep).map((step) => step.id)).toEqual(["edit"]);
    expect(visibleChatStep({ id: "old", name: "命名对话", status: "error" })).toBe(false);
    expect(visibleChatStep({ id: "old", name: "修改时间线", status: "done" })).toBe(true);
  });

  it("only offers seek buttons for marks on the open project timeline", () => {
    const steps: ChatStep[] = [];
    applyCodexStepEvent(steps, codex("item.completed", "review_sheet", { projectId },
      { content: [textResult({ tiles: [{ at: 2 }, { at: 50 }] })] }), at);
    expect(chatStepMarks(steps[0], projectId, 30_000_000)).toEqual([{ startUs: 2_000_000 }]);
    expect(chatStepMarks(steps[0], "prj_other", 60_000_000)).toEqual([]);
    for (const [tool, args] of [["review_sheet", { projectId, file: "/sample.mp4" }], ["cut_transcript", { projectId, start: 1 }]] as const) {
      const other: ChatStep[] = [];
      applyCodexStepEvent(other, codex("item.completed", tool, args, { content: [textResult({ tiles: [{ at: 2 }] })] }), at);
      expect(chatStepMarks(other[0], projectId, 30_000_000)).toEqual([]);
    }
  });

  it("clears a running step on cancellation and preserves earlier completion", () => {
    const steps: ChatStep[] = [{ id: "1", name: "查看画面", status: "done" }, { id: "2", name: "修改时间线", status: "running" }];
    finishChatSteps(steps, "error");
    expect(steps.map((step) => step.status)).toEqual(["done", "error"]);
  });

  it("trims trailing fractional zeroes from step times and both ends of a range", async () => {
    vi.stubGlobal("location", { search: "" });
    try {
      const { StepTimeChip } = await import("../src/web/panels/ChatTimeChip.tsx");
      const chip = (startUs: number, endUs?: number) => renderToStaticMarkup(createElement(StepTimeChip, { mark: { startUs, endUs } }));
      expect(chip(12_000_000)).toContain(">00:12</button>");
      expect(chip(12_400_000)).toContain(">00:12.4</button>");
      expect(chip(9_500_000, 12_400_000)).toContain(">00:09.5–00:12.4</button>");
      expect(chip(9_050_000)).toContain(">00:09.05</button>");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("folds only after two visible tools and keeps a failed tool outside the fold", async () => {
    vi.stubGlobal("location", { search: "" });
    try {
      const { ToolRow } = await import("../src/web/panels/ChatCards.tsx");
      const view: ChatStep = { id: "view", name: "Read the video", status: "done" };
      const error: ChatStep = { id: "edit", name: "Edit failed", status: "error" };
      const hidden: ChatStep = { id: "title", name: "set_conversation_title", status: "done" };
      const tools = [view, error, hidden];
      const expanded = renderToStaticMarkup(createElement(ToolRow, { tools }));
      expect(expanded).not.toContain("aria-expanded");
      const folded = renderToStaticMarkup(createElement(ToolRow, { tools: [...tools, { ...view, id: "export", name: "Export video" }] }));
      expect(folded).toContain('aria-expanded="false"');
      expect(folded).toContain("!Edit failed</span>");
      expect(folded).not.toContain(">Export video</span>");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("chat status", () => {
  const job: Job = { id: "job", projectId, kind: "sample", status: "running", label: "合成样片", progress: 0.42 };

  it("uses a current-action sentence as written, and a job label for other messages", () => {
    expect(chatWorkingLabel("", "等待任务", { ...job, message: "正在合成画面" })).toBe("正在合成画面 42%");
    expect(chatWorkingLabel("", undefined, { ...job, message: "准备素材" })).toBe("正在合成样片 42%");
    expect(chatWorkingLabel("", undefined, job)).toBe("正在合成样片 42%");
  });

  it("omits the percentage when the displayed task sentence already includes a number", () => {
    const message = "正在做第 2 镜的动画";
    expect(chatWorkingLabel("", undefined, { ...job, message })).toBe(message);
    expect(chatWorkingLabel("", undefined, { ...job, message: "剩余 2 镜" })).toBe("正在合成样片 42%");
  });

  it("counts the action or turn and resets the quiet warning on actual progress", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.parse(at));
      const turn = Date.now();
      vi.advanceTimersByTime(5_000);
      const action = new Date().toISOString();
      const progress = Date.now();
      vi.advanceTimersByTime(59_000);
      expect(chatWorkingTime(at, action, progress, Date.now())).toEqual({ seconds: 59, quiet: false });
      vi.advanceTimersByTime(1_000);
      expect(chatWorkingTime(at, action, progress, Date.now())).toEqual({ seconds: 60, quiet: true });
      expect(chatWorkingTime(at, action, Date.now(), Date.now())).toEqual({ seconds: 60, quiet: false });
      expect(chatWorkingTime(at, undefined, turn, Date.now())).toEqual({ seconds: 65, quiet: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits only for a live card that can be answered", () => {
    const message: ChatMessage = { id: "reply", role: "assistant", text: "", at };
    const choices = { question: "选方向", options: [{ label: "访谈" }, { label: "讲解" }] };
    expect(waitingForChatCard({ ...message, choices }, true)).toBe(true);
    expect(waitingForChatCard({ ...message, choices }, false)).toBe(false);
    expect(waitingForChatCard({ ...message, choices }, true, { chosen: 0, directions: [{ name: "访谈" }, { name: "讲解" }] })).toBe(false);
    const sample = { start: 0, seconds: 8 };
    expect(waitingForChatCard({ ...message, sample: { ...sample, status: "rendering" } }, true)).toBe(false);
    expect(waitingForChatCard({ ...message, sample: { ...sample, status: "error" } }, true)).toBe(false);
    expect(waitingForChatCard({ ...message, sample: { ...sample, status: "ready" } }, true)).toBe(true);
    expect(waitingForChatCard({ ...message, sample: { ...sample, status: "ready" }, flow: "auto" }, true)).toBe(false);
  });
});

it("writes the optional reason to the committed edit only, through the normal tool entry point", async () => {
  const root = await mkdtemp(join(tmpdir(), "aicut-chat-steps-"));
  try {
    const store = new ProjectStore(root);
    const services = new Services(store, new Jobs());
    const project = await store.create("示例");
    const ctx = { services, author: "codex" as const, turnId: "turn_edit" };
    const txs: TransactionInfo[] = [];
    store.on("change", (event) => { if (event.reason === "edit" && event.tx) txs.push(event.tx); });
    const edit = (name: string, reason?: string, baseVersion?: number) => callTool("edit_timeline",
      { projectId: project.id, label: name, ops: [{ type: "rename", name }], reason, baseVersion }, ctx);
    await edit("第一版", "  让片名更清楚  ");
    await edit("第二版", "  ");
    await expect(edit("第三版", "字".repeat(81))).rejects.toThrow();
    await expect(edit("冲突", "这是一次失败的改动", -1)).rejects.toThrow();
    expect(txs.map((tx) => chatChange(tx).reason)).toEqual(["让片名更清楚", undefined]);
    expect(chatChange(txs[0]!, "undo").reason).toBeUndefined();
    expect((await store.history(project.id)).undo.map((tx) => tx.reason)).toEqual([undefined, "让片名更清楚"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
