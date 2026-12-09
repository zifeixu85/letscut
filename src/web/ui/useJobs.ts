import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEditor } from "../lib/store.ts";
import { http } from "./http.ts";
import { subscribe, type LiveMessage } from "./live.ts";
import { t as tr } from "../../core/i18n/index.ts";
import { FINISHED, fromSnapshot, heardSettled, justSettled, latestTask, listTasks, mergeTask, takePush, tasksOn, type TaskMap, type TaskView } from "./tasks.ts";

/**
 * 一个主题的后台任务（服务端 src/server/base/tasks）。
 * 连上（和每次重连）后 GET 一次全量，之后靠推送；推送和 GET 交叉时留 rev 大的。页面不再自己轮询。
 *
 *   const jobs = useJobs(`clips:${sid}`, { kinds: ["clips.transcribe"], onSettled: () => void reload() });
 *   jobs.latest("clips.transcribe"); jobs.cancel(id);
 *
 * 出错和「上次没做完」的提示全应用只弹一次（下面的 announce），页面不要自己再弹。
 */

export interface UseJobsOptions {
  kinds?: readonly string[];
  /** once per task of `kinds` (every kind when none) when it ends (done / error / stopped / cut off): reload the page data here */
  onSettled?: (t: TaskView) => void;
}

export interface Jobs {
  list: TaskView[];
  active: TaskView[];
  latest(kind: string, ref?: string): TaskView | null;
  byRef(ref: string): TaskView[];
  busy(kind?: string): boolean;
  cancel(id: string): Promise<void>;
  retry(id: string): Promise<TaskView>;
}

/** failures shown once for the whole app, however many hooks watch the same task */
const announced = new Set<string>();
function announce(before: TaskView | undefined, t: TaskView): void {
  if (t.quiet || !before || !justSettled(before, t)) return;
  if (t.status !== "error" && t.status !== "interrupted") return;
  const key = `${t.id}:${t.status}`;
  if (announced.has(key)) return;
  announced.add(key);
  const why = t.status === "interrupted" ? tr("task.interrupted") : tr("task.failed", { reason: t.message || undefined });
  const money = t.paid && t.charged === false ? tr("task.notCharged") : "";
  useEditor.getState().toast({ tone: "error", text: `${t.label}${why}${money}` });
}

export function useJobs(topic: string | null, opts: UseJobsOptions = {}): Jobs {
  const [map, setMap] = useState<TaskMap>(() => new Map());
  const mapRef = useRef<TaskMap>(map);
  const live = useRef(opts);
  live.current = opts;
  const settled = useRef(new Set<string>());

  /** ids pushed since the current connection opened (see takePush / fromSnapshot) */
  const fresh = useRef(new Set<string>());

  const take = useCallback((incoming: readonly TaskView[], how: "push" | "snapshot" | "answer") => {
    const before = mapRef.current;
    let next: TaskMap = before;
    if (how === "snapshot") next = fromSnapshot(before, incoming, fresh.current);
    else for (const t of incoming) {
      next = how === "push" ? takePush(next, t, fresh.current) : mergeTask(next, t);
      if (how === "push") fresh.current.add(t.id);
    }
    if (next === before) return;
    mapRef.current = next;
    setMap(next);
    for (const t of incoming) {
      const prev = before.get(t.id);
      if (next.get(t.id) !== t) continue;
      if (how === "push") announce(prev, t);
      // a task seen running and now finished; a GET after a reconnect may be where we first see it finished
      if (heardSettled(prev, t, live.current.kinds) && !settled.current.has(t.id)) {
        settled.current.add(t.id);
        live.current.onSettled?.(t);
      }
    }
  }, []);

  useEffect(() => {
    mapRef.current = new Map();
    setMap(mapRef.current);
    settled.current = new Set();
    fresh.current = new Set();
    if (!topic) return;
    let alive = true;
    const fetchAll = () => {
      void http<{ tasks: TaskView[] }>("GET", `/api/tasks?topic=${encodeURIComponent(topic)}`)
        .then((r) => { if (alive) take(r.tasks, "snapshot"); })
        .catch(() => { /* the push still comes; the next reconnect asks again */ });
    };
    // every (re)connect: a new connection, then the snapshot is the truth (a restarted server's rev may be lower)
    const opened = () => { fresh.current = new Set(); fetchAll(); };
    const off = subscribe(topic, (m: LiveMessage) => {
      if (m.type === "task" && m.task) take([m.task as TaskView], "push");
    }, opened);
    fetchAll();
    return () => { alive = false; off(); };
  }, [topic, take]);

  const kinds = opts.kinds;
  const list = useMemo(() => listTasks(map, kinds), [map, kinds]);
  const cancel = useCallback(async (id: string) => {
    const r = await http<{ stopped: boolean; task?: TaskView }>("POST", `/api/tasks/${encodeURIComponent(id)}/cancel`, {});
    if (r.task) take([r.task], "answer");
  }, [take]);
  const retry = useCallback(async (id: string) => {
    const r = await http<{ task: TaskView }>("POST", `/api/tasks/${encodeURIComponent(id)}/retry`, {});
    take([r.task], "answer");
    return r.task;
  }, [take]);

  return {
    list,
    active: list.filter((t) => !FINISHED.has(t.status)),
    latest: (kind, ref) => latestTask(map, kind, ref),
    byRef: (ref) => tasksOn(map, ref),
    busy: (kind) => list.some((t) => !FINISHED.has(t.status) && (!kind || t.kind === kind)),
    cancel,
    retry,
  };
}

/** one card's task: the newest of a kind (on one thing) */
export function useTask(topic: string | null, kind: string, ref?: string): { task: TaskView | null; cancel: () => Promise<void>; retry: () => Promise<TaskView | null> } {
  const jobs = useJobs(topic, { kinds: useMemo(() => [kind], [kind]) });
  const task = jobs.latest(kind, ref);
  return {
    task,
    cancel: async () => { if (task) await jobs.cancel(task.id); },
    retry: async () => (task ? jobs.retry(task.id) : null),
  };
}
