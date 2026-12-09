import { describe, expect, it } from "vitest";
import { captureWithRestarts } from "../src/server/caption-overlay.ts";

// A caption capture process that stops drawing is stopped and started again from the first frame it had not drawn.
describe("caption capture watchdog", () => {
  const fast = { stallMs: 60, firstMs: 120, attempts: 3, graceMs: 40 };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** a fake capture process: draws frames one by one, can hang after `hangAfter`, and stops when aborted */
  const fake = (total: number, starts: number[], hangAfter: (attempt: number) => number | null, ignoreAbort = false) =>
    (from: number, signal: AbortSignal, drawn: (n: number) => void) => new Promise<void>((resolve, reject) => {
      const attempt = starts.push(from);
      if (!ignoreAbort) signal.addEventListener("abort", () => reject(new Error("killed")), { once: true });
      let n = 0;
      const step = () => {
        if (signal.aborted && !ignoreAbort) return;
        if (from + n >= total) return resolve();
        if (n === hangAfter(attempt)) return; // stuck: no more frames, never exits by itself
        n += 1;
        drawn(n);
        setTimeout(step, 2);
      };
      setTimeout(step, 2);
    });

  it("restarts a stuck process from the first frame it had not drawn", async () => {
    const starts: number[] = [];
    const progress: number[] = [];
    const restarts: number[] = [];
    await captureWithRestarts(20, fake(20, starts, (a) => (a === 1 ? 7 : null)), {
      signal: new AbortController().signal, onProgress: (n) => progress.push(n), onRestart: (from) => restarts.push(from), watchdog: fast,
    });
    expect(starts).toEqual([0, 7]);
    expect(restarts).toEqual([7]);
    expect(progress.at(-1)).toBe(20);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
  });

  it("moves on when a stopped process never exits", async () => {
    const starts: number[] = [];
    await captureWithRestarts(10, fake(10, starts, (a) => (a === 1 ? 4 : null), true), { signal: new AbortController().signal, onProgress: () => {}, watchdog: fast });
    expect(starts).toEqual([0, 4]);
  });

  it("restarts after a crash and gives up after a few tries", async () => {
    let calls = 0;
    const crash = async (_from: number, _s: AbortSignal, drawn: (n: number) => void) => { calls += 1; drawn(1); await sleep(2); throw new Error("caption page ended (crashed)"); };
    await expect(captureWithRestarts(10, crash, { signal: new AbortController().signal, onProgress: () => {}, watchdog: fast })).rejects.toThrow(/字幕帧画不出来.*crashed.*重试 2 次/);
    expect(calls).toBe(3);
  });

  it("reports a stall that never recovers", async () => {
    const starts: number[] = [];
    await expect(captureWithRestarts(10, fake(10, starts, () => 3), { signal: new AbortController().signal, onProgress: () => {}, watchdog: fast })).rejects.toThrow(/没有新画面/);
    expect(starts).toEqual([0, 3, 6]);
  });

  it("does not restart when the export itself is stopped", async () => {
    const stop = new AbortController();
    const starts: number[] = [];
    const job = captureWithRestarts(1000, fake(1000, starts, () => null), { signal: stop.signal, onProgress: () => {}, watchdog: fast });
    setTimeout(() => stop.abort(), 20);
    await expect(job).rejects.toThrow();
    expect(starts).toEqual([0]);
  });
});
