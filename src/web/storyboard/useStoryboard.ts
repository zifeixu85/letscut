import { useEffect, useMemo, useRef, useState } from "react";
import { SB_KINDS } from "../../core/storyboard/tasks.ts";
import { useEditor } from "../lib/store.ts";
import { useLatestRead, useReloadOnTaskChange } from "../ui/latest.ts";
import { useTopic } from "../ui/live.ts";
import { isActive } from "../ui/tasks.ts";
import { useJobs, type Jobs } from "../ui/useJobs.ts";
import { sbApi, type BoardView, type Expect } from "./api.ts";

/**
 * 这个项目的分镜，没有自己的轮询（以前有事在做 1.5 秒、没事 6 秒取一次）：
 * - 分镜存在项目里，每次写（AI 写好、一镜出好、改了）都是项目的一次编辑，项目一变就再取；
 * - 后台的事（写稿、示意图、成片、单镜动画）是项目主题上的任务（useJobs）：在做的任务报了新进度（第几轮、还要多久）
 *   隔一会儿再取一次，做完、出错、上次没做完时马上再取；
 * - 断线重连后（应用重启过）再取一次。
 * 几次取的回答可能乱序到（停下前取的那次算得慢，比停下后取的晚到）：只用最后发出的那次，旧的不覆盖新的。
 * 界面不自己改数据，只调接口、再取一次。
 */

/** 在做的任务报进度时，最多隔多久再取一次分镜（进度一秒报好几次，不跟着每次都取） */
const FOLLOW_MS = 1000;

export interface StoryboardState {
  board: BoardView | null;
  /** 还没有分镜时：出方向一般要多久 */
  expect?: Expect;
  loaded: boolean;
  error: string | null;
  reload: () => Promise<void>;
  /** 分镜的后台任务（这个项目主题上的） */
  jobs: Jobs;
}

export const isBusy = (b: BoardView | null): boolean => Boolean(b && (b.running || b.writingJob || b.filmJob || b.stillsJob || b.animating?.length || b.samplingJob));

export function useStoryboard(pid: string): StoryboardState {
  const [board, setBoard] = useState<BoardView | null>(null);
  const [expect, setExpect] = useState<Expect | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const version = useEditor((s) => s.project?.version);

  // reads cross (a push, a task that ended, a reconnect): only the last one sent is shown (src/web/ui/latest.ts)
  const read = useLatestRead(
    () => sbApi.get(pid),
    (r) => { setBoard(r.storyboard); setExpect(r.expect); setError(null); setLoaded(true); },
    (e) => { setError(e instanceof Error ? e.message : String(e)); setLoaded(true); },
  );
  const reload = read.reload;

  useEffect(() => {
    read.drop();
    setBoard(null);
    setLoaded(false);
    void reload();
  }, [read, reload, pid]);

  // the project changed (a task or a tool wrote the board, the user undid something): read again
  useEffect(() => { if (version !== undefined) void reload(); }, [version, reload]);
  // connected again (the app restarted, say): what changed meanwhile was not pushed
  useTopic(pid, () => {}, () => void reload());

  const jobs = useJobs(pid, { kinds: SB_KINDS });
  // a task started, ended, was stopped or cut off (also one first seen ended, after a reconnect): read the board at once
  useReloadOnTaskChange(jobs.list, reload);
  // a task at work says how far it is (the round of a shot, about how long still): read the board again, at most once a second
  const moving = useMemo(() => jobs.list.filter(isActive).map((t) => `${t.id}:${t.rev}`).join(","), [jobs.list]);
  const last = useRef(0);
  useEffect(() => {
    if (!moving) return;
    const wait = Math.max(0, last.current + FOLLOW_MS - Date.now());
    const t = setTimeout(() => { last.current = Date.now(); void reload(); }, wait);
    return () => clearTimeout(t);
  }, [moving, reload]);

  return { board, expect, loaded, error, reload, jobs };
}
