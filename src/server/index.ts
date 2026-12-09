import { PRODUCT } from "../core/product.ts";
import { mkdir } from "node:fs/promises";
import { serve } from "@hono/node-server";
import { WebSocketServer, type WebSocket } from "ws";
import { z } from "zod";
import { AgentHub, listModels, type ChatEvent } from "./agent.ts";
import { usageSummary } from "./usage.ts";
import { exportFolder } from "./delivery.ts";
import { projectPoster, projectStrip } from "./project-strip.ts";
import { registerTool } from "./tools.ts";
import { createApp, isLocalOrigin, sendFile } from "./app.ts";
import { getAttachment, linkFile, MAX_ATTACHMENTS, resolveAttachments, saveUpload } from "./chat-files.ts";
import { basename, join } from "node:path";
import { BUNDLED, CACHE_DIR, DATA_ROOT, HOST, JIANYING_DRAFTS, PORT } from "./config.ts";
import { registerCanvasRoutes } from "./canvas/routes.ts";
import { registerScreenRecordingRoutes } from "./recording/screen-routes.ts";
import { registerStorageRoutes } from "./storage.ts";
import { registerPendingDrafts } from "../jianying/draft.ts";
import { registerExportRoutes } from "./exports.ts";
import { registerWorkbenches } from "./workbenches.ts";
import { shutdownRoute, stopOnSignals } from "./base/shutdown.ts";
import { takeDataLock } from "./base/data-lock.ts";
import { LogFile, teeToLog } from "./base/log.ts";
import { setLangPref } from "./base/words.ts";
import { learnSystemLang } from "./system-lang.ts";
import { readSettings } from "./settings.ts";
import { migrateCacheRefs } from "./cache-migrate.ts";
import { keepProcessRecord, reapLeftovers } from "./base/leftovers.ts";
import { registerBrandRoutes } from "./brand/index.ts";
import "./graphics.ts";
import "./motion/tools.ts";
import "./recording/tools.ts";
import "./audio-gen.ts";
import "./enhance/index.ts";
import "./enhance/voices.ts";
import "./transitions/tools.ts";
import "./sound/index.ts";
import { registerProgressBarRoutes } from "./progressbar/index.ts";
import { registerCapabilityRoutes } from "./enhance/packs.ts";
import { registerPlatformRoutes } from "./platform.ts";
import { registerSkillRoutes } from "./skills/index.ts";
import { quoteSpeak, speak, voiceSetup } from "./voice.ts";
import { registerVoices } from "./voices/routes.ts";
import { probeRuntime } from "./runtimes.ts";
import { forgetRefusedLogins } from "./agent-failure.ts";
import { Jobs, Services, type Job } from "./services.ts";
import { live } from "./base/live.ts";
import { registerTaskRoutes } from "./base/tasks/routes.ts";
import { retryPendingLibrary } from "./music/library.ts";
import { TaskRunner } from "./base/tasks/runner.ts";
import type { TaskView } from "./base/tasks/types.ts";
import { ProjectStore, type StoreEvent } from "./store.ts";
import { readWindowSecretFromStdin, windowOnly } from "./window-gate.ts";
import { FINISHED } from "../core/tasks.ts";

await mkdir(DATA_ROOT, { recursive: true });
// one server per data folder (base/data-lock.ts): a second one on the same folder would write over the first's projects
const dataLock = await takeDataLock(join(DATA_ROOT, "run"), { port: PORT });
if (!dataLock.ok) {
  process.stderr.write(`${dataLock.message}\n`);
  process.exit(3);
}
process.on("exit", dataLock.release);
// what the server says goes to <data folder>/logs/server.log too (bounded, rotated): the installed app has no terminal
if (process.env.AICUT_LOG !== "off") {
  const log = new LogFile({ dir: join(DATA_ROOT, "logs") });
  teeToLog(log);
  log.line("out", `服务启动：进程 ${process.pid}，端口 ${PORT}`);
}
// the language of the server's own sentences (base/words.ts): the settings' choice, "system" = the Mac's first language
await Promise.all([learnSystemLang(), readSettings().then((s) => setLangPref(s.language), () => undefined)]);
// started by the desktop app: its window secret arrives on stdin (only that window may confirm spending)
await readWindowSecretFromStdin();
const store = new ProjectStore();
// one task runner for the app (src/server/base/tasks); tasks that are kept live in <data folder>/tasks/
const jobs = new Jobs(new TaskRunner({ dir: join(DATA_ROOT, "tasks") }));
const services = new Services(store, jobs);
const agents = new AgentHub(store);
// projects nobody has used for half an hour leave memory (the next use reads them back from disk); not one a window
// shows, a chat works in or a task is running on
const IDLE_MS = 30 * 60_000;
setInterval(() => {
  const gone = store.releaseIdle(IDLE_MS, (id) => live.windows(id) > 0 || agents.isRunning(id) || jobs.runner.list(id).some((t) => !FINISHED.has(t.status)));
  if (gone.length) process.stdout.write(`放出内存：${gone.length} 个长时间没用的项目\n`);
}, 5 * 60_000).unref();

// what this server starts is kept on disk until it exits; what a crashed one left running is stopped (base/leftovers.ts)
const RUN_DIR = join(DATA_ROOT, "run");
keepProcessRecord(RUN_DIR);
reapLeftovers(RUN_DIR).then((r) => {
  if (r.length) process.stdout.write(`结束了上次没关掉的 ${r.length} 个进程：${r.map((x) => `${basename(x.cmd)}（${x.pid}）`).join("，")}\n`);
}).catch((e: unknown) => process.stderr.write(`查上次留下的进程时出错：${String(e)}\n`));
// files projects use, moved out of the cache into each project's own folder (cache-migrate.ts, server-base.md 10.5):
// in the background, a little after start; finds nothing once everything is moved. The user's real data folder is moved
// only by the installed app (its first run there comes after he has checked the result on a copy);
// a dev server on a data folder of its own (AICUT_HOME) moves that one
if (BUNDLED || process.env.AICUT_HOME) setTimeout(() => {
  migrateCacheRefs(store).then((r) => {
    if (r.moved.length) process.stdout.write(`已把 ${r.projects} 个项目用到的 ${r.moved.length} 个生成文件从缓存收进项目自己的目录\n`);
    if (r.missing.length) process.stderr.write(`项目引用的缓存文件已经不在了（${r.missing.length} 个，原样留着）：${r.missing.map((m) => `${m.projectId} ${m.path}`).join("；")}\n`);
    if (r.failed.length) process.stderr.write(`有 ${r.failed.length} 个生成文件没能收进项目，下次启动再试：${r.failed.map((f) => `${f.projectId} ${f.path ?? ""} ${f.error}`).join("；")}\n`);
  }).catch((e: unknown) => process.stderr.write(`把生成文件收进项目时出错：${String(e)}\n`));
}, 5000).unref();
// lines from the app itself in the editor's chat (e.g. 分镜's film did not come out: where it stopped, why, 「接着做」)
services.chatNote = (projectId, text) => agents.note(projectId, text);

registerTool({
  name: "offer_choices",
  title: "给出选项",
  description: "Ask the user to pick: shows the question with clickable options in the editor's chat (2–6 options, each a short label plus an optional one-line hint; the last can be 「你来定」). Use it when a request leaves a real choice open (e.g. the user did not say which style of music, packaging or captions they want), then end your turn and wait for the answer. If it returns shown=false you are running inside another app's chat: ask there in plain text instead.",
  input: z.object({ projectId: z.string(), question: z.string().min(1).max(120), options: z.array(z.object({ label: z.string().min(1).max(24), hint: z.string().max(60).optional() })).min(2).max(6), multi: z.boolean().default(false) }),
  handler: async (_ctx, i) => ({ shown: agents.offerChoices(i.projectId, { question: i.question, options: i.options, multi: i.multi }) }),
});

registerTool({
  name: "set_conversation_title",
  title: "命名对话",
  description: "Give the current conversation a short title (shown in the chat history list), e.g. after the first request. Optional: without it the first message is used.",
  input: z.object({ projectId: z.string(), title: z.string().min(1).max(40) }),
  handler: async (_ctx, i) => {
    await agents.setTitle(i.projectId, i.title.trim());
    return { ok: true };
  },
});

// how this server stops (base/shutdown.ts), set below once everything it stops exists
let stopServer: (() => Promise<void>) | null = null;

const app = createApp(services, (a) => {
  // Windows has no SIGTERM: the desktop app asks through the window door instead (src/desktop/main.cjs)
  a.post("/api/shutdown", shutdownRoute(() => stopServer));
  registerExportRoutes(a, services);
  registerBrandRoutes(a, services);
  registerProgressBarRoutes(a, services);
  registerWorkbenches(a, services);
  registerTaskRoutes(a, jobs.runner);
  registerCapabilityRoutes(a);
  registerPlatformRoutes(a, services, agents);
  registerSkillRoutes(a, services);
  registerStorageRoutes(a, (id) => agents.isRunning(id));
  registerCanvasRoutes(a, services);
  registerScreenRecordingRoutes(a, services);
  // retry: the user asked to check again (「重新检测」), which forgets a login the last turn found dead
  a.get("/api/runtimes", async (c) => {
    if (c.req.query("retry")) forgetRefusedLogins();
    return c.json(await Promise.all([probeRuntime("codex"), probeRuntime("claude")]));
  });
  // the edited video's own pictures for the home page cards (src/server/project-strip.ts)
  a.get("/api/projects/:id/strip.jpg", async (c) => { const f = await projectStrip(store, c.req.param("id")); return f ? sendFile(c, f) : c.json({ error: "还没有画面" }, 404); });
  a.get("/api/projects/:id/poster.jpg", async (c) => { const f = await projectPoster(store, c.req.param("id")); return f ? sendFile(c, f) : c.json({ error: "还没有画面" }, 404); });
  // where finished videos are saved (setting exportDir; Downloads by default)
  a.get("/api/export-folder", async (c) => c.json(await exportFolder()));
  // what the project has consumed: AI tokens, voiceover yuan, platform credits (src/server/usage.ts)
  a.get("/api/projects/:id/usage", async (c) => c.json(await usageSummary(store.projectDir(c.req.param("id")))));
  a.get("/api/projects/:id/chat", async (c) => c.json({ ...(await agents.history(c.req.param("id"))), queue: await agents.queue(c.req.param("id")), running: agents.isRunning(c.req.param("id")) }));
  // while a turn runs: mode auto/queue waits its turn, mode now interrupts and goes first
  a.post("/api/projects/:id/chat", async (c) => {
    const body = z.object({ text: z.string().max(8000).default(""), attachments: z.array(z.string()).max(MAX_ATTACHMENTS).default([]), agent: z.enum(["codex", "claude"]).optional(), model: z.string().max(80).optional(), mode: z.enum(["auto", "queue", "now"]).default("auto"), flow: z.enum(["guided", "auto"]).optional(), source: z.enum(["styles", "web"]).optional(), access: z.enum(["open", "limited"]).optional() })
      .refine((b) => b.text.trim() || b.attachments.length, "消息不能为空").parse(await c.req.json());
    const attachments = await resolveAttachments(store.projectDir(c.req.param("id")), body.attachments);
    return c.json(await agents.send(c.req.param("id"), { text: body.text.trim(), attachments, flow: body.flow, source: body.source, access: body.access }, body.agent, body.model, body.mode));
  });
  // files for the AI: uploaded (pasted images, browser picks) or attached by path (the desktop app knows the path)
  a.post("/api/projects/:id/chat/files", async (c) => {
    const name = decodeURIComponent(c.req.header("x-file-name") ?? "");
    if (!name || !c.req.raw.body) return c.json({ error: "没有收到文件" }, 400);
    return c.json(await saveUpload(store.projectDir(c.req.param("id")), name, c.req.raw.body, Number(c.req.header("content-length") ?? 0)));
  });
  a.post("/api/projects/:id/chat/files/link", async (c) => {
    const body = z.object({ path: z.string().min(1).max(4096) }).parse(await c.req.json());
    return c.json(await linkFile(store.projectDir(c.req.param("id")), body.path));
  });
  a.get("/api/projects/:id/chat/files/:fid", async (c) => {
    const f = await getAttachment(store.projectDir(c.req.param("id")), c.req.param("fid"));
    return f ? sendFile(c, f.view ?? f.path) : c.json({ error: "文件不存在" }, 404);
  });
  a.post("/api/projects/:id/chat/queue/:qid/now", async (c) => c.json(await agents.sendQueuedNow(c.req.param("id"), c.req.param("qid"))));
  a.patch("/api/projects/:id/chat/queue/:qid", async (c) => {
    const body = z.object({ text: z.string().min(1).max(8000) }).parse(await c.req.json());
    await agents.updateQueued(c.req.param("id"), c.req.param("qid"), body.text);
    return c.json({ ok: true });
  });
  a.delete("/api/projects/:id/chat/queue/:qid", async (c) => { await agents.removeQueued(c.req.param("id"), c.req.param("qid")); return c.json({ ok: true }); });
  a.get("/api/models", async (c) => c.json(await listModels()));
  // voiceover voices: the user's own cloned voice first (when set up), then the macOS voices
  a.get("/api/voices", async (c) => c.json((await voiceSetup()).voices.map(({ id, name, lang, kind }) => ({ id, name, lang, kind }))));
  a.get("/api/voiceover", async (c) => c.json(await voiceSetup()));
  // 配音中心: every service, voice, 我的录音 and cloned voice (src/server/voices)
  registerVoices(a);
  a.post("/api/voiceover/preview", async (c) => {
    const body = z.object({ text: z.string().min(1).max(200), voice: z.string().max(120).optional(), provider: z.string().max(40).optional() }).parse(await c.req.json());
    // a paid voice is heard only from the app window (配音确认卡: a preview costs little, so no card); a line heard
    // before and the Mac's voices are free anywhere
    const q = await quoteSpeak(body.text, { voice: body.voice, provider: body.provider });
    const refused = q.paid && !q.cached ? windowOnly(c) : null;
    if (refused) return refused;
    const r = await speak(body.text, { voice: body.voice, provider: body.provider });
    return c.json({ url: `/api/voiceover/file/${basename(r.file)}`, seconds: r.seconds, voice: r.voiceName, provider: r.provider, costYuan: r.costYuan });
  });
  a.get("/api/voiceover/file/:name", (c) => {
    const name = c.req.param("name");
    return /^[a-f0-9]{16}\.wav$/.test(name) ? sendFile(c, join(CACHE_DIR, "voice", name)) : c.json({ error: "not found" }, 404);
  });
  a.get("/api/projects/:id/chat/archived", async (c) => c.json(await agents.listArchived(c.req.param("id"))));
  a.post("/api/projects/:id/chat/restore", async (c) => {
    const body = z.object({ chatId: z.string() }).parse(await c.req.json());
    const chat = await agents.restore(c.req.param("id"), body.chatId);
    return c.json({ messages: chat.messages });
  });
  a.post("/api/projects/:id/chat/stop", (c) => { agents.stop(c.req.param("id")); return c.json({ ok: true }); });
  a.delete("/api/projects/:id/chat", async (c) => { await agents.reset(c.req.param("id")); return c.json({ ok: true }); });
});

const server = serve({ fetch: app.fetch, port: PORT, hostname: HOST }, () => {
  process.stdout.write(`${PRODUCT.name} 服务已启动 http://${HOST}:${PORT}  数据目录 ${DATA_ROOT}\n`);
  // every kind is defined by now (workbenches define theirs in register): pick up what the last run left
  jobs.runner.recover().then((n) => { if (n) process.stdout.write(`继续 ${n} 个上次没做完的任务\n`); }, (e: unknown) => process.stderr.write(`恢复任务失败：${String(e)}\n`));
  // AI music that was paid for but could not be copied into the library last time (src/server/music/library.ts)
  retryPendingLibrary().then((n) => { if (n) process.stdout.write(`补存 ${n} 首 AI 音乐进音乐库\n`); }, (e: unknown) => process.stderr.write(`补存 AI 音乐失败：${String(e)}\n`));
  // 口播识别 is not started again here: cut off, it says 「上次没做完，可以重试」 (the runner, services.ts; task-runner.md 十一)
});

/**
 * Live sync (src/server/base/live.ts): a page connects to /ws and subscribes to topics (a project id, a workbench key
 * such as clips:<sid>); old pages connect to /ws?project=<topic>. Every message carries its topic.
 */
const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url ?? "/", "http://x");
  const origin = req.headers.origin;
  const host = (req.headers.host ?? "").replace(/:\d+$/, "");
  if (url.pathname !== "/ws" || !["127.0.0.1", "localhost", "[::1]"].includes(host) || (origin && !isLocalOrigin(origin))) { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => {
    alive.set(ws, true);
    ws.on("pong", () => alive.set(ws, true));
    live.open(ws, url.searchParams.has("project") ? (url.searchParams.get("project") ?? "") : undefined);
    ws.on("message", (raw) => live.message(ws, String(raw)));
    ws.on("close", () => live.close(ws));
  });
});

// keep-alive with the WebSocket's own ping (no heartbeat messages): a connection that misses one is closed
const alive = new WeakMap<WebSocket, boolean>();
const pingTimer = setInterval(() => {
  for (const ws of wss.clients) {
    if (!alive.get(ws)) { ws.terminate(); continue; }
    alive.set(ws, false);
    ws.ping();
  }
}, 30_000);
pingTimer.unref();

const broadcast = (topic: string, payload: object) => live.publish(topic, payload);

store.on("change", (e: StoreEvent) => broadcast(e.project.id, e));
jobs.on("job", (j: Job) => broadcast(j.projectId, { type: "job", job: j }));
// the same tasks in the runner's shape (TaskView), for useJobs: on the topic's own channel (a project id, or a key like clips:<sid>)
jobs.runner.on("task", (t: TaskView) => broadcast(t.topic, { type: "task", task: t }));
agents.on("event", (e: ChatEvent) => broadcast(e.projectId, e));

// drafts exported while 剪映 was open get registered as soon as it is closed
const registerTimer = setInterval(() => {
  registerPendingDrafts(JIANYING_DRAFTS).then((added) => {
    if (added.length) process.stdout.write(`已登记剪映草稿：${added.join("，")}\n`);
  }).catch(() => {});
}, 20_000);
registerTimer.unref();

// stopping: no new requests, tasks stopped or finished, every process this server started ended (base/shutdown.ts)
stopServer = stopOnSignals({ close: () => { wss.close(); server.close(); }, tasks: jobs.runner, agents });
