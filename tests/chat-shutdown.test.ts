import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { AgentHub, type ChatFile } from "../src/server/agent.ts";
import { writeSettings } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";

/**
 * 对话跑到一半服务端被停下（桌面壳退出、按 PID 停后台），对话记录不能丢（真 Codex、真 Claude 各撞到一次：
 * chat.json 关之前 1677 字节，关之后 0 字节，连归档的历史对话一起没了）。
 * 起一个替身服务端（tests/fixtures/chat-shutdown-server.ts，真的收尾流程 + AgentHub），让慢的假 AI 说一句话后接着干活，
 * 这时只给服务端发 SIGTERM；服务端退出后看盘上的 chat.json，再用一个新的 AgentHub 读回来（就像下次启动）。
 */

const box = mkdtempSync(join(tmpdir(), "aicut-chat-shutdown-"));
const TSX = join(process.cwd(), "node_modules/.bin/tsx");
const FIXTURE = join(process.cwd(), "tests/fixtures/chat-shutdown-server.ts");
const servers: ChildProcess[] = [];
const pids = new Set<number>();

afterAll(() => {
  // whatever happened: nothing this file started stays on the machine (the stand-in AI is in a group of its own)
  for (const pid of pids) { try { process.kill(pid, "SIGKILL"); } catch { /* ended */ } }
  for (const s of servers) s.kill("SIGKILL");
  rmSync(box, { recursive: true, force: true });
});

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (ok: () => boolean, ms: number): Promise<void> => {
  const t0 = Date.now();
  while (!ok()) { if (Date.now() - t0 > ms) throw new Error(`${ms} ms 里没等到`); await new Promise((r) => setTimeout(r, 50)); }
};

/** a project with a conversation and an archived one, as a project that has been used for a while */
async function seedProject(root: string): Promise<{ id: string; dir: string }> {
  const store = new ProjectStore(join(root, "projects"));
  const { id } = await store.create("中途关掉");
  const dir = store.projectDir(id);
  const at = "2026-11-13T08:00:00.000Z";
  const chat: ChatFile = {
    id: "chat_now", sessions: {},
    messages: [
      { id: "msg_u0", role: "user", text: "先把字幕加上", at },
      { id: "msg_a0", role: "assistant", text: "字幕加好了", at },
    ],
    archived: [{ id: "chat_old", title: "上周那次", at, sessions: {}, messages: [{ id: "msg_old", role: "user", text: "上周的话", at }] }],
  };
  writeFileSync(join(dir, "chat.json"), JSON.stringify(chat, null, 1));
  return { id, dir };
}

/** the slow stand-in AI: one line in Codex's format, then it keeps working until it is stopped */
function slowCli(): string {
  const cli = join(box, "slow-ai.sh");
  writeFileSync(cli, `#!/bin/sh
printf '{"type":"thread.started","thread_id":"th_slow"}\\n'
printf '{"type":"item.completed","item":{"id":"m1","type":"agent_message","text":"先看一下素材"}}\\n'
echo $$ >> '${join(box, "ai.pids")}'
sleep 30
`);
  chmodSync(cli, 0o755);
  return cli;
}

describe("对话跑到一半停服务端", { timeout: 40_000 }, () => {
  it("chat.json 完整：之前的消息、归档的对话、这一轮的问题和说到一半的回答都在；这一轮标成被中断，下次启动读得回来", async () => {
    const root = join(box, "home");
    const { id: project, dir } = await seedProject(root);
    const out = join(box, "out.json");
    const server = spawn(TSX, [FIXTURE], {
      env: { ...process.env, AICUT_HOME: root, ROOT: root, PROJECT: project, CLI: slowCli(), OUT: out, GRACE: "2000" },
      stdio: ["ignore", "ignore", "pipe"],
    });
    servers.push(server);
    let stderr = "";
    server.stderr!.setEncoding("utf8").on("data", (d: string) => { stderr += d; });
    await until(() => existsSync(out), 20_000).catch((e: unknown) => { throw new Error(`${String(e)}\n${stderr}`); });
    for (const p of readFileSync(join(box, "ai.pids"), "utf8").trim().split("\n")) pids.add(Number(p));
    const { server: pid } = JSON.parse(readFileSync(out, "utf8")) as { server: number };
    pids.add(pid);

    process.kill(pid, "SIGTERM");
    await until(() => !alive(pid), 10_000);

    const file = join(dir, "chat.json");
    expect(statSync(file).size, "chat.json 不能是空的").toBeGreaterThan(0);
    const saved = JSON.parse(readFileSync(file, "utf8")) as ChatFile;
    expect(saved.archived?.map((a) => a.title)).toEqual(["上周那次"]);
    expect(saved.messages.map((m) => m.text).slice(0, 3)).toEqual(["先把字幕加上", "字幕加好了", "把开头剪短一点"]);
    const reply = saved.messages[3]!;
    expect(reply.pending, "停服务时这一轮就收好了尾").toBeFalsy();
    expect(reply.text).toContain("先看一下素材");
    expect(reply.text).toContain("这一轮被中断了，可以重新发送");
    expect(reply.text, "不是用户自己按的停止").not.toContain("（已停止）");
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp")), "没有留下写了一半的临时文件").toEqual([]);

    // the next start: a new hub reads it back as it is
    const again = await new AgentHub(new ProjectStore(join(root, "projects"))).history(project);
    expect(again.messages).toHaveLength(4);
    expect(again.archived).toHaveLength(1);
  });

  it("停下时：排着队的消息不发出去（和对话一起存着），新消息不收，这一轮标成被中断", async () => {
    await writeSettings({ agent: "codex", codexPath: slowCli(), codexModel: "model-for-test" });
    const root = join(box, "home2");
    const store = new ProjectStore(join(root, "projects"));
    const hub = new AgentHub(store);
    const { id } = await store.create("排队");
    const spoke = new Promise<void>((done) => hub.on("event", (e) => { if (e.type === "chat" && e.message.text.includes("先看一下")) done(); }));
    await hub.send(id, { text: "第一句" }, "codex");
    await spoke;
    for (const p of readFileSync(join(box, "ai.pids"), "utf8").trim().split("\n")) pids.add(Number(p));
    expect(await hub.send(id, { text: "排着的一句" }, "codex")).toHaveProperty("queued");
    const started = readFileSync(join(box, "ai.pids"), "utf8");

    await hub.stopAll(2000);
    expect(hub.isRunning(id)).toBe(false);
    await new Promise((r) => setTimeout(r, 300));
    expect(readFileSync(join(box, "ai.pids"), "utf8"), "排队的那句没有起新的一轮").toBe(started);
    await expect(hub.send(id, { text: "关的时候发" }, "codex")).rejects.toThrow(/正在关闭/);
    const saved = JSON.parse(readFileSync(join(store.projectDir(id), "chat.json"), "utf8")) as ChatFile;
    expect(saved.messages.map((m) => m.text)).toEqual(["第一句", `先看一下素材\n\n（这一轮被中断了，可以重新发送）`]);
    expect(saved.queue?.map((q) => q.text)).toEqual(["排着的一句"]);
  });
});
