import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterAll, describe, expect, it } from "vitest";
import { AppError, userText } from "../src/server/base/app-error.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { addVisual } from "../src/server/visuals/actions.ts";
import { registerSnapshotRoute } from "../src/server/visuals/snapshots.ts";

/** 画面能力的报错是词条（docs/requests/app-error.md）：中文和以前一字不差，按页面语言回，带 code。 */

const dirs: string[] = [];
afterAll(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); });

describe("画面能力的报错", () => {
  it("快照过期：404，英文页面回英文，带 code", async () => {
    const app = new Hono();
    registerSnapshotRoute(app);
    const r = await app.request("/api/visuals/snapshot/gone", { headers: { "x-aicut-lang": "en" } });
    expect({ status: r.status, body: await r.json() }).toEqual({ status: 404, body: { error: "The snapshot has expired", code: "errors.visualsSnapshotGone" } });
  });

  it("没有这个图形模板：带 key 和模板名，中文照旧", async () => {
    const dir = await mkdtemp(join(tmpdir(), "aicut-visuals-words-"));
    dirs.push(dir);
    const services = new Services(new ProjectStore(dir), new Jobs());
    const pid = (await services.store.create("图形")).id;
    const e = await addVisual(services, pid, { template: "nope", start: 0 } as never, { author: "user" } as never).then(() => null, (x: unknown) => x as AppError);
    expect(e).toMatchObject({ key: "errors.visualsNoTemplate", params: { name: "nope" }, message: "没有这个图形模板：nope" });
    expect(userText(e, "en")).toBe("There's no such graphic template: nope");
  });
});
