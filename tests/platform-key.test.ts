import { vi } from "vitest";
// a data folder of its own, own keys in a file of their own (an EvoLink key), and no platform key from the environment
const env = vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-platform-key-test-${process.pid}`;
  const before = { home: process.env.AICUT_HOME, keys: process.env.AICUT_KEYS_FILE, platform: process.env.AICUT_PLATFORM_KEY };
  process.env.AICUT_HOME = `${root}/data`;
  process.env.AICUT_KEYS_FILE = `${root}/own-keys.json`;
  delete process.env.AICUT_PLATFORM_KEY;
  return { root, before };
});
// the login Keychain as these tests need it: it finds the key, has none, is locked, or does not answer at all
const keychain = vi.hoisted(() => ({ answer: "found" as "found" | "missing" | "locked" | "timeout", asked: 0 }));
vi.mock("../src/server/process.ts", async (original) => {
  const real = await original<typeof import("../src/server/process.ts")>();
  return {
    ...real,
    run: async (cmd: string, args: string[], opts?: Parameters<typeof real.run>[2]) => {
      if (cmd !== "/usr/bin/security" || args[0] !== "find-generic-password") return real.run(cmd, args, opts);
      keychain.asked++;
      if (keychain.answer === "timeout") throw new Error("The operation was aborted due to timeout");
      if (keychain.answer === "found") return { code: 0, stdout: "fcwj_test_0123456789abcdef\n", stderr: "" };
      if (keychain.answer === "missing") return { code: 44, stdout: "", stderr: "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain." };
      return { code: 36, stdout: "", stderr: "security: SecKeychainSearchCopyNext: User interaction is not allowed." };
    },
  };
});
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, cloudSource, forgetKeysRead, KEY_UNREADABLE, PlatformError, readKeyStatus } from "../src/server/generate/client.ts";
import { writeSettings } from "../src/server/services.ts";

let server: Server;
let port = 0;
beforeAll(async () => {
  await mkdir(`${env.root}/data`, { recursive: true });
  await writeFile(process.env.AICUT_KEYS_FILE!, JSON.stringify({ evolink: { key: "evo_test_key_0123456789" } }), { mode: 0o600 });
  // a stand-in platform: its JSON, a page from something on the way (200, HTML), and an empty 204
  server = createServer((req, res) => {
    if (req.url === "/v1/models") { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ choice: false, data: [{ id: "speech", kind: "speech", label: "配音" }] })); return; }
    if (req.url === "/page") { res.setHeader("content-type", "text/html"); res.end("<html><body>Bad gateway</body></html>"); return; }
    if (req.url === "/empty") { res.statusCode = 204; res.end(); return; }
    res.statusCode = 404; res.end("{}");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  server.close();
  await rm(env.root, { recursive: true, force: true });
  for (const [k, v] of [["AICUT_HOME", env.before.home], ["AICUT_KEYS_FILE", env.before.keys], ["AICUT_PLATFORM_KEY", env.before.platform]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

/** Each case starts with nothing read yet (definite answers are kept), the Keychain answering as given. */
const fresh = async (answer: typeof keychain.answer) => {
  keychain.answer = answer;
  forgetKeysRead();
  const url = `http://127.0.0.1:${port}`;
  await writeSettings({ platformUrl: url });
  return url;
};

describe("the platform key: not readable this time is not 「no key」 (2026-11-12 20:00)", () => {
  beforeEach(() => { keychain.asked = 0; });

  it("tells a Keychain that did not answer from one that has no key", async () => {
    expect(await readKeyStatus(await fresh("found"))).toEqual({ key: "fcwj_test_0123456789abcdef" });
    expect(await readKeyStatus(await fresh("missing"))).toEqual({ missing: true });
    expect(await readKeyStatus(await fresh("locked"))).toEqual({ unreadable: true });
    expect(await readKeyStatus(await fresh("timeout"))).toEqual({ unreadable: true });
  });

  it("keeps the platform when the key could not be read, says to try again, and works once the Keychain answers", async () => {
    await fresh("locked");
    expect(await cloudSource()).toBe("platform");
    const tried = call("GET", "/v1/models");
    await expect(tried).rejects.toBeInstanceOf(PlatformError);
    await expect(call("GET", "/v1/models")).rejects.toMatchObject({ code: "key_unreadable", message: KEY_UNREADABLE });
    // not kept: the next read asks the Keychain again
    keychain.answer = "found";
    expect(await cloudSource()).toBe("platform");
    expect(await call<{ data: unknown[] }>("GET", "/v1/models")).toMatchObject({ data: [{ id: "speech" }] });
    keychain.answer = "timeout";
    expect(await cloudSource()).toBe("platform");
  });

  it("uses own keys only when there is definitely no platform key (docs/keys.md, as before)", async () => {
    await fresh("missing");
    expect(await cloudSource()).toBe("keys");
    // the answer is kept: the Keychain is not asked again for this address
    const asked = keychain.asked;
    expect(await cloudSource()).toBe("keys");
    expect(keychain.asked).toBe(asked);
  });

  it("without own keys and without a platform key, says to connect the platform (as before)", async () => {
    const own = process.env.AICUT_KEYS_FILE!;
    await writeFile(own, "{}");
    try {
      await fresh("missing");
      expect(await cloudSource()).toBe("platform");
      await expect(call("GET", "/v1/models")).rejects.toMatchObject({ code: "no_key" });
    } finally {
      await writeFile(own, JSON.stringify({ evolink: { key: "evo_test_key_0123456789" } }));
    }
  });
});

describe("a 2xx answer that is not the platform's JSON", () => {
  it("is an error to try again, not an empty answer; an empty 204 is still fine", async () => {
    await fresh("found");
    await expect(call("GET", "/page")).rejects.toMatchObject({ code: "bad_answer" });
    expect(await call("GET", "/empty")).toEqual({});
  });
});
