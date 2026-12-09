import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PRODUCT } from "../src/core/product.ts";
import { PRODUCT_BASELINE } from "./product-identity-baseline.ts";

/**
 * Both editions use the identity from src/core/product.ts. The package and the runtime must agree.
 */

const ROOT = join(import.meta.dirname, "..");
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");
const privateTree = existsSync(join(ROOT, "private"));

function expectYaml(text: string, key: string, value: string) {
  const actual = text.split("\n").find((line) => line.trimStart().startsWith(`${key}: `))?.trimStart().slice(key.length + 2);
  expect([value, JSON.stringify(value)]).toContain(actual);
}

describe("the brand, in one place", () => {
  it("defines the display identity and distinct Keychain services", () => {
    expect(PRODUCT.name).toBeTruthy();
    expect(PRODUCT.appId).toMatch(/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/);
    expect(PRODUCT.mark).toBeTruthy();
    expect(PRODUCT.storage.dataDir).toBeTruthy();
    expect(PRODUCT.storage.keychainPlatform).toBeTruthy();
    expect(PRODUCT.storage.keychainOwnKeys).toBeTruthy();
    expect(PRODUCT.storage.keychainOwnKeys).not.toBe(PRODUCT.storage.keychainPlatform);
    expect(PRODUCT.platformKeyPrefixes).toEqual(["fcwj", "sxp"]);
  });

  it("the server reads the data folder, Keychain items and key prefixes from it", async () => {
    expect(read("src/server/config.ts")).toContain("PRODUCT.storage.dataDir");
    expect(read("src/server/keys/store.ts")).toContain("PRODUCT.storage.keychainOwnKeys");
    expect(read("src/server/generate/client.ts")).toContain("PRODUCT.storage.keychainPlatform");
    expect(read("src/server/generate/client.ts")).toContain("PRODUCT.platformKeyPrefixes");
    const { KeyInput } = await import("../src/server/generate/client.ts");
    expect(KeyInput.safeParse("fcwj_test_0123456789abcdef").success).toBe(true);
    expect(KeyInput.safeParse("sxp_test_0123456789abcdef").success).toBe(true);
    const bad = KeyInput.safeParse("sk-0123456789abcdefXYZ");
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]?.message).toContain("fcwj_");
  });

  it("the packaging files say the same app ID, name, icon, microphone and camera notes", () => {
    const yml = read("electron-builder.yml");
    expectYaml(yml, "appId", PRODUCT.appId);
    expectYaml(yml, "productName", PRODUCT.name);
    expectYaml(yml, "executableName", PRODUCT.name);
    expect(yml).toContain(`  icon: ${PRODUCT.icon.app}\n`);
    // each system's own section has its own icon: macOS the .icns, Windows the PNG electron-builder converts
    expect(/^mac:\n(?:  .*\n|    .*\n)*?  icon: (.*)$/m.exec(yml)?.[1]).toBe(PRODUCT.icon.app);
    expect(/^win:\n(?:  .*\n|    .*\n)*?  icon: (.*)$/m.exec(yml)?.[1]).toBe(PRODUCT.icon.window);
    expectYaml(yml, "NSMicrophoneUsageDescription", PRODUCT.microphoneUsage);
    expectYaml(yml, "NSCameraUsageDescription", PRODUCT.cameraUsage);
    expect((JSON.parse(read("package.json")) as { productName: string }).productName).toBe(PRODUCT.name);
    expect(read("src/desktop/main.cjs")).toContain(JSON.stringify(PRODUCT.icon.window));
  });
});

describe("scripts/product-identity.mjs", () => {
  it("writes each system's own icon: the .icns under mac:, the PNG under win:, not only the first icon: line", async () => {
    // @ts-expect-error a build script with no type file
    const { identityYml } = await import("../scripts/product-identity.mjs");
    const stale = "appId: org.example.old\nproductName: Old\nexecutableName: Old\nmac:\n  target:\n    - target: dir\n  icon: old.icns\n  extendInfo:\n    NSMicrophoneUsageDescription: old\n    NSCameraUsageDescription: old\nwin:\n  icon: old.png\nnpmRebuild: false\n";
    const out: string = identityYml(stale);
    expectYaml(out, "appId", PRODUCT.appId);
    expect(/^mac:\n(?:  .*\n|    .*\n)*?  icon: (.*)$/m.exec(out)?.[1]).toBe(PRODUCT.icon.app);
    expect(/^win:\n(?:  .*\n|    .*\n)*?  icon: (.*)$/m.exec(out)?.[1]).toBe(PRODUCT.icon.window);
    expectYaml(out, "productName", PRODUCT.name);
    expectYaml(out, "NSMicrophoneUsageDescription", PRODUCT.microphoneUsage);
    expectYaml(out, "NSCameraUsageDescription", PRODUCT.cameraUsage);
    expect(identityYml(out, { ...PRODUCT, appId: "org.example.recording" })).toContain("appId: org.example.recording\n");
  });
});

/** The brand written out by hand: the name, and the platform key prefixes. */
function counts(): Record<string, number> {
  const out: Record<string, number> = {};
  const walk = (dir: string) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!/\.(m?[jt]sx?|cjs|html|css)$/.test(e)) continue;
      const rel = p.slice(ROOT.length + 1);
      if (rel === "src/core/product.ts") continue;
      const n = readFileSync(p, "utf8").split("\n").filter((line) => (privateTree && line.includes(PRODUCT.name)) || /\b(?:fcwj|sxp)_/.test(line)).length;
      if (n) out[rel] = n;
    }
  };
  walk(join(ROOT, "src"));
  return out;
}

describe("no new hand-written brand", () => {
  // The public tree has its own literal-name scan. The baseline belongs to the source checkout's brand.
  it("the name and key prefixes come from src/core/product.ts (tests/product-identity-baseline.ts lists what was there before)", () => {
    const now = counts();
    const grown = Object.entries(now).filter(([f, n]) => n > (PRODUCT_BASELINE[f] ?? 0)).map(([f, n]) => `${f}: ${n}（基线 ${PRODUCT_BASELINE[f] ?? 0}）`);
    expect(grown, "用 PRODUCT（src/core/product.ts），不要手写品牌名或密钥前缀").toEqual([]);
  });

  // the English interface is moving many of these out right now, so a count that went down is listed, not failed
  it.runIf(privateTree && process.env.ARCH_REPORT === "1")("lists entries that can come down (ARCH_REPORT=1)", () => {
    const now = counts();
    const stale = Object.entries(PRODUCT_BASELINE).filter(([f, n]) => (now[f] ?? 0) < n).map(([f, n]) => `${f}: ${now[f] ?? 0}（基线 ${n}）`);
    process.stderr.write(`${stale.length ? `可以调低 tests/product-identity-baseline.ts：\n${stale.join("\n")}` : "基线没有可以调低的"}\n`);
  });
});
