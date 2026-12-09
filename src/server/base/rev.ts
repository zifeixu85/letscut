/**
 * Revision numbers the page uses to keep the newer of two copies (TaskView.rev, live `changed`). They must never go
 * back, also across a restart (2026-11-13, S5: a page left open over a restart kept 「渲染中」, because progress is
 * written to disk at most every 1.5 s and the task came back with a rev lower than the last one pushed).
 *
 * So a rev is taken from the clock (microseconds since 1970, about 1.8e15: well inside a safe integer) and is always
 * above the last one handed out in this process and above `after` (the value it replaces).
 */
let last = 0;

export function nextRev(after = 0): number {
  last = Math.max(last + 1, Date.now() * 1000, after + 1);
  return last;
}

/** For tests: forget the last rev handed out, as a new process would. */
export function resetRevs(): void {
  last = 0;
}
