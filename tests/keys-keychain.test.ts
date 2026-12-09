import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunResult } from "../src/server/process.ts";
import type { CatalogEntry, VendorAdapter } from "../src/server/keys/types.ts";

/**
 * Reading a service key from the Keychain has three answers (as client.ts KeyRead
 * does for the platform key): the key, a definite 「no key」, or a Keychain that did not answer this time. Only the
 * first two are kept; the third is asked again and never reads as 「no key」. `security` is stubbed: no real Keychain
 * is touched, nothing is fetched.
 */

vi.mock("../src/server/process.ts", () => ({ run: vi.fn() }));

const entry: CatalogEntry = { key: "fake-video", kind: "video", display_name: "假视频", vendor: "Fake", per_second: { "720p": 3.6 } };
const fake: VendorAdapter = {
  id: "evolink", name: "Fake", caps: ["video"], keyHelp: "测试", verified: false,
  check: async () => ({ ok: true, models: ["fake-video"] }),
  catalog: () => [entry],
  estimate: () => 0.2,
};
vi.mock("../src/server/keys/vendors/index.ts", () => ({ VENDORS: { evolink: fake }, vendorOf: () => "evolink" }));

const home = await mkdtemp(join(tmpdir(), "aicut-keys-keychain-"));
beforeAll(() => {
  delete process.env.AICUT_KEYS_FILE;
  Object.assign(process.env, { AICUT_EDITION: "share", AICUT_HOME: join(home, "data") });
});
afterAll(() => rm(home, { recursive: true, force: true }));

const { run } = await import("../src/server/process.ts");
const security = vi.mocked(run);
const answer = (code: number, stdout = ""): RunResult => ({ code, stdout, stderr: "" });
const store = await import("../src/server/keys/store.ts");

beforeEach(() => {
  store.forgetKeys();
  security.mockReset();
});

describe("reading a service key", () => {
  it("never runs a real `security`: every call goes to the stub", async () => {
    security.mockResolvedValue(answer(44));
    await store.readVendorKeyStatus("evolink");
    expect(security).toHaveBeenCalledWith("/usr/bin/security", expect.arrayContaining(["find-generic-password", "-a", "evolink"]), expect.anything());
  });

  it("a key that is there is read and kept", async () => {
    security.mockResolvedValue(answer(0, "cn|sk-own-test-0123456789\n"));
    expect(await store.readVendorKeyStatus("evolink")).toEqual({ key: { key: "sk-own-test-0123456789", region: "cn" } });
    expect(await store.readVendorKeyStatus("evolink")).toEqual({ key: { key: "sk-own-test-0123456789", region: "cn" } });
    expect(security).toHaveBeenCalledTimes(1);
  });

  it("item not found (exit 44) is a definite 「no key」 and is kept", async () => {
    security.mockResolvedValue(answer(44));
    expect(await store.readVendorKeyStatus("evolink")).toEqual({ missing: true });
    expect(await store.readVendorKeyStatus("evolink")).toEqual({ missing: true });
    expect(security).toHaveBeenCalledTimes(1);
  });

  it("a `security` that could not run, or a locked Keychain, is 「did not answer」: not kept, asked again", async () => {
    security.mockRejectedValueOnce(Object.assign(new Error("timed out"), { name: "TimeoutError" }));
    expect(await store.readVendorKeyStatus("evolink")).toEqual({ unreadable: true });
    security.mockResolvedValueOnce(answer(36));
    expect(await store.readVendorKeyStatus("evolink")).toEqual({ unreadable: true });
    security.mockResolvedValueOnce(answer(36));
    expect(await store.readVendorKey("evolink")).toBeNull();
    security.mockResolvedValueOnce(answer(0, "|sk-own-test-0123456789\n"));
    expect(await store.readVendorKeyStatus("evolink")).toEqual({ key: { key: "sk-own-test-0123456789" } });
    expect(security).toHaveBeenCalledTimes(4);
  });

  it("「我的 Key」 shows a Keychain that did not answer, not an empty slot", async () => {
    security.mockResolvedValue(answer(36));
    expect(await store.keyHints(["evolink"])).toEqual({ evolink: { unreadable: true } });
    security.mockResolvedValue(answer(44));
    expect(await store.keyHints(["evolink"])).toEqual({});
  });
});

describe("a request when the Keychain did not answer", () => {
  it("says the Keychain did not answer, never 「填 Key」", async () => {
    security.mockResolvedValue(answer(36));
    const { keysCall, hasOwnKeys } = await import("../src/server/keys/router.ts");
    const e = await keysCall("POST", "/v1/videos/estimate", { model: "fake-video" }).then(() => null, (x: unknown) => x);
    expect(e).toMatchObject({ code: "key_unreadable", message: expect.stringMatching(/钥匙串这次没回应.*Fake/) });
    expect(await hasOwnKeys()).toBe(true);
  });

  it("the key check in 「我的 Key」 says the same", async () => {
    security.mockResolvedValue(answer(36));
    const { Hono } = await import("hono");
    const { registerKeysRoutes } = await import("../src/server/keys/routes.ts");
    const app = new Hono();
    registerKeysRoutes(app);
    const checked = await (await app.request("/api/keys/evolink/check", { method: "POST" })).json();
    expect(checked).toEqual({ ok: false, message: store.KEYCHAIN_UNREADABLE });
    const listed = (await (await app.request("/api/keys")).json()) as { vendors: Array<{ id: string; saved?: unknown }> };
    expect(listed.vendors.find((v) => v.id === "evolink")?.saved).toEqual({ unreadable: true });

    security.mockResolvedValue(answer(44));
    store.forgetKeys();
    expect(await (await app.request("/api/keys/evolink/check", { method: "POST" })).json()).toEqual({ ok: false, message: "还没有填这家的 Key" });
  });
});
