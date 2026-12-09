import { useEffect, useRef, useSyncExternalStore } from "react";
import { api, type Runtime } from "./api.ts";

/**
 * Whether the local Codex / Claude Code are installed and signed in, shared by every place that shows it (the chat,
 * the home start box, the AI picker). The server probes afresh on every ask; the page asks again when that may have
 * changed: the window comes back (a login done in a terminal), the AI picker opens, a turn fails, and every few
 * seconds while the chosen AI cannot be used. Before, each place asked once when it appeared, so a login made
 * afterwards was never seen.
 */

export type AgentId = Runtime["id"];

/** A focus or the tab shown again does not ask when an answer came this recently. */
export const FOCUS_GAP_MS = 2_000;
/** While the chosen AI cannot be used: how often to look again, and less often once it has stayed so for a while. */
export const POLL_MS = 5_000;
export const POLL_SLOW_MS = 30_000;
export const POLL_SLOW_AFTER_MS = 2 * 60_000;

export interface RuntimesSnapshot {
  /** null until the first answer */
  list: Runtime[] | null;
  /** when the last answer came (ms) */
  at: number;
}

let snap: RuntimesSnapshot = { list: null, at: 0 };
const listeners = new Set<() => void>();
let asking: Promise<Runtime[]> | null = null;
// asks are numbered: an answer older than the one shown is not shown (a plain check outrun by 「重新检测」)
let asked = 0;
let shownAsk = 0;

export const runtimesNow = (): RuntimesSnapshot => snap;

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Installed and signed in, as last checked. */
export function usable(list: readonly Runtime[] | null, id: AgentId): boolean {
  const r = list?.find((x) => x.id === id);
  return Boolean(r?.installed && r.loggedIn);
}

/**
 * Ask the server again. Asks made while one runs share its answer (each ask starts the CLIs). A failed ask keeps what
 * was known; the first one failing leaves an empty list, so the page says the AI cannot be used instead of checking forever.
 * `retry`: the user asked (「重新检测」): the server forgets a login the last turn found dead (src/server/agent-failure.ts),
 * so this one is asked on its own, not answered by a plain check already running.
 */
export function checkRuntimes(opts: { retry?: boolean } = {}): Promise<Runtime[]> {
  if (asking && !opts.retry) return asking;
  const n = ++asked;
  const mine: Promise<Runtime[]> = api.runtimes(opts.retry)
    .catch(() => snap.list ?? [])
    .then((list) => {
      if (n < shownAsk) return snap.list ?? list;
      shownAsk = n;
      snap = { list, at: Date.now() };
      for (const fn of listeners) fn();
      return list;
    })
    .finally(() => { if (asking === mine) asking = null; });
  asking = mine;
  return mine;
}

interface Surroundings {
  win: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  doc: Pick<EventTarget, "addEventListener" | "removeEventListener"> & { visibilityState: string };
}

/**
 * Look again when it may have changed: the window gets the focus back or the tab is shown again, and, while
 * `watched()` (the AI chosen there) cannot be used and the page is visible, every POLL_MS (POLL_SLOW_MS after
 * POLL_SLOW_AFTER_MS). Returns the stop.
 */
export function followRuntimes(watched: () => AgentId | null, where: Surroundings = { win: window, doc: document }): () => void {
  const soon = () => { if (Date.now() - snap.at >= FOCUS_GAP_MS) void checkRuntimes(); };
  const onShown = () => { if (where.doc.visibilityState === "visible") soon(); };
  where.win.addEventListener("focus", soon);
  where.doc.addEventListener("visibilitychange", onShown);
  // since when the watched AI has been seen unusable
  let since: number | null = null;
  let timer: ReturnType<typeof setTimeout>;
  const tick = () => {
    const id = watched();
    const waiting = id !== null && snap.list !== null && !usable(snap.list, id);
    since = waiting ? since ?? Date.now() : null;
    if (waiting && where.doc.visibilityState === "visible") void checkRuntimes();
    timer = setTimeout(tick, since !== null && Date.now() - since >= POLL_SLOW_AFTER_MS ? POLL_SLOW_MS : POLL_MS);
  };
  timer = setTimeout(tick, POLL_MS);
  return () => {
    clearTimeout(timer);
    where.win.removeEventListener("focus", soon);
    where.doc.removeEventListener("visibilitychange", onShown);
  };
}

/**
 * The local AIs' status for a place that shows it, kept current (see followRuntimes); `agent` is the AI chosen there.
 * `recheck` asks now (the 「重新检测」 button, a failed turn).
 */
export function useRuntimes(agent: AgentId): { runtimes: Runtime[] | null; recheck: typeof checkRuntimes } {
  const { list } = useSyncExternalStore(subscribe, runtimesNow);
  const chosen = useRef(agent);
  chosen.current = agent;
  useEffect(() => {
    if (!snap.list || Date.now() - snap.at >= FOCUS_GAP_MS) void checkRuntimes();
    return followRuntimes(() => chosen.current);
  }, []);
  return { runtimes: list, recheck: checkRuntimes };
}
