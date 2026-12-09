import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Saving the platform key when the key store refuses it. macOS keeps what it did: a 0600 file as the last resort.
 * Windows has no file mode to rely on, so there the key is not saved and the user is told (like keys/store.ts).
 */

const calls = vi.hoisted(() => [] as string[]);
vi.mock("../src/server/base/keychain.ts", () => ({
  keychain: vi.fn(async (args: string[]) => {
    calls.push(args[0]!);
    return args[0] === "delete-generic-password" ? { stdout: "", stderr: "", code: 44 } : null;
  }),
}));
const client = await import("../src/server/generate/client.ts");
const { DATA_ROOT } = await import("../src/server/config.ts");
const KEY_FILE = join(DATA_ROOT, "secrets", "platform-keys.json");
const KEY = "fcwj_test_0123456789abcdef";
const real = process.platform;
const as = (p: NodeJS.Platform) => Object.defineProperty(process, "platform", { value: p, configurable: true });

afterEach(() => { as(real); client.forgetKeysRead(); calls.length = 0; });

describe("the store refusing the platform key", () => {
  it("Windows: not saved, said so; no plain file", async () => {
    as("win32");
    await expect(client.saveKey("https://platform.aicut.test", KEY)).rejects.toMatchObject({ key: "errors.keysNotStored" });
    expect(existsSync(KEY_FILE)).toBe(false);
  });

  it("Windows: the new key is stored first; a save that fails takes nothing away (the old key is never deleted first)", async () => {
    as("win32");
    await expect(client.saveKey("https://platform.aicut.test", KEY)).rejects.toMatchObject({ key: "errors.keysNotStored" });
    expect(calls).not.toContain("delete-generic-password");
    expect(calls[0]).toBe("-i");
  });

  it("macOS: the 0600 file, as before", async () => {
    if (real !== "darwin") return;
    await client.saveKey("https://platform.aicut.test", KEY);
    expect(existsSync(KEY_FILE)).toBe(true);
  });
});
