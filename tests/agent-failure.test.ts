import { describe, expect, it } from "vitest";
import { claudeLineError, codexLineError, explainFailure, failureKind, type Reported } from "../src/server/agent-failure.ts";
import { wordsIn } from "../src/server/base/words.ts";

const claude = (...lines: Array<Record<string, unknown>>): Reported[] => lines.flatMap((l) => claudeLineError(l) ?? []);
const codex = (...lines: Array<Record<string, unknown>>): Reported[] => lines.flatMap((l) => codexLineError(l) ?? []);
const loginSentence = (name: string, command: string) => wordsIn("zh", "models.loginFailed", { name, command });

/** log lines a CLI prints on stderr on any run: they mention auth, a login, an API key */
const NOISY_STDERR = [
  "2026-11-16T05:12:01.123Z INFO codex_core::auth: loaded ChatGPT login from keyring",
  "2026-11-16T05:12:01.456Z WARN mcp: aicut tool generate_video: platform api key missing",
  "sign in state: ok",
].join("\n");

describe("what a failed turn ran into", () => {
  it("Claude Code's own code for a login that no longer works", () => {
    const r = claude(
      { type: "assistant", error: "authentication_failed", message: { content: [] } },
      { type: "result", is_error: true, result: "Failed to authenticate: OAuth session expired and could not be refreshed" },
    );
    expect(failureKind(r, "")).toBe("login");
    expect(explainFailure("claude", r, "")).toBe(loginSentence("Claude Code", "claude auth login"));
  });

  it("Codex's failed turn: its token could not be refreshed", () => {
    const r = codex({ type: "turn.failed", error: { message: "Your access token could not be refreshed because your refresh token has expired. Please log out and sign in again." } });
    expect(failureKind(r, "")).toBe("login");
    expect(explainFailure("codex", r, "")).toBe(loginSentence("Codex", "codex login"));
  });

  it("a 401 the CLI reports is a login failure", () => {
    expect(failureKind(codex({ type: "turn.failed", error: { message: "unexpected status 401 Unauthorized: Missing bearer" } }), "")).toBe("login");
    expect(failureKind(claude({ type: "result", is_error: true, result: "Invalid API key · Please run /login" }), "")).toBe("login");
  });

  it("with nothing reported, stderr is read for sentences that can only mean the login", () => {
    expect(failureKind([], "Error: OAuth session expired and could not be refreshed")).toBe("login");
    expect(failureKind([], "request failed: 401 Unauthorized")).toBe("login");
    expect(failureKind([], "Not logged in · Please run /login")).toBe("login");
  });

  describe("not a login problem, whatever the logs mention", () => {
    it("the CLI reported another reason (a dropped stream); stderr talks about auth and an API key", () => {
      const r = codex(
        { type: "error", message: "Reconnecting... 2/5 (stream disconnected before completion)" },
        { type: "turn.failed", error: { message: "stream disconnected before completion: error sending request" } },
      );
      expect(failureKind(r, NOISY_STDERR)).toBe("other");
      const text = explainFailure("codex", r, NOISY_STDERR);
      expect(text).toContain("stream disconnected before completion");
      expect(text).not.toContain("codex login");
    });

    it("Claude Code reported an overloaded service", () => {
      const r = claude({ type: "assistant", error: "overloaded", message: { content: [] } }, { type: "result", is_error: true, result: "API Error: 529 Overloaded" });
      expect(failureKind(r, NOISY_STDERR)).toBe("other");
      expect(explainFailure("claude", r, NOISY_STDERR)).toContain("API Error: 529 Overloaded");
    });

    it("nothing reported: stderr has auth, login and api key in its log lines, the cause is the network", () => {
      const stderr = `${NOISY_STDERR}\nError: connection reset by peer`;
      expect(failureKind([], stderr)).toBe("other");
      expect(explainFailure("codex", [], stderr)).toContain("connection reset by peer");
    });

    it("a tool's API key error on stderr is not the AI's login", () => {
      expect(failureKind([], "Error: the platform rejected the api key for generate_video (login to the platform console)")).toBe("other");
    });

    it("an error line that does not end the turn (an MCP server that did not start) is not read as broadly as the CLI's own", () => {
      const r = codex({ type: "error", message: "MCP client for `aicut` failed to start: handshake auth step timed out" });
      expect(failureKind(r, "")).toBe("other");
    });
  });

  describe("limits", () => {
    it("the CLI's own rate limit", () => {
      expect(failureKind(claude({ type: "assistant", error: "rate_limit", message: { content: [] } }), "")).toBe("limit");
      expect(failureKind(codex({ type: "turn.failed", error: { message: "You've hit your usage limit. Try again later." } }), "")).toBe("limit");
    });

    it("other limits in the logs are not the AI's", () => {
      expect(failureKind([], "warn: file size limit exceeded while writing cache\nerror: failed to separate audio")).toBe("other");
      expect(failureKind([], "quota of the disk cache reached")).toBe("other");
    });
  });
});
