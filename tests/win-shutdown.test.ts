import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { shutdownRoute } from "../src/server/base/shutdown.ts";
import { setWindowSecret, WINDOW_HEADER } from "../src/server/window-gate.ts";

/** POST /api/shutdown (how the desktop app stops the server on Windows, which has no SIGTERM). */

describe("the shutdown door", () => {
  setWindowSecret("s".repeat(64));
  const ask = (app: Hono, secret?: string) => app.request("/api/shutdown", { method: "POST", headers: secret ? { [WINDOW_HEADER]: secret } : {} });

  it("only the window's own secret opens it", async () => {
    const app = new Hono().post("/api/shutdown", shutdownRoute(() => async () => {}));
    expect((await ask(app)).status).toBe(403);
    expect((await ask(app, "wrong")).status).toBe(403);
  });

  it("before the server can stop itself, it says so (503), never 「ok」", async () => {
    const app = new Hono().post("/api/shutdown", shutdownRoute(() => null));
    expect((await ask(app, "s".repeat(64))).status).toBe(503);
  });

  it("then it stops, once", async () => {
    const stop = vi.fn(async () => {});
    const app = new Hono().post("/api/shutdown", shutdownRoute(() => stop));
    expect((await ask(app, "s".repeat(64))).status).toBe(200);
    await new Promise((r) => setImmediate(r));
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("with the window gate off (development) it still needs the window's own secret", async () => {
    const was = process.env.AICUT_WINDOW_GATE;
    process.env.AICUT_WINDOW_GATE = "off";
    try {
      const app = new Hono().post("/api/shutdown", shutdownRoute(() => async () => {}));
      expect((await ask(app)).status).toBe(403);
      expect((await ask(app, "s".repeat(64))).status).toBe(200);
    } finally {
      if (was === undefined) delete process.env.AICUT_WINDOW_GATE; else process.env.AICUT_WINDOW_GATE = was;
    }
  });
});
