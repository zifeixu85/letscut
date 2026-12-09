/**
 * One spending decision at a time: approving a card and retrying a version each check today's limits (and the
 * allowance) and count against them in one turn of this queue, so two at once — two cards, two retries, a retry and a
 * card — cannot both squeeze under the daily limit (task-runner.md 十 L3).
 */

let queue: Promise<unknown> = Promise.resolve();

export function oneSpendAtATime<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work);
  // the queue only orders the decisions: whoever awaits `next` gets its error
  queue = next.catch(() => {});
  return next;
}
