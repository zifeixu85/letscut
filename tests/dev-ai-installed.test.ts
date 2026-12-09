import { PRODUCT } from "../src/core/product.ts";
import { vi } from "vitest";
// a data folder like the installed app's (默认数据目录): not under .aicut-dev (set before any module reads it)
const env = vi.hoisted(() => {
  const before = process.env.AICUT_HOME;
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-dev-ai-installed-${process.pid}`;
  process.env.AICUT_HOME = `${root}/Movies/InstalledEditor`;
  return { before, root };
});
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { DATA_ROOT } from "../src/server/config.ts";
import { aiMode, DEV_AI_FILE, FAKE_AI_BIN, isDevData } from "../src/server/dev-ai.ts";
import { devCacheOn } from "../src/server/dev-cache.ts";
import { resolveBinary } from "../src/server/runtimes.ts";
import { writeSettings } from "../src/server/services.ts";
import { runStructured } from "../src/server/structured.ts";

const cli = join(env.root, "cli.sh");
const log = join(env.root, "args.log");

beforeAll(async () => {
  await mkdir(DATA_ROOT, { recursive: true });
  await writeFile(cli, `#!/bin/sh\nprintf 'x\\n' >> '${log}'\nwhile [ $# -gt 0 ]; do [ "$1" = -o ] && printf '{"ok":true}' > "$2"; shift; done\nexit 0\n`);
  await chmod(cli, 0o755);
  await writeSettings({ agent: "codex", codexPath: cli, claudePath: cli });
});
afterAll(async () => {
  await rm(env.root, { recursive: true, force: true });
  if (env.before === undefined) delete process.env.AICUT_HOME; else process.env.AICUT_HOME = env.before;
});

/** 安装版不受影响: outside .aicut-dev the real AI always runs, and no answer is ever kept or read back. */
describe("the installed app's data folder", { timeout: 30_000 }, () => {
  it("is never a dev folder, whatever a stray switch file says, and neither is a bundled app's", async () => {
    await writeFile(join(DATA_ROOT, DEV_AI_FILE), JSON.stringify({ mode: "fake" }));
    expect(isDevData()).toBe(false);
    expect(aiMode()).toBe("real");
    expect(isDevData(join(homedir(), "Movies", PRODUCT.storage.dataDir))).toBe(false);
    expect(isDevData("/Users/x/repo/.aicut-dev/home-sb", true)).toBe(false);
    expect(aiMode("/Users/x/repo/.aicut-dev/home-sb", true)).toBe("real");
  });

  it("starts the binary the settings name, never the stand-in", async () => {
    expect(await resolveBinary("codex")).toBe(cli);
    expect(await resolveBinary("claude")).toBe(cli);
    expect(await resolveBinary("codex")).not.toBe(FAKE_AI_BIN);
  });

  it("asks the AI every time and keeps no answers", async () => {
    expect(devCacheOn()).toBe(false);
    const Ok = z.object({ ok: z.boolean() });
    await runStructured("同一个问题", Ok);
    await runStructured("同一个问题", Ok);
    expect((await readFile(log, "utf8")).split("\n").filter(Boolean)).toHaveLength(2);
    expect(existsSync(join(DATA_ROOT, "ai-cache"))).toBe(false);
  });
});
