import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Ending a process tree on Windows (taskkill /T /F) without stopping the server's event loop: started and left to run,
 * except while the server itself exits, where nothing asynchronous runs any more.
 */

const seen = vi.hoisted(() => ({ spawn: [] as string[][], spawnSync: [] as string[][] }));
vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  const { EventEmitter } = await import("node:events");
  return {
    ...real,
    spawn: ((cmd: string, args: string[]) => { seen.spawn.push([cmd, ...args]); return Object.assign(new EventEmitter(), { unref: () => {} }); }) as never,
    spawnSync: ((cmd: string, args: string[]) => { seen.spawnSync.push([cmd, ...args]); return { status: 0 }; }) as never,
  };
});
const { signalGroup } = await import("../src/server/process.ts");

const real = process.platform;
const as = (p: NodeJS.Platform) => Object.defineProperty(process, "platform", { value: p, configurable: true });
afterEach(() => { as(real); seen.spawn.length = 0; seen.spawnSync.length = 0; });

describe("taskkill on Windows", () => {
  it("is started, not waited for, while the server runs", () => {
    as("win32");
    expect(signalGroup(4120, "SIGTERM")).toBe(true);
    expect(seen.spawnSync).toEqual([]);
    expect(seen.spawn[0]?.slice(-4)).toEqual(["/pid", "4120", "/T", "/F"]);
    expect(seen.spawn[0]?.[0]).toMatch(/taskkill\.exe$/);
  });

  it("is waited for while the server exits (nothing asynchronous runs then)", () => {
    as("win32");
    signalGroup(4120, "SIGKILL", { sync: true });
    expect(seen.spawn).toEqual([]);
    expect(seen.spawnSync[0]?.slice(-4)).toEqual(["/pid", "4120", "/T", "/F"]);
  });

  it("the last word while the server exits waits for it", async () => {
    const { readFile } = await import("node:fs/promises");
    const src = await readFile(new URL("../src/server/process.ts", import.meta.url), "utf8");
    expect(src).toMatch(/process\.on\("exit", \(\) => \{\n  for \(const s of started\.values\(\)\) signalGroup\(s\.pid, "SIGKILL", \{ sync: true \}\);/);
  });
});
