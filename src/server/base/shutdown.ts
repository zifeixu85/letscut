import type { Context } from "hono";
import { KILL_GRACE_MS, stopChildren } from "../process.ts";
import { carriesWindowSecret, WINDOW_HEADER, WINDOW_ONLY } from "../window-gate.ts";

/**
 * How the server stops (SIGTERM from the desktop app quitting or a stop by PID, SIGINT from a terminal):
 * 1. no new requests (`close`);
 * 2. at the same time:
 *    - tasks: what can be stopped is stopped (a kept one says 「上次没做完」 at the next start), what is past
 *      noStopFromHere gets `graceMs` to finish (TaskRunner.stop);
 *    - chat turns: stopped, and each turn's wrap-up (its chat saved, the reply marked 「这一轮被中断了」) is waited for
 *      (AgentHub.stopAll; exiting during that save left chat.json at 0 bytes);
 * 3. every process this server started, and what those started, is ended: SIGTERM, then SIGKILL after `graceMs`
 *    (src/server/process.ts);
 * 4. exit. Whatever happens, the process is gone within three times `graceMs`.
 * Before, the server just exited and its ffmpeg / whisper / renderers / agents ran on and kept writing.
 */
export interface ShutdownSteps {
  close: () => void;
  tasks: { stop(graceMs: number): Promise<void> };
  agents?: { stopAll(graceMs: number): Promise<void> };
}

export function stopOnSignals(steps: ShutdownSteps, graceMs = KILL_GRACE_MS): () => Promise<void> {
  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    setTimeout(() => process.exit(0), 3 * graceMs);
    try { steps.close(); } catch (e) { process.stderr.write(`关服务时出错：${String(e)}\n`); }
    await Promise.all([
      steps.tasks.stop(graceMs).catch((e: unknown) => process.stderr.write(`停下任务时出错：${String(e)}\n`)),
      steps.agents?.stopAll(graceMs).catch((e: unknown) => process.stderr.write(`停下对话时出错：${String(e)}\n`)),
    ]);
    await stopChildren(graceMs).catch((e: unknown) => process.stderr.write(`结束子进程时出错：${String(e)}\n`));
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
  return shutdown;
}

/**
 * POST /api/shutdown: how the desktop app stops the server on Windows, which has no SIGTERM (src/desktop/main.cjs).
 * Only the window's own secret opens it (window-gate.ts), even with the gate off for development: nothing else on this
 * computer stops the server. Before the server can stop itself (`stop()` is null) it says so (503) instead of 「ok」;
 * then it answers, and stops right after.
 */
export function shutdownRoute(stop: () => (() => Promise<void>) | null) {
  return (c: Context): Response => {
    if (!carriesWindowSecret(c.req.header(WINDOW_HEADER))) return c.json({ error: WINDOW_ONLY, code: "window_only" }, 403);
    const now = stop();
    if (!now) return c.json({ ok: false, error: "starting" }, 503);
    setImmediate(() => void now());
    return c.json({ ok: true });
  };
}
