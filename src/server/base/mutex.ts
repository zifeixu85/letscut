/**
 * Run work one at a time per key (a file path, a project id), in the order it was asked for. Different keys run side by
 * side. A failure is handed to its own caller and does not block the next one. Keys are forgotten once idle.
 *
 * Do not take the same key again from inside the work: it waits for itself.
 */
export type KeyedMutex = <T>(key: string, work: () => Promise<T>) => Promise<T>;

export function keyedMutex(): KeyedMutex & { busy(key: string): boolean } {
  const tails = new Map<string, Promise<unknown>>();
  const lock = <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const before = tails.get(key) ?? Promise.resolve();
    const run = before.then(work);
    // the next caller waits for this one to settle, whatever the outcome
    const tail: Promise<unknown> = run.then(() => undefined, () => undefined);
    tails.set(key, tail);
    void tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
    return run;
  };
  return Object.assign(lock, { busy: (key: string) => tails.has(key) });
}
