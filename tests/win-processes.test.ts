import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stillRunningFrom } from "../src/server/base/leftovers.ts";
import { REPO_ROOT } from "../src/server/config.ts";

/** W1 on the Mac it is written on: what the data lock does when Windows' process list cannot be read, and quitting. */

describe("the data lock when the process list cannot be read", () => {
  it("「not known」 counts as still running: a lock that may still serve is never taken away", () => {
    const e = { pid: 4120, startedAt: 1795000000000 };
    expect(stillRunningFrom(null, e)).toBe(true);
    expect(stillRunningFrom(new Map(), e)).toBe(false);
    expect(stillRunningFrom(new Map([[4120, { pid: 4120, pgid: 4120, startedAt: 1795000000400, args: "x" }]]), e)).toBe(true);
  });
});

describe("quitting on Windows", () => {
  it("the desktop app, while it is quitting, starts no server (the 20 s check and ensureServer stand down)", async () => {
    const main = await readFile(join(REPO_ROOT, "src/desktop/main.cjs"), "utf8");
    expect(main).toMatch(/async function ensureServer\(\) \{\n  if \(quitting\) return;/);
    expect(main).toMatch(/setInterval\(\(\) => \{ if \(!quitting && BrowserWindow/);
  });
});

describe("quitting on Windows, in the middle of starting a server", () => {
  it("ensureServer asks again after each wait, and a quit with no server yet still stands everything down", async () => {
    const main = await readFile(join(REPO_ROOT, "src/desktop/main.cjs"), "utf8");
    // before starting one, and on every turn of the wait for it
    expect(main).toMatch(/if \(quitting\) return;\n  const env = \{ \.\.\.process\.env, AICUT_WINDOW_SECRET_STDIN/);
    expect(main).toMatch(/for \(let i = 0; i < 80; i\+\+\) \{\n    await new Promise\(\(r\) => setTimeout\(r, 200\)\);\n(    \/\/.*\n)?    if \(quitting\) return;/);
    expect(main).toMatch(/if \(!server\) \{ if \(process\.platform === "win32"\) quitting = true; return; \}/);
  });
});
