import { existsSync } from "node:fs";
import { readdir, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Hono } from "hono";
import { z } from "zod";
import { EDITION } from "../../core/edition/index.ts";
import { DATA_ROOT, PROJECTS_DIR } from "../config.ts";
import { cloudSource, forgetModels } from "../generate/client.ts";
import { windowOnly } from "../window-gate.ts";
import { forgetKeys, KEY_CHARS, KEYCHAIN_UNREADABLE, keyHints, readVendorKeyStatus, saveVendorKey } from "./store.ts";
import type { VendorId } from "./types.ts";
import { VENDORS } from "./vendors/index.ts";

/**
 * 「设置 › 我的 Key」 and the first-run guide (docs/keys.md). The editor sees which services have a key (the last four
 * characters, never the key) and what each can do; saving or removing a key is a window-only action like the platform
 * key, so an AI cannot point the app at an account of its choosing.
 */

const Id = z.enum(Object.keys(VENDORS) as [VendorId, ...VendorId[]]);
const Body = z.object({ key: z.string().trim().regex(KEY_CHARS, "这不像一把 Key：请从服务商的网站重新复制"), region: z.enum(["cn", "intl"]).optional() });
const ONBOARDED = () => join(DATA_ROOT, "keys", "onboarded");

/** A first run: no record of the guide, no project yet, and not the platform-connected private build. */
async function needsGuide(): Promise<boolean> {
  if (existsSync(ONBOARDED())) return false;
  const projects = await readdir(PROJECTS_DIR).catch(() => []);
  if (projects.some((p) => !p.startsWith("."))) return false;
  return EDITION === "share" || (await cloudSource()) === "keys";
}

export function registerKeysRoutes(app: Hono): void {
  app.get("/api/edition", async (c) => c.json({ edition: EDITION, source: await cloudSource(), guide: await needsGuide() }));

  app.post("/api/onboarding/done", async (c) => {
    await mkdir(join(DATA_ROOT, "keys"), { recursive: true });
    await writeFile(ONBOARDED(), new Date().toISOString());
    return c.json({ ok: true });
  });

  app.get("/api/keys", async (c) => {
    const ids = Object.keys(VENDORS) as VendorId[];
    const hints = await keyHints(ids);
    return c.json({
      edition: EDITION,
      source: await cloudSource(),
      vendors: ids.map((id) => {
        const v = VENDORS[id];
        return { id, name: v.name, caps: v.caps, regions: v.regions ?? [], help: v.keyHelp, verified: v.verified, ...(hints[id] ? { saved: hints[id] } : {}) };
      }),
    });
  });

  app.put("/api/keys/:id", async (c) => {
    const gate = windowOnly(c);
    if (gate) return gate;
    const id = Id.parse(c.req.param("id"));
    const body = Body.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ ok: false, message: body.error.issues[0]?.message ?? "Key 的格式不对" }, 400);
    const v = VENDORS[id];
    if (v.regions?.length && !body.data.region) return c.json({ ok: false, message: `${v.name} 要先选「国内版」还是「国际版」` }, 400);
    const checked = await v.check({ key: body.data, fetch }).catch((e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : String(e) }));
    if (!checked.ok) return c.json({ ok: false, message: checked.message });
    await saveVendorKey(id, body.data);
    forgetModels();
    return c.json({ ok: true, models: checked.models });
  });

  app.post("/api/keys/:id/check", async (c) => {
    const id = Id.parse(c.req.param("id"));
    const read = await readVendorKeyStatus(id);
    if (!("key" in read)) return c.json({ ok: false, message: "unreadable" in read ? KEYCHAIN_UNREADABLE : "还没有填这家的 Key" });
    const checked = await VENDORS[id].check({ key: read.key, fetch }).catch((e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : String(e) }));
    return c.json(checked);
  });

  app.delete("/api/keys/:id", async (c) => {
    const gate = windowOnly(c);
    if (gate) return gate;
    await saveVendorKey(Id.parse(c.req.param("id")), null);
    forgetKeys();
    forgetModels();
    return c.json({ ok: true });
  });
}
