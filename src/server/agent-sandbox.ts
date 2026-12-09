import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChatAccess } from "./agent-prompt.ts";
import { serverLang, wordsIn } from "./base/words.ts";
import { windowsAgentArgs, type AgentId } from "./runtimes.ts";

/**
 * What the in-app AI's own tools and shell may do (src/server/agent.ts starts it with these), and where its CLI's OS
 * sandbox holds.
 */

/** Claude Code tools the in-app agent may use besides aicut (see the spawn arguments). */
export const CLAUDE_READ_TOOLS = ["Read", "Glob", "Grep", "Bash"] as const;
/** 开放: Claude's own file tools too, but only inside its working folder (the rule is relative to its cwd). */
export const CLAUDE_OPEN_TOOLS = ["Write(./**)", "Edit(./**)"] as const;
/**
 * The shell is sandboxed by the OS: reads anywhere, writes only in its working folder, no way to opt out.
 * 开放 lets it reach the network (install packages, fetch tools); 受限 keeps it offline.
 */
export function claudeSandbox(access: ChatAccess): string {
  return JSON.stringify({ sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false, ...(access === "open" ? { network: { allowedDomains: ["*"] } } : {}) } });
}
/**
 * Whether the AI's shell runs inside its CLI's OS sandbox here. Not on Windows: Claude Code's sandbox is macOS and Linux
 * only, and Codex's workspace-write is not checked on native Windows. Without it the shell could change the user's
 * media or unseal what DPAPI keeps for this user (base/keychain.ts). So there Claude gets no shell and Codex runs
 * read-only, until a check on a real Windows shows the sandbox holds.
 */
export const shellSandboxed = (platform: NodeJS.Platform = process.platform): boolean => platform !== "win32";

/** What Claude may use to read: with the shell only where the shell is sandboxed. */
export const claudeReadTools = (platform: NodeJS.Platform = process.platform): readonly string[] =>
  shellSandboxed(platform) ? CLAUDE_READ_TOOLS : CLAUDE_READ_TOOLS.filter((t) => t !== "Bash");

/** Codex's `-s`: workspace-write where the shell is sandboxed, read-only elsewhere. */
export const codexSandboxMode = (platform: NodeJS.Platform = process.platform): string => (shellSandboxed(platform) ? "workspace-write" : "read-only");

/** Codex: workspace-write (reads anywhere, writes in its folder and temp) on new and resumed sessions; 开放 adds the network. */
export function codexSandbox(access: ChatAccess, platform: NodeJS.Platform = process.platform): string[] {
  if (!shellSandboxed(platform)) return ["-c", 'sandbox_mode="read-only"'];
  return ["-c", 'sandbox_mode="workspace-write"', "-c", `sandbox_workspace_write.network_access=${access === "open"}`];
}

/**
 * Codex on Windows: its read-only mode leans on the same sandbox nobody has checked there, and its shell stays. So no
 * Codex chat on Windows until a real Windows check (the evaluation's Z5) shows it holds; Claude, with no shell, is the
 * one AI there. Said before a turn is saved (agent.ts), and in its status (runtimes.ts).
 */
export const codexChatOffered = (platform: NodeJS.Platform = process.platform): boolean => shellSandboxed(platform);
/** what is said instead, in the app's language */
export const codexNotOffered = (): string => wordsIn(serverLang(), "models.notOnWindows");

/**
 * Claude where no OS sandbox holds it (Windows): only these built-in tools exist for it (--tools), Bash and PowerShell
 * are refused outright, and it runs in restricted mode (--restricted, Claude Code 2.1.325's help): no user, project or
 * local settings file is read (whose hooks would run outside any sandbox, whose `Bash(...)` allow rules dontAsk would
 * follow), its file tools stay in its folder, and writes to settings, git and tool configuration need a person, of
 * whom dontAsk has none. A Claude Code without --restricted stops at the unknown option: refused too. Its file tools
 * never reach `.claude/` either; and what was planted there anyway is cleared before the turn, as on a Mac
 * (agent-config-guard.ts prepareAgentFolder; Claude's own empty `.claude/.cc-writes` stays).
 */
export function claudeWindowsLockdown(access: ChatAccess, web: boolean): string[] {
  const tools = ["Read", "Glob", "Grep", ...(access === "open" ? ["Write", "Edit"] : []), ...(web ? ["WebSearch", "WebFetch"] : [])];
  return ["--tools", tools.join(","), "--disallowedTools", "Bash", "PowerShell", "Write(./.claude/**)", "Edit(./.claude/**)", "--restricted"];
}

/**
 * Windows, what a turn needs before its CLI starts (its folder was made ready before, agent-config-guard.ts
 * prepareAgentFolder): the arguments, stdin and files (runtimes.ts windowsAgentArgs), the files written. Throws when
 * the turn cannot start; agent.ts then ends it as a failed one.
 */
export async function windowsTurn(agent: AgentId, args: string[], launch: { cmd: string; pre: string[] }, cwd: string): Promise<ReturnType<typeof windowsAgentArgs>> {
  const turn = windowsAgentArgs(agent, args, { exe: launch.cmd, pre: launch.pre, instructionsFile: join(cwd, ".aicut-instructions.md") });
  for (const f of turn.files) await writeFile(f.path, f.text);
  return turn;
}
