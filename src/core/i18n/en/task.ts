import type { Shape } from "../types.ts";
import type { task as zh } from "../zh/task.ts";

export const task = {
  charged: " · Charged",
  notCharged: " · Not charged",
  queuedAt: (p: { n: number }) => `Queued · #${p.n}`,
  queued: "Queued",
  stopping: "Stopping",
  working: "Working",
  done: "Done",
  failed: (p: { reason?: string }) => (p.reason ? `Didn't work: ${p.reason}` : "Didn't work"),
  stopped: "Stopped",
  interrupted: "Didn't finish last time",
  stop: "Stop",
  retry: "Retry",
  notSaved: (p: { reason: string }) => `Couldn't save this task, so it didn't start: ${p.reason}`,
  startOver: "Start over",
} satisfies Shape<typeof zh>;
