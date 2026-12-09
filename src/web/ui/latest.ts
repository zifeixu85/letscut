import { useCallback, useEffect, useMemo, useRef } from "react";
import type { TaskView } from "./tasks.ts";

/**
 * 同一份数据取了好几次，回答可能乱序到：停下前取的那次算得慢，比停下后取的晚回来，旧的「在做」就盖住了新的「已停下」。
 * 以前有轮询隔一会儿纠正，去掉轮询后界面就卡在旧状态（分镜台 59aaccfc 查出来的）。这里两件事，各页面不再各写一遍：
 * - `useLatestRead`：每次取都记号，只用最后发出的那次的回答（出错也一样，旧的出错不盖新的结果）；
 * - `useReloadOnTaskChange`：任务开始、结束、停下、上次没做完时马上重取（第一次就看到它已经结束的也算）。
 */

/** the bookkeeping, apart from React: each read gets a number, only the newest number may answer */
export function latestGate() {
  let asked = 0;
  return {
    /** call when a read starts; the returned check says whether this read is still the newest one */
    start(): () => boolean {
      const mine = ++asked;
      return () => mine === asked;
    },
    /** no read in flight may answer any more (the page went away, or switched to other data) */
    drop(): void {
      asked++;
    },
  };
}

/**
 * Read data with stale answers dropped. `read` fetches, `apply` puts the answer on the page, `fail` shows an error.
 * `reload` is stable (safe in effect deps) and does nothing once the page went away. `put` applies a value the page
 * already has (the answer of a write, say) and drops every read still in flight, so an older read cannot undo it.
 * `drop` only drops the reads in flight (before an optimistic change the page makes itself).
 */
export function useLatestRead<T>(read: () => Promise<T>, apply: (value: T) => void, fail?: (error: unknown) => void): { reload: () => Promise<void>; put: (value: T) => void; drop: () => void } {
  const fns = useRef({ read, apply, fail });
  fns.current = { read, apply, fail };
  const gate = useMemo(() => latestGate(), []);
  useEffect(() => () => gate.drop(), [gate]);
  const reload = useCallback(async () => {
    const latest = gate.start();
    try {
      const value = await fns.current.read();
      if (latest()) fns.current.apply(value);
    } catch (e) {
      if (latest()) fns.current.fail?.(e);
    }
  }, [gate]);
  const put = useCallback((value: T) => {
    gate.drop();
    fns.current.apply(value);
  }, [gate]);
  return useMemo(() => ({ reload, put, drop: () => gate.drop() }), [reload, put, gate]);
}

/** a fingerprint of which tasks are in which state: it changes when one starts, ends, is stopped or cut off */
export const taskStates = (list: readonly TaskView[]): string => list.map((t) => `${t.id}:${t.status}`).sort().join(",");

/** Read again at once whenever a task starts, ends, is stopped or cut off (one first seen already ended counts too). */
export function useReloadOnTaskChange(list: readonly TaskView[], reload: () => unknown): void {
  const states = useMemo(() => taskStates(list), [list]);
  const seen = useRef<string | null>(null);
  const live = useRef(reload);
  live.current = reload;
  useEffect(() => {
    if (seen.current !== null && seen.current !== states) void live.current();
    seen.current = states;
  }, [states]);
}
