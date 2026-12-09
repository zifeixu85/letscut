/** what a background task says, the same everywhere (docs/glossary.md 第七节; TaskLine, StepBar, useJobs) */
export const task = {
  charged: " · 已扣费",
  notCharged: " · 没扣费",
  queuedAt: (p: { n: number }) => `排队中 · 第 ${p.n} 个`,
  queued: "排队中",
  stopping: "正在停止",
  working: "正在做",
  done: "做好了",
  failed: (p: { reason?: string }) => (p.reason ? `没做成：${p.reason}` : "没做成"),
  stopped: "已停止",
  interrupted: "上次没做完",
  stop: "停止",
  retry: "重试",
  notSaved: (p: { reason: string }) => `没能记下这个任务，没有开始：${p.reason}`,
  startOver: "重新开始",
};
