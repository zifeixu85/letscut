import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { Services } from "../src/server/services.ts";
import { registerSkillRoutes } from "../src/server/skills/index.ts";

/** Skill 页被拒的说法是词条（docs/requests/app-error.md）：按发请求的页面的语言回，带 code；中文和以前一字不差。 */

const app = new Hono();
registerSkillRoutes(app, {} as Services);
const ask = async (path: string, lang?: string) => {
  const r = await app.request(path, { headers: lang ? { "x-aicut-lang": lang } : {} });
  return { status: r.status, body: await r.json() };
};

describe("Skill 页被拒的说法", () => {
  it("检查过期：410，中文照旧；英文页面回英文；都带 code", async () => {
    expect(await ask("/api/skills/staged/stg_gone")).toEqual({ status: 410, body: { error: "这次检查已经过期，请重新检查", code: "skills.server.checkExpired" } });
    expect(await ask("/api/skills/staged/stg_gone", "en")).toEqual({ status: 410, body: { error: "This check has expired. Check again", code: "skills.server.checkExpired" } });
  });
});
