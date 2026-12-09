import { afterAll, describe, expect, it, vi } from "vitest";

const toolCalls = vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-window-gate-test-${process.pid}`;
  return [] as Array<{ name: string; window?: boolean }>;
});

// what /api/tools hands a tool, without running it
vi.mock("../src/server/tools.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/server/tools.ts")>()),
  callTool: async (name: string, _input: unknown, ctx: { window?: boolean }) => {
    toolCalls.push({ name, window: ctx.window });
    return {};
  },
}));

import { rm } from "node:fs/promises";
import { createApp } from "../src/server/app.ts";
import { readSettings, type Services } from "../src/server/services.ts";
import { WINDOW_HEADER, fromWindow, guardedChanges, hasWindowSecret, setWindowSecret } from "../src/server/window-gate.ts";

// Only the app window may spend or widen the AI's reach (只在窗口里确认): a local program
// such as the AI's own shell can send the client header, but not the window secret.
describe("window-only actions", () => {
  const services = { invalidateLibrary() {}, jobs: { busy: () => false } } as unknown as Services;
  const app = createApp(services, () => {});
  const SECRET = "a".repeat(64);
  const put = (body: unknown, headers: Record<string, string> = {}) =>
    app.request("http://127.0.0.1:4719/api/settings", { method: "PUT", headers: { host: "127.0.0.1:4719", "x-aicut-client": "1", "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  afterAll(async () => { await rm(process.env.AICUT_HOME!, { recursive: true, force: true }); });

  it("knows a window request only by the secret", () => {
    expect(hasWindowSecret()).toBe(false);
    expect(fromWindow(SECRET)).toBe(false);
    setWindowSecret("too short");
    expect(hasWindowSecret()).toBe(false);
    setWindowSecret(`${SECRET}\n`);
    expect(hasWindowSecret()).toBe(true);
    expect(fromWindow(SECRET)).toBe(true);
    expect(fromWindow("b".repeat(64))).toBe(false);
    expect(fromWindow(SECRET.slice(1))).toBe(false);
    expect(fromWindow(undefined)).toBe(false);
  });

  it("lists only the guarded settings a patch really changes", async () => {
    const now = await readSettings();
    expect(guardedChanges(now, { theme: "light", generationMaxPerDay: now.generationMaxPerDay })).toEqual([]);
    expect(guardedChanges(now, { generationMaxPerDay: 5000, aiAccess: "limited", codexPath: "/tmp/x" })).toEqual(["aiAccess", "codexPath", "generationMaxPerDay"]);
  });

  it("lets ordinary settings through, but limits, permissions and program paths only from the window", async () => {
    expect((await put({ theme: "light" })).status).toBe(200);
    const refused = await put({ generationMaxPerDay: 5000 });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "window_only", fields: ["generationMaxPerDay"] });
    expect((await put({ codexPath: "/tmp/not-codex" }, { [WINDOW_HEADER]: "b".repeat(64) })).status).toBe(403);
    expect((await readSettings()).generationMaxPerDay).not.toBe(5000);
    const fromTheWindow = await put({ generationMaxPerDay: 5000 }, { [WINDOW_HEADER]: SECRET });
    expect(fromTheWindow.status).toBe(200);
    expect((await readSettings()).generationMaxPerDay).toBe(5000);
    // sending a guarded field with its current value changes nothing, so it needs no window
    expect((await put({ generationMaxPerDay: 5000, theme: "dark" })).status).toBe(200);
  });

  it("tells a tool a person clicked in the window only when the request carries the secret", async () => {
    const call = (headers: Record<string, string> = {}) =>
      app.request("http://127.0.0.1:4719/api/tools/create_voiceover", { method: "POST", headers: { host: "127.0.0.1:4719", "x-aicut-client": "1", "content-type": "application/json", ...headers }, body: "{}" });
    await call();
    await call({ [WINDOW_HEADER]: "b".repeat(64) });
    await call({ [WINDOW_HEADER]: SECRET });
    expect(toolCalls).toEqual([
      { name: "create_voiceover", window: false },
      { name: "create_voiceover", window: false },
      { name: "create_voiceover", window: true },
    ]);
  });

  it("says in health whether this server holds a window secret", async () => {
    const r = await app.request("http://127.0.0.1:4719/api/health", { headers: { host: "127.0.0.1:4719" } });
    expect(await r.json()).toMatchObject({ app: "ai-cut", window: true });
  });

  it("dev servers may turn the gate off", () => {
    process.env.AICUT_WINDOW_GATE = "off";
    try { expect(fromWindow(undefined)).toBe(true); } finally { delete process.env.AICUT_WINDOW_GATE; }
    expect(fromWindow(undefined)).toBe(false);
  });
});
