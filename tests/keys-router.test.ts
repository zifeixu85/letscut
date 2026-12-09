import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CatalogEntry, VendorAdapter } from "../src/server/keys/types.ts";

/**
 * The platform's protocol answered with a user's own key (docs/keys.md), against a fake service: models, a price,
 * a generation, a resend that must not start a second one, the result, and what the ledger records. Share build, a
 * key file of its own, no real network.
 */

const home = await mkdtemp(join(tmpdir(), "aicut-keys-router-"));
const created: string[] = [];

const entry: CatalogEntry = { key: "fake-video", kind: "video", display_name: "假视频", vendor: "Fake", per_second: { "720p": 3.6 }, params: [{ name: "resolution", values: ["720p"], default: "720p" }, { name: "duration", values: [4, 8], default: 4 }] };
const fake: VendorAdapter = {
  id: "evolink", name: "Fake", caps: ["video"], keyHelp: "测试", verified: false,
  check: async () => ({ ok: true, models: ["fake-video"] }),
  catalog: () => [entry],
  estimate: (_kind, body) => 0.05 * Number(body.duration ?? 4),
  create: async (_kind, body) => { created.push(String(body.model)); return { taskId: `remote-${created.length}` }; },
  status: async () => ({ status: "succeeded", urls: ["https://cdn.example.com/out.mp4"] }),
};

vi.mock("../src/server/keys/vendors/index.ts", () => ({ VENDORS: { evolink: fake }, vendorOf: () => "evolink" }));

beforeAll(async () => {
  Object.assign(process.env, { AICUT_EDITION: "share", AICUT_HOME: join(home, "data"), AICUT_KEYS_FILE: join(home, "keys.json") });
  await writeFile(join(home, "keys.json"), JSON.stringify({ evolink: { key: "sk-test-0123456789" } }));
});
afterAll(() => rm(home, { recursive: true, force: true }));

describe("own keys router", () => {
  it("lists the key's models the way the cards read them", async () => {
    const { generationModels } = await import("../src/server/generate/client.ts");
    const m = await generationModels();
    expect(m.video.enabled).toBe(true);
    expect(m.video.models.map((x) => x.key)).toEqual(["fake-video"]);
    expect(m.video.models[0]!.creditsPerSecond).toEqual({ "720p": 3.6 });
  });

  it("prices in the app's unit: US$ × 72", async () => {
    const { estimateCredits } = await import("../src/server/generate/client.ts");
    expect(await estimateCredits("video", "fake-video", { resolution: "720p", duration: 4 } as never)).toBeCloseTo(14.4);
  });

  it("starts one generation per client_ref and hands back the result", async () => {
    const { call, submit } = await import("../src/server/generate/client.ts");
    const a = await submit("video", { model: "fake-video", duration: 4, client_ref: "card-1", max_credits: 20 }, "test");
    const b = await submit("video", { model: "fake-video", duration: 4, client_ref: "card-1", max_credits: 20 }, "test");
    expect(b.id).toBe(a.id);
    expect(created).toEqual(["fake-video"]);
    const t = await call<{ status: string; videos?: Array<{ url: string }>; billing?: { credits: number } }>("GET", `/v1/videos/generations/${a.id}`);
    expect(t.status).toBe("succeeded");
    expect(t.videos?.[0]?.url).toBe("https://cdn.example.com/out.mp4");
    expect(t.billing?.credits).toBeCloseTo(14.4);
  });

  it("refuses a price above what the card approved", async () => {
    const { submit } = await import("../src/server/generate/client.ts");
    await expect(submit("video", { model: "fake-video", duration: 8, client_ref: "card-2", max_credits: 20 }, "test")).rejects.toMatchObject({ code: "over_budget" });
  });

  it("records own-key spending as API cost, never as credits", async () => {
    const { recordUsage, readUsage, summarize } = await import("../src/server/usage.ts");
    const dir = join(home, "project");
    await import("node:fs/promises").then((fs) => fs.mkdir(dir, { recursive: true }));
    await recordUsage(dir, { kind: "generate", source: "fake-video", credits: 14.4, ref: "asset:1" });
    const [e] = await readUsage(dir);
    expect(e).toMatchObject({ paidBy: "keys" });
    expect(e!.credits).toBeUndefined();
    expect(e!.usd).toBeCloseTo(0.2);
    expect(summarize(await readUsage(dir)).ownKeys?.usd).toBeCloseTo(0.2);
    expect(JSON.parse((await readFile(join(dir, "usage.jsonl"), "utf8")).trim()).credits).toBeUndefined();
  });
});
