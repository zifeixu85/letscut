#!/usr/bin/env node
/**
 * aicut MCP server (stdio). A thin proxy to the local app server so Codex, Claude Code
 * and the in-app agent share exactly one tool surface and one project history.
 */
import { PRODUCT } from "../core/product.ts";
import { spawn } from "node:child_process";
import { existsSync, openSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const BASE = process.env.AICUT_URL ?? `http://127.0.0.1:${process.env.AICUT_PORT ?? 4719}`;
const AUTHOR = process.env.AICUT_AUTHOR ?? "host";
const TURN = process.env.AICUT_TURN ?? "";
const SURFACE = process.env.AICUT_SURFACE ?? "host";
const REPO = resolve(import.meta.dirname, "../..");

interface CatalogTool { name: string; title: string; description: string; inputSchema: Record<string, unknown> }

async function healthy(): Promise<boolean> {
  try {
    const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return false;
    const body = (await r.json().catch(() => null)) as { app?: string } | null;
    if (body?.app !== "ai-cut") throw new Error(`端口被其他程序占用：${BASE}。请设置 AICUT_PORT 换一个端口。`);
    return true;
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("端口被")) throw e;
    return false;
  }
}

/** Start the local server in the background when no editor is running yet. */
async function ensureServer(): Promise<void> {
  if (await healthy()) return;
  const logDir = join(process.env.AICUT_HOME ?? join(homedir(), "Movies", PRODUCT.storage.dataDir), "logs");
  mkdirSync(logDir, { recursive: true });
  const log = openSync(join(logDir, "server.log"), "a");
  // packaged app: server.mjs sits next to this file and runs on the app's own runtime
  const bundledServer = join(import.meta.dirname, "server.mjs");
  const [cmd, args, env] = existsSync(bundledServer)
    ? [process.execPath, [bundledServer], { ...process.env, ELECTRON_RUN_AS_NODE: "1" }]
    // from source: tsx (on Windows its CLI script under this Node: node_modules/.bin/tsx is a .cmd shim there)
    : process.platform === "win32"
      ? [process.execPath, [join(REPO, "node_modules/tsx/dist/cli.mjs"), join(REPO, "src/server/index.ts")], process.env]
      : [join(REPO, "node_modules/.bin/tsx"), [join(REPO, "src/server/index.ts")], process.env];
  const child = spawn(cmd, args, { cwd: existsSync(bundledServer) ? import.meta.dirname : REPO, detached: true, stdio: ["ignore", log, log], env });
  child.unref();
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (await healthy()) return;
  }
  throw new Error(`${PRODUCT.name}本地服务启动失败，请查看 ~/Movies/${PRODUCT.storage.dataDir}/logs/server.log`);
}

const server = new Server({ name: "aicut", version: "2.0.0" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => {
  await ensureServer();
  const tools = (await (await fetch(`${BASE}/api/tools`)).json()) as CatalogTool[];
  return { tools: tools.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: { type: "object", ...t.inputSchema } })) };
});

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  await ensureServer();
  const r = await fetch(`${BASE}/api/tools/${encodeURIComponent(req.params.name)}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-aicut-client": "1", "x-aicut-author": AUTHOR, "x-aicut-turn": TURN, "x-aicut-surface": SURFACE },
    body: JSON.stringify(req.params.arguments ?? {}),
  });
  const body = (await r.json()) as { ok: boolean; result?: unknown; error?: string };
  if (!body.ok) return { isError: true, content: [{ type: "text", text: body.error ?? "工具调用失败" }] };
  // tools may attach frames for the model to see (look_at_video)
  const { __images, ...rest } = (body.result ?? {}) as { __images?: Array<{ mimeType: string; data: string }> };
  const images = (__images ?? []).map((im) => ({ type: "image" as const, data: im.data, mimeType: im.mimeType }));
  return { content: [{ type: "text", text: JSON.stringify(Array.isArray(body.result) ? body.result : rest, null, 1) }, ...images] };
});

await server.connect(new StdioServerTransport());
