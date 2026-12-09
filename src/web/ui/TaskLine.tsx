import { useState } from "react";
import { ACTION_LABEL, taskLook, taskWords, type TaskView } from "./tasks.ts";
import { useCanPay, WINDOW_HINT } from "./pay.ts";
import "./ui.css";

/**
 * 一个后台任务的一行：名字、状态（排队中 / 正在做 · 42% / 没做成 · 没扣费 / 上次没做完）、进度条或转圈、一个按钮（停止 / 重试）。
 * 坞站、卡片、工作台的进度都用它，说法和 docs/glossary.md 第七节一致。花钱的重来在应用窗口外不给按钮，只说去哪里点。
 */
interface TaskLineProps {
  task: TaskView;
  /** the work is the AI's: the spinner is AI violet */
  ai?: boolean;
  /** hide the name when the card around it already says it */
  bare?: boolean;
  onStop?: () => Promise<void> | void;
  onRetry?: () => Promise<unknown> | void;
}

export function TaskLine({ task, ai, bare, onStop, onRetry }: TaskLineProps) {
  const look = taskLook(task, { ai });
  const canPay = useCanPay();
  const [busy, setBusy] = useState(false);
  const run = (fn?: () => Promise<unknown> | void) => async () => {
    if (!fn) return;
    setBusy(true);
    try { await fn(); } finally { setBusy(false); }
  };
  const handler = look.action === "stop" ? onStop : onRetry;
  const blocked = look.action !== "stop" && task.paid && !canPay;
  return (
    <div className={`ui-task ${look.tone}`} role="status" aria-live="polite">
      {look.spinner && <i className="spin sm" aria-hidden="true" />}
      {!bare && <b className="ui-task-label">{taskWords(task.label, task.labelMsg)}</b>}
      <span className="ui-task-text">{look.text}</span>
      {look.action && handler && (blocked
        ? <span className="ui-task-hint">{WINDOW_HINT}</span>
        : <button type="button" className={`btn sm ${look.action === "stop" ? "ghost" : ""}`} disabled={busy} onClick={run(handler)}>{ACTION_LABEL[look.action]}</button>)}
      {look.bar !== null && <span className="ui-task-bar" aria-hidden="true"><i style={{ transform: `scaleX(${Math.max(0, Math.min(1, look.bar))})` }} /></span>}
    </div>
  );
}
