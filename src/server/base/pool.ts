import { availableParallelism } from "node:os";

/**
 * 进程级资源池：同一时刻最多开几个 ffmpeg、几个 Electron 渲染、几个本机 AI 进程。
 *
 * 以前每处各按 CPU 数算自己的上限（motion/renderer.ts、caption-overlay.ts、fieldnotes/graphics.ts…），
 * 导出、分镜、多语言同时跑时加起来会超订，机器卡、页面打不开、测试超时。现在全应用共用这三个池。
 *
 * 用法：`run(cmd, args, { pool: "ffmpeg" })`（src/server/process.ts），或 `pools.electron.use(() => …)`。
 * 只包「一个进程从开始到退出」这一段：别在持有名额时等另一个要名额的进程（一个往另一个里灌数据的管道），
 * 那样池满时会互相等死。这类成对的进程只让其中一个占名额。
 *
 * 上限可以用环境变量改：AICUT_POOL_FFMPEG、AICUT_POOL_ELECTRON、AICUT_POOL_AI（正整数）。
 */

export type PoolKind = "ffmpeg" | "electron" | "ai";

export interface PoolStats { kind: PoolKind; limit: number; running: number; waiting: number }

export class ProcessPool {
  private active = 0;
  private readonly queue: Array<{ go: () => void; signal?: AbortSignal; drop: () => void }> = [];

  constructor(readonly kind: PoolKind, readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1) throw new Error(`资源池 ${kind} 的上限要是正整数：${limit}`);
  }

  /** Run `fn` once a slot is free. A signal that aborts while waiting gives up the place in the queue. */
  async use<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.acquire(signal);
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  stats(): PoolStats {
    return { kind: this.kind, limit: this.limit, running: this.active, waiting: this.queue.length };
  }

  private acquire(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(abortError(signal));
    if (this.active < this.limit) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const entry = {
        signal,
        go: () => { signal?.removeEventListener("abort", entry.drop); this.active += 1; resolve(); },
        drop: () => {
          const i = this.queue.indexOf(entry);
          if (i >= 0) this.queue.splice(i, 1);
          reject(abortError(signal!));
        },
      };
      signal?.addEventListener("abort", entry.drop, { once: true });
      this.queue.push(entry);
    });
  }

  private release(): void {
    this.active -= 1;
    this.queue.shift()?.go();
  }
}

function abortError(signal: AbortSignal): Error {
  // same name and code as Node's own AbortError: callers check e.name === "AbortError"
  return Object.assign(new Error("The operation was aborted", { cause: signal.reason }), { name: "AbortError", code: "ABORT_ERR" });
}

/** a limit from the environment, or the default; a bad value is reported, not ignored */
export function limitFrom(name: string, fallback: number, env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} 要是正整数，现在是「${raw}」`);
  return n;
}

/**
 * Defaults from the core count. ffmpeg encodes use several threads each; Electron renderers are a whole browser each
 * (software rasterising); AI processes are mostly waiting on the network but each Codex / Claude start costs memory
 * and traffic.
 */
export function defaultLimits(cores: number = availableParallelism()): Record<PoolKind, number> {
  return {
    ffmpeg: Math.max(2, Math.min(8, Math.floor(cores / 2))),
    electron: Math.max(2, Math.min(8, Math.floor(cores / 2))),
    ai: 4,
  };
}

const defaults = defaultLimits();

export const pools: Record<PoolKind, ProcessPool> = {
  ffmpeg: new ProcessPool("ffmpeg", limitFrom("AICUT_POOL_FFMPEG", defaults.ffmpeg)),
  electron: new ProcessPool("electron", limitFrom("AICUT_POOL_ELECTRON", defaults.electron)),
  ai: new ProcessPool("ai", limitFrom("AICUT_POOL_AI", defaults.ai)),
};

export const poolStats = (): PoolStats[] => Object.values(pools).map((p) => p.stats());
