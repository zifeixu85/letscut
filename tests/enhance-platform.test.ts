import { vi } from "vitest";
// app data in a temp dir (set before any module reads it); paid generation is tested in tests/generate.test.ts
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-enhance-platform-test-${process.pid}`;
});
import { mkdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DATA_ROOT, PACKS_DIR } from "../src/server/config.ts";
import { cancelPack, downloadPack, removePack } from "../src/server/enhance/packs.ts";

beforeAll(async () => {
  await mkdir(DATA_ROOT, { recursive: true });
});

afterAll(async () => {
  await rm(DATA_ROOT, { recursive: true, force: true });
});

describe("model packs", () => {
  it("only accepts ids from the registry (a request cannot point at another folder)", async () => {
    await mkdir(join(PACKS_DIR, "..", "keep"), { recursive: true });
    await expect(removePack("../keep")).rejects.toThrow("没有这个组件");
    await expect(removePack("../../..")).rejects.toThrow("没有这个组件");
    expect(() => downloadPack("../x")).toThrow("没有这个组件");
    expect(() => cancelPack("..")).toThrow("没有这个组件");
    expect(existsSync(join(PACKS_DIR, "..", "keep"))).toBe(true);
  });
});
