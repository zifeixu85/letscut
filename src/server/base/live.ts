import { nextRev } from "./rev.ts";

/**
 * 实时推送：一条连接订多个主题（前端 src/web/ui/live.ts）。
 *
 * - 新连接 `GET /ws`（不带 project）：先发 `{ type: "hello", multi: true }`；页面发 `subscribe` / `unsubscribe`
 *   （主题集合加减）和 `presence`（这个窗口开着哪个项目，只有编辑页发，null 是离开）。
 * - 旧连接 `GET /ws?project=<主题>`（和 `{ subscribe: "<主题>" }`）照旧：一条连接一个主题，它也算一个窗口。
 * - 每条推送都带 `topic`。「这个项目在另一个窗口也开着」：旧连接按连接数、新连接只按 presence 算。
 * - `changed(topic)`：一个主题的页面数据写了盘（工作台会话文件、分镜板），同一主题 100 ms 内只发最后一次，带递增 rev。
 */

/** what the hub needs of a socket (the ws library's WebSocket fits) */
export interface LiveSocket {
  readonly readyState: number;
  readonly OPEN: number;
  send(data: string): void;
}

interface Multi { topics: Set<string>; presence: string | null }

const CHANGED_MS = 100;

export class LiveHub {
  private readonly legacy = new Map<LiveSocket, string>();
  private readonly multi = new Map<LiveSocket, Multi>();
  private readonly revs = new Map<string, number>();
  private readonly pendingChanged = new Map<string, ReturnType<typeof setTimeout>>();

  /** A socket opened. `project`: the `?project=` of an old connection; undefined for a new one. */
  open(ws: LiveSocket, project?: string): void {
    if (project !== undefined) {
      this.legacy.set(ws, project);
      this.peers(project);
      return;
    }
    this.multi.set(ws, { topics: new Set(), presence: null });
    this.sendTo(ws, { type: "hello", multi: true });
  }

  /** A frame from the page. Malformed ones are ignored (they come from our own pages; nothing to answer). */
  message(ws: LiveSocket, raw: string): void {
    let m: { type?: string; topics?: unknown; project?: unknown; subscribe?: unknown };
    try { m = JSON.parse(raw) as typeof m; } catch { return; } // not JSON: a page bug, nothing to do here
    if (!m || typeof m !== "object") return;
    const legacy = this.legacy.get(ws);
    if (legacy !== undefined) {
      if (typeof m.subscribe === "string") {
        this.legacy.set(ws, m.subscribe);
        this.peers(legacy);
        this.peers(m.subscribe);
      }
      return;
    }
    const me = this.multi.get(ws);
    if (!me) return;
    const topics = Array.isArray(m.topics) ? m.topics.filter((t): t is string => typeof t === "string" && t.length > 0 && t.length <= 200) : [];
    if (m.type === "subscribe") {
      for (const t of topics) me.topics.add(t);
    } else if (m.type === "unsubscribe") {
      for (const t of topics) me.topics.delete(t);
    } else if (m.type === "presence") {
      const before = me.presence;
      me.presence = typeof m.project === "string" && m.project ? m.project : null;
      if (before && before !== me.presence) this.peers(before);
      if (me.presence) this.peers(me.presence);
    }
  }

  close(ws: LiveSocket): void {
    const legacy = this.legacy.get(ws);
    if (legacy !== undefined) {
      this.legacy.delete(ws);
      this.peers(legacy);
      return;
    }
    const me = this.multi.get(ws);
    this.multi.delete(ws);
    if (me?.presence) this.peers(me.presence);
  }

  /** Send to everyone on `topic`; the message gets the topic. */
  publish(topic: string, payload: object): void {
    if (!topic) return;
    const data = JSON.stringify({ ...payload, topic });
    for (const [ws, t] of this.legacy) if (t === topic) this.raw(ws, data);
    for (const [ws, me] of this.multi) if (me.topics.has(topic)) this.raw(ws, data);
  }

  /** The page data of `topic` was written: `{ type: "changed", topic, rev }`, at most once per 100 ms. */
  changed(topic: string): void {
    if (this.pendingChanged.has(topic)) return;
    const t = setTimeout(() => {
      this.pendingChanged.delete(topic);
      // clock-based: never back, also after a restart (src/server/base/rev.ts)
      const rev = nextRev(this.revs.get(topic) ?? 0);
      this.revs.set(topic, rev);
      this.publish(topic, { type: "changed", rev });
    }, CHANGED_MS);
    t.unref?.();
    this.pendingChanged.set(topic, t);
  }

  /** How many windows have this project open: old connections on it, new ones whose presence is it. */
  windows(project: string): number {
    let n = 0;
    for (const t of this.legacy.values()) if (t === project) n++;
    for (const me of this.multi.values()) if (me.presence === project) n++;
    return n;
  }

  /** every socket that is open (for the keep-alive pings) */
  sockets(): LiveSocket[] {
    return [...this.legacy.keys(), ...this.multi.keys()];
  }

  private peers(project: string): void {
    if (!project) return;
    this.publish(project, { type: "peers", projectId: project, count: this.windows(project) });
  }

  private sendTo(ws: LiveSocket, payload: object): void {
    this.raw(ws, JSON.stringify(payload));
  }

  private raw(ws: LiveSocket, data: string): void {
    if (ws.readyState === ws.OPEN) ws.send(data);
  }
}

/** The app's hub (src/server/index.ts attaches the WebSocket server to it; workbenches call `live.changed(topic)`). */
export const live = new LiveHub();
