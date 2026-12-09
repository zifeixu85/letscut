import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentHub, type ChatFile } from "../src/server/agent.ts";
import { ProjectStore } from "../src/server/store.ts";

/**
 * 读不出来的 chat.json 不当成空对话再盖掉：挪到一边（带时间的名字），对话里说一句，原文件不动。
 */

let root: string;
let store: ProjectStore;
let hub: AgentHub;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "aicut-chat-unreadable-"));
  store = new ProjectStore(join(root, "projects"));
  hub = new AgentHub(store);
});
afterAll(() => rm(root, { recursive: true, force: true }));

const project = async (chatBody: string): Promise<{ id: string; dir: string }> => {
  const { id } = await store.create("读不出来");
  const dir = store.projectDir(id);
  writeFileSync(join(dir, "chat.json"), chatBody);
  return { id, dir };
};
const setAside = (dir: string) => readdirSync(dir).filter((f) => f.startsWith("chat.json.unreadable-"));

describe("读不出来的对话记录", () => {
  for (const [what, body] of [["0 字节（写到一半被掐断）", ""], ["写了一半的 JSON", '{"messages":[{"id":"m'], ["不是对话的样子", '{"messages":3}']] as const) {
    it(`${what}：挪到一边、原样保留，对话里说一句；之后存盘不碰它`, async () => {
      const { id, dir } = await project(body);
      const chat = await hub.history(id);
      expect(chat.messages).toHaveLength(1);
      expect(chat.messages[0]!.text).toMatch(/^上次的对话记录读不出来，原文件已另存为「chat\.json\.unreadable-\d{8}-\d{6}」/);
      const kept = setAside(dir);
      expect(kept).toHaveLength(1);
      expect(readFileSync(join(dir, kept[0]!), "utf8"), "原文件一个字节都不改").toBe(body);
      // the line is in the chat file itself: the page shows it like any message, also after a restart
      const again = await new AgentHub(store).history(id);
      expect(again.messages.map((m) => m.text)).toEqual(chat.messages.map((m) => m.text));
      await hub.note(id, "之后的一句");
      expect((await hub.history(id)).messages.map((m) => m.text).at(-1)).toBe("之后的一句");
      expect(readFileSync(join(dir, kept[0]!), "utf8")).toBe(body);
      expect(setAside(dir)).toHaveLength(1);
    });
  }

  it("同时读两次：只另存一份，两边看到的是同一句话", async () => {
    const { id, dir } = await project("");
    const [a, b] = await Promise.all([hub.history(id), hub.history(id)]);
    expect(setAside(dir)).toHaveLength(1);
    expect(a.messages[0]!.id).toBe(b.messages[0]!.id);
    a.messages.push({ id: "x", role: "user", text: "改 a 不影响 b", at: "" });
    expect(b.messages).toHaveLength(1);
  });

  it("读得出来的照常读：没有 sessions 的老文件也算，不另存", async () => {
    const chat: Omit<ChatFile, "sessions"> = { messages: [{ id: "m1", role: "user", text: "老文件", at: "2026-11-01T00:00:00.000Z" }] };
    const { id, dir } = await project(JSON.stringify(chat));
    const read = await hub.history(id);
    expect(read.messages.map((m) => m.text)).toEqual(["老文件"]);
    expect(read.sessions).toEqual({});
    expect(setAside(dir)).toEqual([]);
    expect(existsSync(join(dir, "chat.json"))).toBe(true);
  });
});
