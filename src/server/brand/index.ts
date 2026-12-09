import type { Hono } from "hono";
import { sendFile } from "../app.ts";
import type { Services } from "../services.ts";
import { listRuleCards, readRuleCard } from "./reference.ts";
import { effectiveFacts, isFactFile, readGlobalFacts, readProjectFacts, writeGlobalFacts, writeProjectFacts } from "./store.ts";
import "./tools.ts";
import "./cards.ts";
import "../checkup/sheet.ts";
import "../checkup/ledger.ts";

/**
 * 事实与自检 mounted in the app: importing this registers the AI tools (品牌事实, 规则卡, 整片小样, 错题本);
 * registerBrandRoutes gives the 设置 › 品牌事实 page and the project's 品牌事实 menu what they read and write.
 */

const fail = (e: unknown) => (e instanceof Error ? e.message.split("\n")[0]! : String(e));

export function registerBrandRoutes(app: Hono, services: Services): void {
  app.get("/api/brand", async (c) => c.json(await readGlobalFacts()));
  app.put("/api/brand", async (c) => {
    try { return c.json(await writeGlobalFacts(await c.req.json())); } catch (e) { return c.json({ error: fail(e) }, 400); }
  });
  app.get("/api/projects/:id/brand", async (c) => {
    const id = c.req.param("id");
    try { return c.json({ own: await readProjectFacts(services.store, id), effective: await effectiveFacts(services.store, id) }); } catch (e) { return c.json({ error: fail(e) }, 400); }
  });
  app.put("/api/projects/:id/brand", async (c) => {
    try { return c.json(await writeProjectFacts(services.store, c.req.param("id"), await c.req.json())); } catch (e) { return c.json({ error: fail(e) }, 400); }
  });
  // logos, fonts and screenshots kept for facts; nothing else on disk is served from here
  app.get("/api/brand/file", (c) => {
    const path = c.req.query("path") ?? "";
    const project = c.req.query("project") || undefined;
    return isFactFile(path, services.store, project) ? sendFile(c, path) : c.json({ error: "不是品牌事实里的文件" }, 404);
  });
  app.get("/api/brand/cards", async (c) => c.json(await listRuleCards()));
  app.get("/api/brand/cards/:id", async (c) => {
    try { return c.json(await readRuleCard(c.req.param("id"))); } catch (e) { return c.json({ error: fail(e) }, 404); }
  });
  app.get("/api/brand/cards/:id/first.jpg", async (c) => {
    try {
      const card = await readRuleCard(c.req.param("id"));
      return card.firstFrame.file ? sendFile(c, card.firstFrame.file) : c.json({ error: "没有第一帧" }, 404);
    } catch (e) { return c.json({ error: fail(e) }, 404); }
  });
}
