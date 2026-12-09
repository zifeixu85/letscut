import { vi } from "vitest";
// keep the app's data folder in a temp dir (set before any module reads it): these tests write settings
const env = vi.hoisted(() => {
  const before = process.env.AICUT_HOME;
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-structured-login-test-${process.pid}`;
  return { before, out: { lines: [] as unknown[], stderr: "", code: 1 } };
});

// the CLI is not started: the stand-in prints what the real one prints, then fails the way run() does on a non-zero exit
vi.mock("../src/server/process.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/server/process.ts")>();
  const { AppError } = await import("../src/server/base/app-error.ts");
  const run = async (cmd: string, _args: string[], opts: { onStdout?: (d: string) => void; check?: boolean } = {}) => {
    const stdout = env.out.lines.map((l) => `${JSON.stringify(l)}\n`).join("");
    opts.onStdout?.(stdout);
    if ((opts.check ?? true) && env.out.code !== 0) throw new AppError("errors.programFailed", { program: "claude", code: env.out.code }, { detail: `${cmd} 退出码 ${env.out.code}: ${env.out.stderr}`, status: 500 });
    return { stdout, stderr: env.out.stderr, code: env.out.code };
  };
  return { ...real, run };
});

import { mkdir, rm } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { wordsIn } from "../src/server/base/words.ts";
import { writeSettings } from "../src/server/services.ts";
import { runStructured } from "../src/server/structured.ts";

const EXPIRED = "Failed to authenticate: OAuth session expired and could not be refreshed";
const Answer = z.object({ ok: z.boolean() });

describe("a one-off AI call refused because the login is no longer good", () => {
  beforeAll(async () => {
    await mkdir(process.env.AICUT_HOME!, { recursive: true });
  });
  afterAll(async () => {
    await rm(process.env.AICUT_HOME!, { recursive: true, force: true });
    if (env.before === undefined) delete process.env.AICUT_HOME; else process.env.AICUT_HOME = env.before;
  });

  it("Claude Code: the error says how to log in again, not the CLI's English sentence", async () => {
    await writeSettings({ agent: "claude", claudePath: process.execPath });
    env.out = {
      lines: [
        { type: "system", subtype: "init", session_id: "ses_x" },
        { type: "assistant", error: "authentication_failed", message: { role: "assistant", content: [{ type: "text", text: EXPIRED }] } },
        { type: "result", subtype: "success", is_error: true, result: EXPIRED },
      ],
      stderr: "",
      code: 1,
    };
    await expect(runStructured("翻译字幕", Answer)).rejects.toThrow(wordsIn("zh", "models.loginFailed", { name: "Claude Code", command: "claude auth login" }));
  });

  it("Codex: its failed turn on stdout is read too", async () => {
    await writeSettings({ agent: "codex", codexPath: process.execPath, codexModel: "model-for-test" });
    env.out = {
      lines: [
        { type: "thread.started", thread_id: "thr_x" },
        { type: "turn.failed", error: { message: "Your access token could not be refreshed because your refresh token has expired. Please log out and sign in again." } },
      ],
      stderr: "",
      code: 1,
    };
    await expect(runStructured("翻译字幕", Answer)).rejects.toThrow(wordsIn("zh", "models.loginFailed", { name: "Codex", command: "codex login" }));
  });

  it("any other failure keeps the error it had", async () => {
    await writeSettings({ agent: "codex", codexPath: process.execPath, codexModel: "model-for-test" });
    env.out = { lines: [{ type: "thread.started", thread_id: "thr_y" }], stderr: "boom", code: 2 };
    await expect(runStructured("翻译字幕", Answer)).rejects.toMatchObject({ key: "errors.programFailed" });
  });
});
