import { useEffect, useRef } from "react";

/**
 * 页面和本机服务之间的实时消息：一条连接、多个主题（项目 id，或工作台自己的 `clips:<sid>`）。
 * 服务端是 src/server/base/live.ts：
 *   连接 /ws → 服务端先发 { type: "hello", multi: true }
 *   页面发 { type: "subscribe" | "unsubscribe", topics: [...] }、{ type: "presence", project: id | null }
 *   服务端发的每条消息都带 topic：{ type: "task", topic, task }、{ type: "changed", topic, rev }、project / job / chat……
 * 等 hello 最多 1.5 秒；老的服务端不发 hello，就退回每个主题一条 /ws?project=<主题>（它按连接数算窗口）。
 * 断线后 500 ms → 8 s 退避重连；每次连上，对每个主题调一次 onOpen（useJobs 用它 GET 全量，编辑器用它补项目）。
 *
 * 「这个项目在另一个窗口开着」只按 presence 算：只有编辑页调 setPresence。工作台页订项目主题看任务不算窗口。
 */

export interface LiveMessage { type: string; topic?: string; [k: string]: unknown }

interface Sub { on: (m: LiveMessage) => void; onOpen?: () => void }

const HELLO_WAIT = 1500;

const subs = new Map<string, Set<Sub>>();
const legacy = new Map<string, { ws: WebSocket | null; retry: number; timer: ReturnType<typeof setTimeout> | null }>();
let mode: "unknown" | "multi" | "legacy" = "unknown";
let shared: WebSocket | null = null;
let sharedOpen = false;
let sharedRetry = 500;
let presence: string | null = null;

const wsUrl = (q = "") => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws${q}`;

function deliver(topic: string, m: LiveMessage) {
  for (const s of subs.get(topic) ?? []) s.on(m);
}
function opened(topic: string) {
  for (const s of subs.get(topic) ?? []) s.onOpen?.();
}
function send(m: unknown) {
  if (mode === "multi" && sharedOpen) shared?.send(JSON.stringify(m));
}

// ── old servers: one connection per topic ──
function openLegacy(topic: string) {
  if (mode !== "legacy" || legacy.has(topic)) return;
  const slot = { ws: null as WebSocket | null, retry: 500, timer: null as ReturnType<typeof setTimeout> | null };
  legacy.set(topic, slot);
  const connect = () => {
    const ws = new WebSocket(wsUrl(`?project=${encodeURIComponent(topic)}`));
    slot.ws = ws;
    ws.onopen = () => { slot.retry = 500; opened(topic); };
    ws.onmessage = (ev) => { try { deliver(topic, { ...(JSON.parse(String(ev.data)) as LiveMessage), topic }); } catch { /* not ours */ } };
    ws.onclose = () => {
      if (legacy.get(topic) !== slot) return;
      slot.timer = setTimeout(connect, slot.retry);
      slot.retry = Math.min(8000, slot.retry * 2);
    };
  };
  connect();
}

function closeLegacy(topic: string) {
  const slot = legacy.get(topic);
  if (!slot) return;
  legacy.delete(topic);
  if (slot.timer) clearTimeout(slot.timer);
  slot.ws?.close();
}

// ── the one shared connection ──
function openShared() {
  if (shared || mode === "legacy" || typeof WebSocket === "undefined") return;
  const ws = new WebSocket(wsUrl());
  shared = ws;
  sharedOpen = false;
  let hello = false;
  const wait = setTimeout(() => {
    if (hello || shared !== ws || !sharedOpen) return;
    // connected, but no hello: an older server
    mode = "legacy";
    shared = null;
    ws.close();
    for (const t of subs.keys()) openLegacy(t);
  }, HELLO_WAIT);
  ws.onopen = () => { sharedOpen = true; };
  ws.onmessage = (ev) => {
    let m: LiveMessage;
    try { m = JSON.parse(String(ev.data)) as LiveMessage; } catch { return; }
    if (m.type === "hello") {
      hello = true;
      clearTimeout(wait);
      if (m.multi !== true) return;
      mode = "multi";
      sharedRetry = 500;
      if (subs.size) ws.send(JSON.stringify({ type: "subscribe", topics: [...subs.keys()] }));
      if (presence) ws.send(JSON.stringify({ type: "presence", project: presence }));
      for (const t of subs.keys()) opened(t);
      return;
    }
    if (typeof m.topic === "string") deliver(m.topic, m);
  };
  ws.onclose = () => {
    clearTimeout(wait);
    if (shared !== ws) return;
    shared = null;
    sharedOpen = false;
    if (!subs.size && !presence) return; // nobody listening: reconnect when someone subscribes
    setTimeout(openShared, sharedRetry);
    sharedRetry = Math.min(8000, sharedRetry * 2);
  };
}

/** Listen to one topic; returns the function that stops listening. */
export function subscribe(topic: string, on: (m: LiveMessage) => void, onOpen?: () => void): () => void {
  const sub: Sub = { on, onOpen };
  const first = !subs.has(topic);
  if (first) subs.set(topic, new Set());
  subs.get(topic)!.add(sub);
  if (mode === "legacy") openLegacy(topic);
  else {
    openShared();
    if (mode === "multi" && sharedOpen) {
      if (first) send({ type: "subscribe", topics: [topic] });
      onOpen?.();
    }
  }
  return () => {
    const set = subs.get(topic);
    set?.delete(sub);
    if (set && set.size === 0) {
      subs.delete(topic);
      send({ type: "unsubscribe", topics: [topic] });
      closeLegacy(topic);
    }
  };
}

/** The editor page says which project it has open (null: none). Only this counts as「另一个窗口」. */
export function setPresence(project: string | null): void {
  presence = project;
  if (mode !== "legacy") openShared();
  send({ type: "presence", project });
}

/** React: listen to a topic while mounted (null = nothing). onOpen runs after every (re)connect. */
export function useTopic(topic: string | null, on: (m: LiveMessage) => void, onOpen?: () => void): void {
  const live = useRef({ on, onOpen });
  live.current = { on, onOpen };
  useEffect(() => {
    if (!topic) return;
    return subscribe(topic, (m) => live.current.on(m), () => live.current.onOpen?.());
  }, [topic]);
}

/** React: reload page data when the topic says its data changed (several changes within waitMs: one reload). */
export function useChanged(topic: string | null, reload: () => void, waitMs = 300): void {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const live = useRef(reload);
  live.current = reload;
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  useTopic(topic, (m) => {
    if (m.type !== "changed" || timer.current) return;
    timer.current = setTimeout(() => { timer.current = null; live.current(); }, waitMs);
  });
}
