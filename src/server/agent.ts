import { PRODUCT } from "../core/product.ts";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { signalGroup, spawnTracked } from "./process.ts";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { nanoid } from "nanoid";
import { claudeEffortArgs, codexEffortArgs, effortOf } from "../core/agent-effort.ts";
import { connectHub, projectScene, type ChatPlan, type ChatSample } from "./agent-flow.ts";
import { AGENT_INSTRUCTIONS, flowPrefix, turnRules, type ChatAccess, type ChatFlow, type ExploreSource } from "./agent-prompt.ts";
import { connectReviewHub, startReview } from "./change-review.ts";
// the proofreading tools (the transcript and the chat AI both use them)
import "./project-cost.ts";
import "./proofread.ts";
import "./readings.ts";
import { attachmentPrompt, codexImages, type ChatAttachment } from "./chat-files.ts";
import type { ModelOffer } from "./enhance/packs.ts";
import { BASE_URL, mcpLaunch } from "./config.ts";
import { skillsBrief } from "./skills/brief.ts";
import { connectSkillHub } from "./skills/turns.ts";
import { noteClaudeTurn } from "./agent-models.ts";
import { CODEX_LEAN } from "./codex-flags.ts";
import { agentEnv, launchable, resolveBinary, type AgentId } from "./runtimes.ts";
import { claudeLineError, codexLineError, explainFailure, failureKind, noteAgentWorked, noteLoginRefused, type Reported } from "./agent-failure.ts";
import { readSettings, userCodexModel } from "./services.ts";
import type { Project } from "../core/model.ts";
import type { ProjectStore, StoreEvent } from "./store.ts";
import { claudeConfigArgs, claudeGuardEnv, prepareAgentFolder } from "./agent-config-guard.ts";
import { CHAT_INTERRUPTED, ChatFiles, type ChatChoices, type ChatFile, type ChatMessage, type QueuedMessage } from "./chat-store.ts";
export { CHAT_INTERRUPTED } from "./chat-store.ts";
export type { ChatChoices, ChatFile, ChatMessage, QueuedMessage, ToolCallInfo } from "./chat-store.ts";
import { applyClaudeStepEvent, applyCodexStepEvent, chatChange, finishChatSteps } from "./chat-steps.ts";
export { toolErrorText } from "./chat-steps.ts";
import { CHAT_LABEL, claudeTokens, claudeTurnUsd, codexTokens, recordUsage, type UsageEntry } from "./usage.ts";
import { CLAUDE_OPEN_TOOLS, claudeReadTools, codexChatOffered, codexNotOffered, codexSandbox, codexSandboxMode, windowsTurn } from "./agent-sandbox.ts";

/** Stop an agent's turn: the agent and the tools it started (its process group). */
function stopAgentProcess(child: ChildProcess | null | undefined): void {
  if (!child) return;
  if (child.pid) signalGroup(child.pid, "SIGTERM");
  else child.kill("SIGTERM");
}

const chatTitle = (messages: ChatMessage[]) => {
  const first = messages.find((m) => m.role === "user");
  return (first?.text || first?.attachments?.map((a) => a.name).join("、") || "对话").replace(/\s+/g, " ").slice(0, 28);
};

/** What the user sends: text and/or attached files, and how the turn runs. */
export interface ChatInput { text: string; attachments?: ChatAttachment[]; flow?: ChatFlow; source?: ExploreSource; access?: ChatAccess }

/** A message sent while the AI was busy: it waits its turn (or interrupts the running one). */
export type SendMode = "auto" | "queue" | "now";

export type ChatEvent =
  | { type: "chat"; projectId: string; message: ChatMessage }
  | { type: "chat-state"; projectId: string; running: boolean }
  | { type: "chat-queue"; projectId: string; queue: QueuedMessage[] };

/**
 * What the agent receives for one turn. The scene and the 全自动 rules go with every message: a resumed
 * session does not re-read its instructions file.
 */
export function turnPrompt(o: { projectId: string; scene?: { id: string; name: string }; flow?: ChatFlow; source?: ExploreSource; access?: ChatAccess; interrupted?: boolean; text: string; attachments: string; skills?: string }): string {
  const head = `［项目 ${o.projectId}${o.scene ? ` · 场景风格「${o.scene.name}」（${o.scene.id}，详情 get_scene）` : ""}］`;
  const auto = o.flow === "auto";
  const body = o.text || (auto ? "（我只发了附件）照着这些附件做一条视频。" : "（我只发了附件）先看看这些附件，告诉我你看到了什么、可以怎么用；先别改片子。");
  return `${head}${flowPrefix(o.flow)}${o.interrupted ? "（我刚打断了你上一轮，先处理这条；上一轮没做完的部分按需要再继续）" : ""}${body}${o.attachments}\n\n${turnRules(o)}${o.skills ? `\n${o.skills}` : ""}`;
}

/** The turn settings worth keeping on a message or a queued item (逐步确认 is the default and is not stored). */
function turnOptions(i: { flow?: ChatFlow; source?: ExploreSource; access?: ChatAccess }): { flow?: ChatFlow; source?: ExploreSource; access?: ChatAccess } {
  return { ...(i.flow === "auto" ? { flow: i.flow, source: i.source ?? "web" } : {}), ...(i.access ? { access: i.access } : {}) };
}

/** What a turn consumed so far: tokens (reported when it ends) and the cost of paid tool calls. */
interface TurnUsage {
  /** the model it runs: as asked, then as Claude's init message says (its alias resolved) */
  model?: string;
  /** Claude: the value passed to --model ("" for its default), and whether the init message has named the model */
  asked?: string; named?: boolean;
  tokens?: Pick<UsageEntry, "input" | "cached" | "output"> | null; costs: Array<Omit<UsageEntry, "at">>;
  /** Claude's total for the whole conversation (not this turn), and the session it reported it for */
  claudeTotal?: number; session?: string;
  /** the session this turn resumed, the conversation's folder, and its turns so far */
  resumed?: string; agentDir: string; turnIds: string[];
}

// what the AI's tools and shell may do, and where its sandbox holds (src/server/agent-sandbox.ts)
export { CLAUDE_OPEN_TOOLS, CLAUDE_READ_TOOLS, claudeReadTools, claudeSandbox, codexSandbox, codexSandboxMode, shellSandboxed } from "./agent-sandbox.ts";
/** Package managers keep their caches in the agent folder: the sandbox lets the shell write only there (and temp). */
export function toolCaches(cwd: string): Record<string, string> {
  const cache = join(cwd, ".cache");
  return { XDG_CACHE_HOME: cache, npm_config_cache: join(cache, "npm"), PIP_CACHE_DIR: join(cache, "pip"), UV_CACHE_DIR: join(cache, "uv"), PNPM_HOME: join(cache, "pnpm") };
}
/** Models offered in the chat dropdown and the settings: one adapter per local AI (src/server/agent-models.ts). */
export { listAgentModels as listModels } from "./agent-models.ts";

/** Runs the user's local Codex / Claude Code as the in-app editing agent, wired to the aicut MCP tools. */
export class AgentHub extends EventEmitter {
  /** null = a turn is being set up (reserved synchronously so a double click cannot start two agents) */
  private running = new Map<string, ChildProcess | null>();
  /** bumped by reset(); a finishing turn from an older generation must not write its chat back */
  private generation = new Map<string, number>();
  private titles = new Map<string, string>();
  /** messages waiting for the running turn to finish (source of truth while the server runs) */
  private queues = new Map<string, QueuedMessage[]>();
  /** the user pressed 停止: queued messages wait for them instead of going out automatically */
  private halted = new Set<string>();
  /** the running turn is being cut short by an interrupting message */
  private interrupting = new Set<string>();
  /** the reply being written in each project, so tools can attach to it */
  private replies = new Map<string, ChatMessage>();
  /** conversations that move to another project when their turn ends (switch_project) */
  private handoffs = new Map<string, { to: string; name: string; reason?: string }>();
  /** the chat of each running turn (cards that land late are written into it, not over it) */
  private turnChats = new Map<string, ChatFile>();
  /** recently finished replies by turn: a sample that finishes after its turn still reaches its card */
  private finished = new Map<string, { projectId: string; messageId: string }>();
  /** the server is stopping (stopAll): no turn starts, a turn that ends now is kept as interrupted */
  private closing = false;
  /** each running turn's wrap-up (chat saved, usage recorded); settles when the turn has fully ended */
  private endings = new Set<Promise<void>>();
  /** each project's chat.json: written whole, an unreadable one set aside (src/server/chat-store.ts) */
  private chats: ChatFiles;

  constructor(private readonly store: ProjectStore) {
    super();
    this.chats = new ChatFiles((id) => this.store.projectDir(id));
    connectHub(this);
    connectSkillHub(this);
    connectReviewHub(this);
  }

  /**
   * The reply a tool call belongs to: by its turn (the card may be about another project, e.g. a 竖屏版 the agent
   * just made), else the reply running in that project, else the only reply running anywhere.
   */
  private replyFor(projectId: string, turnId?: string): { projectId: string; reply: ChatMessage } | null {
    if (turnId) for (const [pid, r] of this.replies) if (r.turnId === turnId) return { projectId: pid, reply: r };
    const own = this.replies.get(projectId);
    if (own) return { projectId, reply: own };
    return this.replies.size === 1 ? (([pid, r]) => ({ projectId: pid, reply: r }))([...this.replies][0]!) : null;
  }

  /** Attach a plan or sample card to the reply that asked for it; false when no in-app turn asked (plugin host). */
  attach(projectId: string, patch: { plan?: ChatPlan; sample?: ChatSample; download?: ModelOffer }, turnId?: string): boolean {
    const hit = this.replyFor(projectId, turnId);
    if (hit) {
      Object.assign(hit.reply, patch);
      this.publish(hit.projectId, hit.reply);
      return true;
    }
    const done = turnId ? this.finished.get(turnId) : undefined;
    if (!done) return false;
    void this.patchSaved(done.projectId, done.messageId, patch).catch(() => {});
    return true;
  }

  /** Update a message of a finished turn (e.g. its sample finished rendering after the turn ended). */
  private async patchSaved(projectId: string, messageId: string, patch: Partial<ChatMessage>): Promise<void> {
    const live = this.turnChats.get(projectId);
    const chat = live ?? (await this.history(projectId));
    const m = chat.messages.find((x) => x.id === messageId);
    if (!m) return;
    Object.assign(m, patch);
    if (!live) await this.save(projectId, chat); // a running turn saves its chat (with this change) when it ends
    this.publish(projectId, m);
  }

  /** reply updates of finished turns, one after another per project (each reads and writes the chat file) */
  private patching = new Map<string, Promise<unknown>>();

  /** Update the reply of a turn, running or finished (the change card's clips arrive after the turn ended). */
  patchTurn(projectId: string, turnId: string, patch: Partial<ChatMessage>): Promise<boolean> {
    const live = [...this.replies.values()].find((r) => r.turnId === turnId);
    if (live) {
      Object.assign(live, patch);
      this.publish(projectId, live);
      return Promise.resolve(true);
    }
    const run = (this.patching.get(projectId) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const chat = this.turnChats.get(projectId) ?? (await this.history(projectId));
      const m = chat.messages.find((x) => x.turnId === turnId && x.role !== "user");
      if (!m) return false;
      await this.patchSaved(projectId, m.id, patch);
      return true;
    });
    this.patching.set(projectId, run);
    return run;
  }

  /**
   * A line from the app itself, not from a turn (the 分镜 film did not come out): shown in the chat and kept
   * with it. During a turn it joins that turn's chat (saved when the turn ends); otherwise the chat file is written now.
   */
  note(projectId: string, text: string): Promise<void> {
    const message: ChatMessage = { id: `msg_${nanoid(8)}`, role: "assistant", text, at: new Date().toISOString() };
    const run = (this.patching.get(projectId) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const live = this.turnChats.get(projectId);
      const chat = live ?? (await this.history(projectId));
      chat.messages.push(message);
      if (!live) await this.save(projectId, chat);
      this.publish(projectId, message);
    });
    this.patching.set(projectId, run);
    return run;
  }

  /** Mark the running turn to hand the conversation over to `to` when it ends. */
  handOff(projectId: string, to: { id: string; name: string }, reason?: string, turnId?: string): boolean {
    const hit = this.replyFor(projectId, turnId);
    if (!hit || hit.projectId === to.id) return false;
    this.handoffs.set(hit.projectId, { to: to.id, name: to.name, reason });
    hit.reply.handoff = { direction: "out", projectId: to.id, name: to.name, reason };
    this.publish(hit.projectId, hit.reply);
    return true;
  }

  /**
   * Copy the conversation (messages and agent sessions, so Codex / Claude resume the same thread) into the target
   * project, after a divider; the target's own earlier conversation is kept in its history.
   */
  private async transfer(from: string, to: string, chat: ChatFile, reason?: string): Promise<void> {
    if (this.running.has(to)) return;
    const source = await this.store.get(from).catch(() => null);
    const target = await this.history(to);
    const archived = target.archived ?? [];
    if (target.messages.length) archived.unshift({ id: target.id ?? `chat_${nanoid(8)}`, title: target.title ?? chatTitle(target.messages), at: target.messages.at(-1)!.at, messages: target.messages, sessions: target.sessions });
    const divider: ChatMessage = {
      id: `msg_${nanoid(8)}`, role: "assistant", text: "", at: new Date().toISOString(),
      handoff: { direction: "in", projectId: from, name: source?.name ?? "原项目", reason },
    };
    const messages = [...(JSON.parse(JSON.stringify(chat.messages)) as ChatMessage[]), divider];
    const next: ChatFile = {
      id: `chat_${nanoid(8)}`, title: chat.title ?? chatTitle(chat.messages), messages, sessions: { ...chat.sessions },
      agentDir: chat.agentDir ?? join(this.store.projectDir(from), "agent"), archived: archived.slice(0, 100),
    };
    this.generation.set(to, (this.generation.get(to) ?? 0) + 1);
    await this.save(to, next);
    for (const m of messages) this.emit("event", { type: "chat", projectId: to, message: m } satisfies ChatEvent);
  }


  history(projectId: string): Promise<ChatFile> {
    return this.chats.read(projectId, this.running.has(projectId));
  }

  private async save(projectId: string, chat: ChatFile) {
    // a title the agent set mid-turn reaches whichever copy of the chat is saved next
    const title = this.titles.get(projectId);
    if (title) chat.title = title;
    const queue = this.queues.get(projectId);
    if (queue) chat.queue = queue;
    try {
      await this.chats.write(projectId, chat);
    } catch {
      // the project may have been deleted while the agent was running; chat history is best-effort
    }
  }

  isRunning(projectId: string): boolean {
    return this.running.has(projectId);
  }

  /**
   * The server is stopping (src/server/base/shutdown.ts): every running turn is stopped, and its wrap-up (the chat
   * saved, the reply marked as interrupted, usage recorded) is waited for, `graceMs` at most; an agent still there
   * then is killed and its wrap-up gets one more second. Nothing queued goes out.
   */
  async stopAll(graceMs: number): Promise<void> {
    this.closing = true;
    for (const child of this.running.values()) stopAgentProcess(child);
    if (await this.settled(Date.now() + graceMs)) return;
    for (const child of this.running.values()) if (child?.pid) signalGroup(child.pid, "SIGKILL");
    await this.settled(Date.now() + 1000);
  }

  /** true once no turn is running or wrapping up; false when `deadline` comes first */
  private async settled(deadline: number): Promise<boolean> {
    while (this.running.size || this.endings.size) {
      const left = deadline - Date.now();
      if (left <= 0) return false;
      await Promise.race([Promise.all(this.endings), new Promise((r) => setTimeout(r, Math.min(left, 100)))]);
    }
    return true;
  }

  /** The user stops the running turn; anything queued then waits for them. */
  stop(projectId: string): void {
    if (this.running.get(projectId)) this.halted.add(projectId);
    stopAgentProcess(this.running.get(projectId));
  }

  async queue(projectId: string): Promise<QueuedMessage[]> {
    if (!this.queues.has(projectId)) this.queues.set(projectId, (await this.history(projectId)).queue ?? []);
    return this.queues.get(projectId)!;
  }

  private async setQueue(projectId: string, queue: QueuedMessage[]): Promise<void> {
    this.queues.set(projectId, queue);
    this.emit("event", { type: "chat-queue", projectId, queue } satisfies ChatEvent);
    // a running turn saves its chat (with the queue) when it ends; otherwise save now
    if (!this.running.has(projectId)) await this.save(projectId, await this.history(projectId));
  }

  async updateQueued(projectId: string, id: string, text: string): Promise<void> {
    await this.setQueue(projectId, (await this.queue(projectId)).map((q) => (q.id === id ? { ...q, text } : q)));
  }

  async removeQueued(projectId: string, id: string): Promise<void> {
    await this.setQueue(projectId, (await this.queue(projectId)).filter((q) => q.id !== id));
  }

  /** Send a queued message now: it interrupts the running turn, or starts right away. */
  async sendQueuedNow(projectId: string, id: string): Promise<ChatMessage | { queued: QueuedMessage }> {
    const queue = await this.queue(projectId);
    const item = queue.find((q) => q.id === id);
    if (!item) throw new Error("这条排队消息已经发出或删除了");
    await this.setQueue(projectId, queue.filter((q) => q.id !== id));
    return this.send(projectId, item, item.agent, item.model, "now");
  }

  /**
   * After a turn: the next queued message goes out by itself — unless the user stopped the turn or it failed,
   * then the queue waits (an interrupting message always goes).
   */
  private async dispatchNext(projectId: string, opts: { held: boolean }): Promise<void> {
    if (this.running.has(projectId)) return;
    const queue = await this.queue(projectId);
    const next = queue[0];
    if (!next || (opts.held && !next.interrupt)) return;
    await this.setQueue(projectId, queue.slice(1));
    try {
      await this.send(projectId, next, next.agent, next.model, "auto", next.interrupt);
    } catch (e) {
      // could not start (e.g. agent missing): put it back and hold the queue
      this.halted.add(projectId);
      await this.setQueue(projectId, [{ ...next, interrupt: false }, ...(await this.queue(projectId))]);
      console.error("queued message failed to start:", e);
    }
  }

  /** Attach clickable options to the reply being written; false when no in-app turn is running (plugin host). */
  offerChoices(projectId: string, choices: ChatChoices): boolean {
    const reply = this.replies.get(projectId);
    if (!reply) return false;
    reply.choices = choices;
    this.publish(projectId, reply);
    return true;
  }

  /** Name the current conversation (shown in the history list). */
  async setTitle(projectId: string, title: string): Promise<void> {
    this.titles.set(projectId, title);
    if (!this.running.has(projectId)) await this.save(projectId, await this.history(projectId));
  }

  /** Start a new conversation; the current one is kept in the project's chat history. */
  async reset(projectId: string): Promise<void> {
    this.generation.set(projectId, (this.generation.get(projectId) ?? 0) + 1);
    this.stop(projectId);
    // a new conversation starts with an empty queue
    this.queues.set(projectId, []);
    this.emit("event", { type: "chat-queue", projectId, queue: [] } satisfies ChatEvent);
    const chat = await this.history(projectId);
    this.titles.delete(projectId);
    const archived = chat.archived ?? [];
    if (chat.messages.length) archived.unshift({ id: chat.id ?? `chat_${nanoid(8)}`, title: chat.title ?? chatTitle(chat.messages), at: chat.messages.at(-1)!.at, messages: chat.messages, sessions: chat.sessions });
    await this.save(projectId, { id: `chat_${nanoid(8)}`, messages: [], sessions: {}, archived: archived.slice(0, 100) });
  }

  /** The current conversation (first, flagged) followed by archived ones. */
  async listArchived(projectId: string): Promise<Array<{ id: string; title: string; at: string; count: number; current?: boolean }>> {
    const chat = await this.history(projectId);
    const current = chat.messages.length ? [{ id: chat.id ?? "current", title: chat.title ?? chatTitle(chat.messages), at: chat.messages.at(-1)!.at, count: chat.messages.length, current: true }] : [];
    return [...current, ...(chat.archived ?? []).map((a) => ({ id: a.id, title: a.title, at: a.at, count: a.messages.length }))];
  }

  /** Re-open an archived conversation (the current one is archived in its place); agent sessions resume too. */
  async restore(projectId: string, chatId: string): Promise<ChatFile> {
    if (this.running.has(projectId)) throw new Error("AI 正在执行，请先停止");
    const chat = await this.history(projectId);
    const archived = chat.archived ?? [];
    const hit = archived.find((a) => a.id === chatId);
    if (!hit) throw new Error("找不到这段对话");
    const rest = archived.filter((a) => a.id !== chatId);
    if (chat.messages.length) rest.unshift({ id: chat.id ?? `chat_${nanoid(8)}`, title: chat.title ?? chatTitle(chat.messages), at: chat.messages.at(-1)!.at, messages: chat.messages, sessions: chat.sessions });
    this.titles.delete(projectId);
    this.queues.set(projectId, []);
    this.emit("event", { type: "chat-queue", projectId, queue: [] } satisfies ChatEvent);
    const next: ChatFile = { id: hit.id, title: hit.title, messages: hit.messages, sessions: hit.sessions, archived: rest };
    this.generation.set(projectId, (this.generation.get(projectId) ?? 0) + 1);
    await this.save(projectId, next);
    return next;
  }

  /**
   * Send a message. While a turn runs it is queued ("auto" / "queue") and goes out when the turn ends, or with
   * "now" it interrupts the running turn and is sent first (the conversation and its context continue).
   */
  async send(projectId: string, input: ChatInput, agentOverride?: AgentId, modelOverride?: string, mode: SendMode = "auto", interrupted = false): Promise<ChatMessage | { queued: QueuedMessage }> {
    if (this.closing) throw new Error(`${PRODUCT.name}正在关闭，这条消息没有发出去`);
    const attachments = input.attachments?.length ? input.attachments : undefined;
    if (this.running.has(projectId)) {
      const item: QueuedMessage = { id: `q_${nanoid(8)}`, text: input.text, at: new Date().toISOString(), agent: agentOverride, model: modelOverride, ...(attachments ? { attachments } : {}), ...turnOptions(input) };
      const queue = await this.queue(projectId);
      if (mode === "now") {
        // goes first; the running turn stops and the close handler sends it
        await this.setQueue(projectId, [{ ...item, interrupt: true }, ...queue.map((q) => ({ ...q, interrupt: false }))]);
        this.interrupting.add(projectId);
        stopAgentProcess(this.running.get(projectId));
      } else await this.setQueue(projectId, [...queue, item]);
      return { queued: item };
    }
    this.halted.delete(projectId);
    this.running.set(projectId, null);
    try {
      return await this.start(projectId, { text: input.text, attachments, ...turnOptions(input) }, agentOverride, modelOverride, interrupted);
    } catch (e) {
      if (this.running.get(projectId) === null) this.running.delete(projectId);
      throw e;
    }
  }

  private async start(projectId: string, input: ChatInput, agentOverride?: AgentId, modelOverride?: string, interrupted = false): Promise<ChatMessage> {
    const { text, attachments = [], flow, source } = input;
    const gen = this.generation.get(projectId) ?? 0;
    const settings = await readSettings();
    // the permission level is one setting for the whole app; a message may still name its own
    const access: ChatAccess = input.access ?? settings.aiAccess;
    const auto = { ...turnOptions(input), access };
    const agent = agentOverride ?? settings.agent;
    const effort = effortOf(settings.reasoningEffort);
    const bin = await resolveBinary(agent);
    if (!bin) throw new Error(agent === "codex" ? "没有找到本机 Codex，请在设置中检测或指定路径" : "没有找到本机 Claude Code，请在设置中检测或指定路径");
    // refused before anything is saved: Codex where it is not offered yet (Windows), a .cmd it cannot start (runtimes.ts)
    if (agent === "codex" && !codexChatOffered()) throw new Error(codexNotOffered());
    const launch = launchable(bin);

    const chat = await this.history(projectId);
    const turnId = `turn_${nanoid(8)}`;
    const user: ChatMessage = { id: `msg_${nanoid(8)}`, role: "user", text, at: new Date().toISOString(), turnId, ...(attachments.length ? { attachments } : {}), ...auto };
    const reply: ChatMessage = { id: `msg_${nanoid(8)}`, role: "assistant", text: "", at: user.at, agent, effort, turnId, tools: [], changes: [], ...auto, pending: true };
    chat.messages.push(user, reply);
    this.replies.set(projectId, reply);
    this.turnChats.set(projectId, chat);
    await this.save(projectId, chat);
    this.emit("event", { type: "chat", projectId, message: user } satisfies ChatEvent);
    this.publish(projectId, reply);
    this.emit("event", { type: "chat-state", projectId, running: true } satisfies ChatEvent);

    // a conversation handed over from another project keeps that project's agent folder: sessions resume there
    const cwd = chat.agentDir && existsSync(chat.agentDir) ? chat.agentDir : join(this.store.projectDir(projectId), "agent");
    try { await prepareAgentFolder(cwd, dirname(this.store.projectDir(projectId))); } catch (e) { return this.failBeforeStart(projectId, chat, reply, gen, e instanceof Error ? e.message : String(e)); }
    const { scene, brief } = await projectScene(this.store, projectId);
    await writeFile(join(cwd, "AGENTS.md"), `${AGENT_INSTRUCTIONS}\n\n当前项目 id：${projectId}\n${brief ? `\n${brief}\n` : ""}`);
    const mcpEnv = { AICUT_URL: BASE_URL, AICUT_AUTHOR: agent, AICUT_TURN: turnId, AICUT_SURFACE: "app" };
    const mcp = mcpLaunch();
    const mcpEnvAll = { ...mcpEnv, ...mcp.env };
    const prompt = turnPrompt({ projectId, scene, flow, source, access, interrupted, text, attachments: attachmentPrompt(attachments, agent), skills: await skillsBrief({ text, turnId }) });
    const session = chat.sessions[agent];

    let args: string[];
    // what this turn consumed: tokens at the end, and what paid tools cost on the way (src/server/usage.ts)
    const used: TurnUsage = {
      model: (agent === "codex" ? modelOverride || settings.codexModel || userCodexModel() : modelOverride || settings.claudeModel) || undefined,
      ...(agent === "claude" ? { asked: modelOverride || settings.claudeModel || "" } : {}),
      costs: [], resumed: session, agentDir: cwd, turnIds: chat.messages.flatMap((m) => (m.turnId ? [m.turnId] : [])),
    };
    if (agent === "codex") {
      const model = modelOverride || settings.codexModel || userCodexModel();
      const cfg = [
        "-c", `mcp_servers.aicut.command=${JSON.stringify(mcp.command)}`,
        "-c", `mcp_servers.aicut.args=${JSON.stringify(mcp.args)}`,
        "-c", `mcp_servers.aicut.env=${tomlInline(mcpEnvAll)}`,
        "-c", "mcp_servers.aicut.tool_timeout_sec=1800",
        // aicut tools only touch the project through typed, undoable ops, so they are pre-approved
        "-c", 'mcp_servers.aicut.default_tools_approval_mode="approve"',
        "-c", 'approval_policy="never"',
        ...codexEffortArgs(effort),
        ...codexSandbox(access),
        // our config is ignored (--ignore-user-config), so live web search has to be switched on here
        ...(settings.webAccess ? ["-c", 'web_search="live"'] : ["-c", 'web_search="disabled"']),
        ...(model ? ["-m", model] : []),
      ];
      const images = codexImages(attachments).map((f) => `--image=${f}`);
      const common = ["--json", "--ignore-user-config", "--skip-git-repo-check", ...CODEX_LEAN, ...cfg, ...images];
      // workspace-write: the shell reads anywhere and may write scratch files in the agent folder only
      args = session ? ["exec", "resume", ...common, "--", session, prompt] : ["exec", ...common, "-s", codexSandboxMode(), "-C", cwd, "--", prompt];
    } else {
      const mcpConfig = JSON.stringify({ mcpServers: { aicut: { command: mcp.command, args: mcp.args, env: mcpEnvAll } } });
      args = ["-p", prompt, "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--mcp-config", mcpConfig, "--strict-mcp-config",
        // dontAsk refuses every tool not listed here. Reading is open (attachments, the user's own folders, a
        // knowledge base); the shell runs in Claude Code's OS sandbox: it reads anywhere but writes only in the
        // agent folder (开放 adds the network and Write/Edit scoped to that folder), so the project changes
        // only through aicut tools and the user's files stay read-only
        "--allowedTools", "mcp__aicut", ...claudeReadTools(), ...(access === "open" ? CLAUDE_OPEN_TOOLS : []), ...(settings.webAccess ? ["WebSearch", "WebFetch"] : []), "--permission-mode", "dontAsk",
        ...claudeConfigArgs(access, settings.webAccess, cwd), "--append-system-prompt", `${AGENT_INSTRUCTIONS}\n当前项目 id：${projectId}${brief ? `\n${brief}` : ""}`,
        ...claudeEffortArgs(effort),
        ...((modelOverride || settings.claudeModel) ? ["--model", (modelOverride || settings.claudeModel)!] : []), ...(session ? ["--resume", session] : [])];
    }

    // the project as the turn found it and as it left it: the change card compares them (src/server/change-review.ts)
    let seen: Project | null = await this.store.get(projectId).catch(() => null);
    // in a process group of its own (src/server/process.ts): stopping the turn, or the server stopping, also ends the
    // tools it started
    // Windows: a .cmd shim runs via its script, the prompt on stdin, Claude's instructions in a file (agent-sandbox.ts); else as before
    let viaStdin: Awaited<ReturnType<typeof windowsTurn>> | null = null;
    try {
      viaStdin = process.platform === "win32" ? await windowsTurn(agent, args, launch, cwd) : null;
    } catch (e) {
      return this.failBeforeStart(projectId, chat, reply, gen, e instanceof Error ? e.message : String(e));
    }
    const argv = [...launch.pre, ...(viaStdin?.args ?? args)];
    const spawnOptions = { cwd, env: { ...agentEnv(bin, toolCaches(cwd)), ...launch.env, ...(agent === "claude" ? claudeGuardEnv() : {}) } };
    const child = viaStdin
      ? spawnTracked(launch.cmd, argv, { ...spawnOptions, stdio: ["pipe", "pipe", "pipe"] })
      : spawnTracked(launch.cmd, argv, { ...spawnOptions, stdio: ["ignore", "pipe", "pipe"] });
    if (viaStdin) child.stdin?.on("error", () => {}).end(viaStdin.input); // EPIPE when the CLI is gone first: "close" ends the turn
    this.running.set(projectId, child);
    let ended!: () => void;
    const ending = new Promise<void>((r) => { ended = r; });
    this.endings.add(ending);
    // the server began stopping while this turn was being set up
    if (this.closing) stopAgentProcess(child);
    child.on("error", (err) => {
      // e.g. EACCES / ENOENT on a misconfigured binary: "close" still follows and finalizes the turn
      stderr = `${stderr}\n${err.message}`;
    });
    let buffer = "";
    let stderr = "";
    let streamed = "";
    // errors the AI reported in its own output (an expired login comes this way, not on stderr)
    const reported: Reported[] = [];
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
      buffer += d;
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith("{")) continue;
        let ev: Record<string, unknown>;
        try { ev = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
        const err = agent === "codex" ? codexLineError(ev) : claudeLineError(ev);
        if (err) reported.push(err);
        if (agent === "codex") this.onCodexEvent(ev, chat, reply, used);
        else streamed = this.onClaudeEvent(ev, chat, reply, streamed, used);
        this.publish(projectId, reply);
      }
    });
    child.stderr.setEncoding("utf8").on("data", (d: string) => { stderr = (stderr + d).slice(-4000); });

    let turnBefore: Project | null = null;
    let turnAfter: Project | null = null;
    const onChange = (e: StoreEvent) => {
      if (e.project.id === projectId) {
        if (e.tx?.turnId === turnId) {
          turnBefore ??= seen;
          turnAfter = e.project;
        }
        seen = e.project;
      }
      if (e.tx?.turnId === turnId) {
        reply.changes = [...(reply.changes ?? []), chatChange(e.tx, e.reason)];
        this.publish(projectId, reply);
      }
    };
    this.store.on("change", onChange);

    child.on("close", async (code, signal) => {
      let recorded: Promise<void> = Promise.resolve();
      try {
        this.store.off("change", onChange);
        this.running.delete(projectId);
        const cutByMessage = this.interrupting.delete(projectId);
        if (this.replies.get(projectId) === reply) this.replies.delete(projectId);
        if (this.turnChats.get(projectId) === chat) this.turnChats.delete(projectId);
        this.finished.set(turnId, { projectId, messageId: reply.id });
        if (this.finished.size > 50) this.finished.delete(this.finished.keys().next().value!);
        reply.pending = false;
        reply.doneAt = new Date().toISOString();
        if (used.model) reply.model = used.model;
        recorded = this.recordTurn(projectId, agent, turnId, used);
        const closing = this.closing;
        // Codex exits normally when stopped, so the marker follows what happened, not the exit signal
        const stopped = cutByMessage || this.halted.has(projectId) || Boolean(signal);
        const failed = code !== 0 || reported.some((r) => r.ends);
        finishChatSteps(reply.tools, stopped || closing || failed ? "error" : "done");
        // the server stopping is not the user's 停止: the turn can simply be sent again
        if (closing) reply.text = `${reply.text}\n\n${CHAT_INTERRUPTED}`.trim();
        else if (stopped) reply.text = `${reply.text}\n\n${cutByMessage ? "（被新消息打断）" : "（已停止）"}`.trim();
        else {
          // the reply is empty, or holds nothing but the error the AI reported (its own sentence, in English)
          const own = reply.text.trim();
          const nothingSaid = !own || reported.some((r) => r.text.trim() === own);
          if (failed && nothingSaid) {
            reply.role = "error";
            reply.text = explainFailure(agent, reported, stderr);
            // its status says signed in, its login does not work: the status says so until a turn goes through
            if (failureKind(reported, stderr) === "login") noteLoginRefused(agent);
            const said = [...reported.map((r) => r.text), stderr].join("\n");
            if (code !== null && session && /session|thread|not found|No conversation/i.test(said)) delete chat.sessions[agent];
          } else if (!failed) noteAgentWorked(agent);
        }
        if ((this.generation.get(projectId) ?? 0) === gen) await this.save(projectId, chat);
        const handoff = this.handoffs.get(projectId);
        this.handoffs.delete(projectId);
        if (handoff && (this.generation.get(projectId) ?? 0) === gen) await this.transfer(projectId, handoff.to, chat, handoff.reason).catch((e) => console.error("chat hand-over failed:", e));
        this.publish(projectId, reply);
        this.emit("event", { type: "chat-state", projectId, running: false } satisfies ChatEvent);
        // stopping: no change card (it renders clips) and nothing queued goes out; the queue is saved with the chat
        if (closing) return;
        if (turnBefore && turnAfter && !handoff) void startReview(this.store, projectId, turnId, turnBefore, turnAfter);
        if ((this.generation.get(projectId) ?? 0) === gen) {
          const held = !cutByMessage && (this.halted.has(projectId) || reply.role === "error");
          void this.dispatchNext(projectId, { held });
        }
      } finally {
        await recorded;
        this.endings.delete(ending);
        ended();
      }
    });
    return reply;
  }

  /** A turn saved and announced that cannot start after all (Windows: windowsTurn said no): ended as a failed one. */
  private async failBeforeStart(projectId: string, chat: ChatFile, reply: ChatMessage, gen: number, why: string): Promise<ChatMessage> {
    this.running.delete(projectId);
    if (this.replies.get(projectId) === reply) this.replies.delete(projectId);
    if (this.turnChats.get(projectId) === chat) this.turnChats.delete(projectId);
    Object.assign(reply, { role: "error", text: why, pending: false, doneAt: new Date().toISOString() });
    if ((this.generation.get(projectId) ?? 0) === gen) await this.save(projectId, chat);
    this.publish(projectId, reply);
    this.emit("event", { type: "chat-state", projectId, running: false } satisfies ChatEvent);
    return reply;
  }

  private publish(projectId: string, message: ChatMessage) {
    this.emit("event", { type: "chat", projectId, message: {
      ...message,
      tools: message.tools?.map((t) => ({ ...t })),
      changes: message.changes?.map((c) => ({ ...c })),
      choices: message.choices && { ...message.choices, options: message.choices.options.map((o) => ({ ...o })) },
      plan: message.plan && { ...message.plan, items: message.plan.items.map((x) => ({ ...x })) },
      sample: message.sample && { ...message.sample },
      generation: message.generation && { ...message.generation },
      skillsUsed: message.skillsUsed?.map((u) => ({ ...u })),
      skillCards: message.skillCards?.map((c) => ({ ...c })),
      handoff: message.handoff && { ...message.handoff },
      review: message.review && structuredClone(message.review),
    } } satisfies ChatEvent);
  }

  /** Write what a turn consumed to the project's usage ledger (never fails the turn). */
  private async recordTurn(projectId: string, agent: AgentId, turnId: string, used: TurnUsage): Promise<void> {
    const dir = this.store.projectDir(projectId);
    try {
      if (used.tokens) {
        const { claudeTotal: total, session, resumed, agentDir, turnIds } = used;
        // the conversation's folder is in the project it started in, which may not be this one
        const usd = total ? { usd: await claudeTurnUsd({ total, session, resumed, agentDir, turnIds, ledgers: [dirname(agentDir), dir] }), runningUsd: total } : {};
        await recordUsage(dir, { kind: "agent", source: agent, model: used.model, ...used.tokens, ...usd, label: CHAT_LABEL, turnId });
      }
      for (const c of used.costs) await recordUsage(dir, { ...c, turnId });
    } catch (e) {
      console.error("usage not recorded:", e);
    }
  }

  private onCodexEvent(ev: Record<string, unknown>, chat: ChatFile, reply: ChatMessage, used: TurnUsage) {
    if (ev.type === "thread.started" && typeof ev.thread_id === "string") chat.sessions.codex = ev.thread_id;
    if (ev.type === "turn.completed") used.tokens = codexTokens(ev.usage as Record<string, unknown> | undefined) ?? used.tokens;
    const item = ev.item as { type: string; text?: string } | undefined;
    if (item?.type === "agent_message" && ev.type === "item.completed" && item.text) {
      reply.text = reply.text ? `${reply.text}\n\n${item.text}` : item.text;
    }
    const cost = applyCodexStepEvent(reply.tools!, ev, new Date().toISOString());
    if (cost) used.costs.push(cost);
  }

  private onClaudeEvent(ev: Record<string, unknown>, chat: ChatFile, reply: ChatMessage, streamed: string, used: TurnUsage): string {
    if (typeof ev.session_id === "string") chat.sessions.claude = ev.session_id;
    // the model this turn really runs, said as it starts (an alias resolved): shown at once, and remembered for the dropdown
    if (ev.type === "system" && ev.subtype === "init" && typeof ev.model === "string" && ev.model) {
      used.model = ev.model;
      used.named = true;
      reply.model = ev.model;
      void noteClaudeTurn(used.asked ?? "", ev.model, typeof ev.claude_code_version === "string" ? ev.claude_code_version : undefined).catch(() => {});
    }
    if (ev.type === "stream_event") {
      const e = ev.event as { type?: string; delta?: { type?: string; text?: string } };
      if (e.type === "content_block_delta" && e.delta?.type === "text_delta" && e.delta.text) {
        reply.text += e.delta.text;
        return streamed + e.delta.text;
      }
      if (e.type === "message_start" && reply.text && !reply.text.endsWith("\n\n")) reply.text += "\n\n";
      return streamed;
    }
    used.costs.push(...applyClaudeStepEvent(reply.tools!, ev, new Date().toISOString()));
    if (ev.type === "result") {
      used.tokens = claudeTokens(ev.usage as Record<string, unknown> | undefined) ?? used.tokens;
      if (typeof ev.total_cost_usd === "number") used.claudeTotal = ev.total_cost_usd;
      if (typeof ev.session_id === "string") used.session = ev.session_id;
      // modelUsage also lists helper models (a small one for titles): the init message's model is the turn's own
      const models = Object.keys((ev.modelUsage as Record<string, unknown> | undefined) ?? {});
      if (models[0] && !used.named) used.model = models[0];
    }
    // a result with is_error carries the CLI's error sentence: the turn's end says it in words instead
    if (ev.type === "result" && ev.is_error !== true && typeof ev.result === "string" && !reply.text.trim()) reply.text = ev.result;
    return streamed;
  }
}

function tomlInline(obj: Record<string, string>): string {
  return `{ ${Object.entries(obj).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join(", ")} }`;
}
