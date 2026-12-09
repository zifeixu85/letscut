/**
 * A project's conversation as it is kept on disk (projects/<id>/chat.json): the shapes, and reading and writing the file.
 * Written whole or not at all (the server stopping mid-save left it at 0 bytes, and the next save wrote
 * an empty conversation over every earlier one); a file that cannot be read is set aside, never read as empty.
 */
import { existsSync } from "node:fs";
import { readFile, rename } from "node:fs/promises";
import { basename, join } from "node:path";
import { nanoid } from "nanoid";
import type { ReasoningEffort } from "../core/agent-effort.ts";
import { finishChatSteps, type ChatChange, type ChatStep } from "../core/chat-steps.ts";
import type { SkillCard, SkillUse } from "../core/skills/cards.ts";
import type { ChatHandoff, ChatPlan, ChatSample } from "./agent-flow.ts";
import type { ChatAccess, ChatFlow, ExploreSource } from "./agent-prompt.ts";
import { writeAtomic } from "./base/json-file.ts";
import type { ChatReview } from "./change-review.ts";
import type { ChatAttachment } from "./chat-files.ts";
import type { ModelOffer } from "./enhance/packs.ts";
import type { AgentId } from "./runtimes.ts";

/** what a turn cut short by the server stopping says, and what one left pending by a crash says at the next start */
export const CHAT_INTERRUPTED = "（这一轮被中断了，可以重新发送）";

export type ToolCallInfo = ChatStep;

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "error";
  text: string;
  at: string;
  agent?: AgentId;
  turnId?: string;
  tools?: ToolCallInfo[];
  /** edits made during this turn (for the change card) */
  changes?: ChatChange[];
  /** what the turn changed, place by place, with before / after clips and a switch back for each (src/server/change-review.ts) */
  review?: ChatReview;
  /** options the agent offered (offer_choices); the user answers by clicking one */
  choices?: ChatChoices;
  /** a plan the user confirms before a big change (confirm_plan) */
  plan?: ChatPlan;
  /** a few-second sample clip the user approves before the full job (make_sample) */
  sample?: ChatSample;
  /** a model the AI asks to download (offer_model_download); the user decides on the card */
  download?: ModelOffer;
  /** a paid-generation card the user approves (propose_generation, src/server/generate) */
  generation?: { planId: string };
  /** Skills this turn read with read_skill, recorded by src/server/skills/turns.ts (the chat's 「用了 Skill」 line) */
  skillsUsed?: SkillUse[];
  /** Skill search results and install reviews under the reply (find_skills, propose_skill_install); the user installs there */
  skillCards?: SkillCard[];
  /** files the user sent with this message */
  attachments?: ChatAttachment[];
  /** the conversation moved to (out) or came from (in) another project */
  handoff?: ChatHandoff;
  /** sent in 自由探索 mode (the AI decides everything); unset = 逐步确认 */
  flow?: ChatFlow;
  /** 自由探索: where the approach comes from when the user named no style */
  source?: ExploreSource;
  /** what the agent's shell could do in this turn */
  access?: ChatAccess;
  /** a reply: the model and reasoning effort its turn ran with (to tell why quality moved between turns) */
  model?: string;
  effort?: ReasoningEffort;
  /** when the reply finished (the turn ended) */
  doneAt?: string;
  pending?: boolean;
}

export interface ChatChoices { question: string; options: Array<{ label: string; hint?: string }>; multi?: boolean }

export interface ArchivedChat { id: string; title: string; at: string; messages: ChatMessage[]; sessions: Partial<Record<AgentId, string>> }
export interface ChatFile {
  id?: string; title?: string; messages: ChatMessage[]; sessions: Partial<Record<AgentId, string>>; archived?: ArchivedChat[]; queue?: QueuedMessage[];
  /** working folder of the agent session; a conversation handed over from another project keeps its folder so the session resumes */
  agentDir?: string;
}

export interface QueuedMessage { id: string; text: string; at: string; agent?: AgentId; model?: string; interrupt?: boolean; attachments?: ChatAttachment[]; flow?: ChatFlow; source?: ExploreSource; access?: ChatAccess }

/** the parts of a chat file everything relies on; anything else is not a chat file (thrown, so it is set aside) */
function chatShape(raw: unknown): ChatFile {
  const ok = Boolean(raw) && typeof raw === "object" && Array.isArray((raw as { messages?: unknown }).messages);
  if (!ok) throw new Error("not a chat file");
  const chat = raw as ChatFile;
  return { ...chat, sessions: chat.sessions && typeof chat.sessions === "object" ? chat.sessions : {} };
}

/** 20261113-153012: a file name that sorts by time and says when */
const stamp = (d: Date): string => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

export class ChatFiles {
  /** a file that could not be read, being set aside (one at a time per project) */
  private settingAside = new Map<string, Promise<ChatFile>>();

  constructor(private readonly dirOf: (projectId: string) => string) {}

  path(projectId: string): string {
    return join(this.dirOf(projectId), "chat.json");
  }

  /** `running`: a turn of this project is running, so a pending reply is that turn's, not one a restart left behind */
  async read(projectId: string, running: boolean): Promise<ChatFile> {
    const f = this.path(projectId);
    const aside = this.settingAside.get(projectId);
    if (aside) return structuredClone(await aside);
    if (!existsSync(f)) return { messages: [], sessions: {} };
    let chat: ChatFile;
    try {
      chat = chatShape(JSON.parse(await readFile(f, "utf8")));
    } catch {
      // never read as an empty chat: the next save would write over it, earlier conversations and all
      return structuredClone(await this.setAside(projectId));
    }
    // a turn left pending by a server restart can never finish
    if (!running) {
      for (const m of chat.messages) if (m.pending) {
        finishChatSteps(m.tools, "error");
        Object.assign(m, { pending: false, text: m.text || CHAT_INTERRUPTED });
      }
    }
    return chat;
  }

  /** whole or not at all: a write cut short leaves the previous file, never half of one */
  write(projectId: string, chat: ChatFile): Promise<void> {
    return writeAtomic(this.path(projectId), JSON.stringify(chat, null, 1));
  }

  /** moved aside under a dated name; the conversation starts again with a line saying so */
  private setAside(projectId: string): Promise<ChatFile> {
    const known = this.settingAside.get(projectId);
    if (known) return known;
    const run = (async (): Promise<ChatFile> => {
      const f = this.path(projectId);
      // another read may have set it aside and written the new chat in the meantime: that one is not moved
      if (!existsSync(f)) return { messages: [], sessions: {} };
      try { return chatShape(JSON.parse(await readFile(f, "utf8"))); } catch { /* still unreadable: set it aside */ }
      const at = new Date();
      const kept = `${f}.unreadable-${stamp(at)}`;
      try {
        await rename(f, kept);
      } catch (e) {
        console.error(`对话记录读不出来，也没能另存（${f}）：`, e);
        return { messages: [], sessions: {} };
      }
      console.error(`对话记录读不出来，已另存为 ${kept}`);
      const chat: ChatFile = { id: `chat_${nanoid(8)}`, sessions: {}, messages: [{
        id: `msg_${nanoid(8)}`, role: "assistant", at: at.toISOString(),
        text: `上次的对话记录读不出来，原文件已另存为「${basename(kept)}」，在这个项目的文件夹里，没有删。下面从新的对话开始。`,
      }] };
      await this.write(projectId, chat).catch((e: unknown) => console.error(`新的对话记录没写进去（${f}）：`, e));
      return chat;
    })().finally(() => this.settingAside.delete(projectId));
    this.settingAside.set(projectId, run);
    return run;
  }
}
