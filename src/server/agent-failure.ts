import { AppError } from "./base/app-error.ts";
import { serverLang, wordsIn } from "./base/words.ts";
import type { AgentId } from "./runtimes.ts";

export const AGENT_NAME: Record<AgentId, string> = { codex: "Codex", claude: "Claude Code" };

/**
 * The command that signs a local AI in again, run in a terminal. For Claude Code it is `claude auth login`: plain
 * `claude` opens a session where the user still has to find /login.
 */
export const LOGIN_COMMAND: Record<AgentId, string> = { codex: "codex login", claude: "claude auth login" };

/**
 * Telling a login that no longer works from any other failure. Sending the user to log in again when the cause was
 * something else (a dropped stream, a tool's API key, the network) points the wrong way, so the reading is narrow:
 * - Claude Code names the cause itself on an assistant line (`error`): its code decides.
 * - The error the CLI reported as ending the turn (Claude Code's result with is_error, Codex's turn.failed) is its
 *   own statement about the model's API: read with REPORTED_*.
 * - Anything else (Codex error lines that did not end the turn, an MCP server that did not start; stderr, which carries
 *   log lines that mention auth, logins and API keys on any run) only with sentences that can mean nothing else.
 * When unsure the failure is told with its reason.
 */
const CLAUDE_CODES: Record<string, FailureKind> = { authentication_failed: "login", rate_limit: "limit" };
const REPORTED_LOGIN = /failed to authenticate|authentication.?(failed|error)|not logged in|please run \/login|oauth|refresh token|access token|log out and sign in|sign in again|log in again|invalid api key|\b401\b|unauthori[sz]ed/i;
const REPORTED_LIMIT = /rate.?limit|usage limit|limit reached|quota|\b429\b/i;
const PLAIN_LOGIN = /oauth session expired|could not be refreshed|refresh token (has )?expired|refresh token was (already used|rejected)|not logged in|please run \/login|\b401 unauthori[sz]ed|status(?: code)?:? 401\b/i;
const PLAIN_LIMIT = /rate limit (reached|exceeded)|usage limit reached|\b429 too many requests|status(?: code)?:? 429\b/i;

export type FailureKind = "login" | "limit" | "other";

/** An error the AI reported in its own output (stdout): its words, whether it ended the turn, Claude Code's code for it. */
export interface Reported { text: string; ends: boolean; code?: string }

/** A Claude Code stream-json line that reports an error: an assistant line with an error code, a result with is_error. */
export function claudeLineError(ev: Record<string, unknown>): Reported | undefined {
  if (ev.type === "assistant" && typeof ev.error === "string" && ev.error) return { text: ev.error, ends: false, code: ev.error };
  if (ev.type === "result" && ev.is_error === true) {
    const text = typeof ev.result === "string" && ev.result.trim() ? ev.result : typeof ev.subtype === "string" ? ev.subtype : "error";
    return { text, ends: true };
  }
  return undefined;
}

/** A `codex exec --json` line that reports an error: an error line (it may still recover), a failed turn. */
export function codexLineError(ev: Record<string, unknown>): Reported | undefined {
  if (ev.type === "error" && typeof ev.message === "string") return { text: ev.message, ends: false };
  if (ev.type === "turn.failed") {
    const message = (ev.error as { message?: unknown } | undefined)?.message;
    return { text: typeof message === "string" && message ? message : "turn.failed", ends: true };
  }
  return undefined;
}

/** Every error the AI reported in its JSON lines. */
export function reportedIn(agent: AgentId, stdout: string): Reported[] {
  const read = agent === "codex" ? codexLineError : claudeLineError;
  return stdout.split("\n").flatMap((line) => {
    const l = line.trim();
    if (!l.startsWith("{")) return [];
    try {
      const err = read(JSON.parse(l) as Record<string, unknown>);
      return err ? [err] : [];
    } catch {
      return []; // a line that is not JSON is not a report
    }
  });
}

/** Login, limit or anything else, by the most direct word on it (see CLAUDE_CODES above). */
export function failureKind(reported: readonly Reported[], stderr: string): FailureKind {
  const coded = reported.find((r) => r.code && CLAUDE_CODES[r.code]);
  if (coded) return CLAUDE_CODES[coded.code!]!;
  const ending = reported.filter((r) => r.ends).map((r) => r.text).join("\n");
  if (ending) return REPORTED_LOGIN.test(ending) ? "login" : REPORTED_LIMIT.test(ending) ? "limit" : "other";
  const rest = [...reported.map((r) => r.text), stderr].join("\n");
  return PLAIN_LOGIN.test(rest) ? "login" : PLAIN_LIMIT.test(rest) ? "limit" : "other";
}

/** The lines that say why: the error that ended the turn, else the other reports, else stderr; the last three. */
function reasonOf(reported: readonly Reported[], stderr: string): string {
  const ending = reported.filter((r) => r.ends && !r.code).map((r) => r.text);
  const rest = reported.filter((r) => !r.code).map((r) => r.text);
  const from = ending.length ? ending.join("\n") : rest.length ? rest.join("\n") : stderr;
  return from.split("\n").map((s) => s.trim()).filter((s) => s && !/^\d{4}-\d\d-\d\dT/.test(s)).slice(-3).join("\n");
}

/** The chat's sentence for a failed turn, in the app's language: signing in and limits in words, anything else with its reason. */
export function explainFailure(agent: AgentId, reported: readonly Reported[], stderr: string): string {
  const lang = serverLang();
  const name = AGENT_NAME[agent];
  const kind = failureKind(reported, stderr);
  if (kind === "login") return wordsIn(lang, "models.loginFailed", { name, command: LOGIN_COMMAND[agent] });
  if (kind === "limit") return wordsIn(lang, "models.limitFailed", { name });
  const reason = reasonOf(reported, stderr);
  return reason ? wordsIn(lang, "models.runFailed", { name, reason }) : wordsIn(lang, "models.runFailedUnknown", { name });
}

/**
 * A one-off call that failed on signing in or a limit, by what the AI reported on stdout (stderr is not read here).
 * A refused login is remembered like a chat turn's (noteLoginRefused). Nothing for any other failure, which keeps the
 * error it had.
 */
export function knownFailure(agent: AgentId, stdout: string): AppError | undefined {
  const reported = reportedIn(agent, stdout);
  if (!reported.length) return undefined;
  const kind = failureKind(reported, "");
  if (kind === "login") {
    noteLoginRefused(agent);
    return new AppError("models.loginFailed", { name: AGENT_NAME[agent], command: LOGIN_COMMAND[agent] }, { status: 500 });
  }
  if (kind === "limit") return new AppError("models.limitFailed", { name: AGENT_NAME[agent] }, { status: 500 });
  return undefined;
}

/**
 * The AIs whose last turn (or one-off call) was refused for its login. `claude auth status` only says whether a login
 * is stored, not whether it still works (an expired refresh token still reads 「logged in」), so without this the page
 * shows a usable AI and every turn fails. src/server/runtimes.ts reports such an AI as not signed in. The page's own
 * checks (focus, polling, the menu) do not clear it, or a stored dead login would turn it green again within seconds:
 * only a turn that goes through, or the user asking to check again (「重新检测」, /api/runtimes?retry=1), does.
 * Kept in memory: a restart forgets it.
 */
const refused = new Set<AgentId>();

export function noteLoginRefused(agent: AgentId): void {
  refused.add(agent);
}

export function noteAgentWorked(agent: AgentId): void {
  refused.delete(agent);
}

export const loginRefused = (agent: AgentId): boolean => refused.has(agent);

/** The user asked to check again: let them try. */
export function forgetRefusedLogins(): void {
  refused.clear();
}
