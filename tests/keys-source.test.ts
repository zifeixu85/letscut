import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who pays the cloud features (docs/keys.md). The share build never uses the platform (the private build with a platform key
 * does, checked with the private edition), whatever key or address is around; with no own key a cloud feature says plainly what to do.
 * Every case runs in a fresh module graph with its own data folder and its own key file (never a real Keychain).
 */

const home = await mkdtemp(join(tmpdir(), "aicut-keys-source-"));
afterAll(() => rm(home, { recursive: true, force: true }));

const fresh = async (env: Record<string, string | undefined>) => {
  vi.resetModules();
  for (const k of ["AICUT_EDITION", "AICUT_PLATFORM_KEY", "AICUT_CLOUD"]) delete process.env[k];
  Object.assign(process.env, { AICUT_HOME: join(home, String(Math.random())), AICUT_KEYS_FILE: join(home, `${Math.random()}.json`) }, env);
  return import("../src/server/generate/client.ts");
};

describe("cloud source", () => {
  beforeEach(() => vi.unstubAllGlobals());

  it("the share build never calls the platform, even with a platform key in the environment", async () => {
    const c = await fresh({ AICUT_EDITION: "share", AICUT_PLATFORM_KEY: "fcwj_test_0123456789abcdef" });
    expect(await c.cloudSource()).toBe("keys");
    expect(c.DEFAULT_PLATFORM).toBeNull();
    await expect(c.platformBase()).rejects.toMatchObject({ code: "no_platform" });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(c.call("POST", "/v1/videos/estimate", { model: "video", duration: 4 })).rejects.toMatchObject({ code: "no_key" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("with no own key, a cloud feature says where to add one", async () => {
    const c = await fresh({ AICUT_EDITION: "share" });
    await expect(c.call("POST", "/v1/images/estimate", { model: "image" })).rejects.toThrow(/设置 › 我的 Key/);
    const models = await c.call<{ models: unknown[] }>("GET", "/v1/models");
    expect(models.models).toEqual([]);
  });
});
