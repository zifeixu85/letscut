import { describe, expect, it } from "vitest";
import { LiveHub, type LiveSocket } from "../src/server/base/live.ts";

/** src/server/base/live.ts：一条连接订多个主题 */

class Sock implements LiveSocket {
  readyState = 1;
  readonly OPEN = 1;
  readonly got: Array<Record<string, unknown>> = [];
  send(data: string) { this.got.push(JSON.parse(data) as Record<string, unknown>); }
  types() { return this.got.map((m) => m.type); }
  clear() { this.got.length = 0; }
}
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("实时推送", () => {
  it("新连接先收到 hello；订了的主题才收到，每条都带 topic；退订后不再收", () => {
    const hub = new LiveHub();
    const a = new Sock();
    hub.open(a);
    expect(a.got).toEqual([{ type: "hello", multi: true }]);
    hub.message(a, JSON.stringify({ type: "subscribe", topics: ["prj_1", "clips:s9"] }));
    hub.publish("prj_1", { type: "task", task: { id: "t1" } });
    hub.publish("clips:s9", { type: "job", job: { id: "j1" } });
    hub.publish("prj_2", { type: "task", task: { id: "t2" } });
    expect(a.got.slice(1)).toEqual([{ type: "task", topic: "prj_1", task: { id: "t1" } }, { type: "job", topic: "clips:s9", job: { id: "j1" } }]);
    hub.message(a, JSON.stringify({ type: "unsubscribe", topics: ["prj_1"] }));
    a.clear();
    hub.publish("prj_1", { type: "task" });
    expect(a.got).toEqual([]);
  });

  it("旧连接照旧：一个主题，算一个窗口，收得到 peers", () => {
    const hub = new LiveHub();
    const a = new Sock();
    const b = new Sock();
    hub.open(a, "prj_1");
    hub.open(b, "prj_1");
    expect(a.got.at(-1)).toMatchObject({ type: "peers", projectId: "prj_1", count: 2, topic: "prj_1" });
    hub.publish("prj_1", { type: "project" });
    expect(b.types()).toContain("project");
    hub.message(b, JSON.stringify({ subscribe: "prj_2" }));
    expect(a.got.at(-1)).toMatchObject({ type: "peers", count: 1 });
    hub.close(a);
    expect(hub.windows("prj_1")).toBe(0);
  });

  it("新连接只按 presence 算窗口：工作台页订了项目主题也不算", () => {
    const hub = new LiveHub();
    const editor = new Sock();
    const workbench = new Sock();
    hub.open(editor);
    hub.open(workbench);
    hub.message(workbench, JSON.stringify({ type: "subscribe", topics: ["prj_1"] }));
    hub.message(editor, JSON.stringify({ type: "subscribe", topics: ["prj_1"] }));
    expect(hub.windows("prj_1")).toBe(0);
    hub.message(editor, JSON.stringify({ type: "presence", project: "prj_1" }));
    expect(hub.windows("prj_1")).toBe(1);
    expect(workbench.got.at(-1)).toMatchObject({ type: "peers", count: 1 });
    const old = new Sock();
    hub.open(old, "prj_1");
    expect(hub.windows("prj_1")).toBe(2);
    hub.message(editor, JSON.stringify({ type: "presence", project: null }));
    expect(hub.windows("prj_1")).toBe(1);
    hub.close(old);
    expect(hub.windows("prj_1")).toBe(0);
  });

  it("changed：同一主题 100 ms 内只发一次，rev 往上走", async () => {
    const hub = new LiveHub();
    const a = new Sock();
    hub.open(a);
    hub.message(a, JSON.stringify({ type: "subscribe", topics: ["clips:s9"] }));
    a.clear();
    hub.changed("clips:s9");
    hub.changed("clips:s9");
    hub.changed("clips:s9");
    await tick(150);
    hub.changed("clips:s9");
    await tick(150);
    expect(a.got.map((m) => [m.type, m.topic])).toEqual([["changed", "clips:s9"], ["changed", "clips:s9"]]);
    expect(Number(a.got[1]!.rev)).toBeGreaterThan(Number(a.got[0]!.rev));
  });

  it("坏的消息、关掉的连接都不出错", () => {
    const hub = new LiveHub();
    const a = new Sock();
    hub.open(a);
    expect(() => hub.message(a, "{ not json")).not.toThrow();
    expect(() => hub.message(a, JSON.stringify({ type: "subscribe", topics: "prj_1" }))).not.toThrow();
    a.readyState = 3;
    hub.message(a, JSON.stringify({ type: "subscribe", topics: ["prj_1"] }));
    expect(() => hub.publish("prj_1", { type: "task" })).not.toThrow();
    hub.close(a);
    expect(hub.sockets()).toEqual([]);
  });
});
