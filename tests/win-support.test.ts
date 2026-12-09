import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pathParts, fileBaseName } from "../src/core/file-names.ts";
import { PRODUCT } from "../src/core/product.ts";
import { windowsKeychain, type Protector } from "../src/server/base/keychain.ts";
import { explorerSelect, localAbsolutePath, parseWindowsProcesses, windowsProcesses } from "../src/server/base/os.ts";
import { inside, fileInside } from "../src/server/base/paths.ts";
import { systemTool } from "../src/server/base/system32.ts";
import { DEV_ELECTRON, DEV_TSX, devTsx, REPO_ROOT } from "../src/server/config.ts";
import { exe } from "../src/server/media-tools.ts";

/**
 * The Windows paths of the minimal Windows build (W1–W10), checked on the Mac they are written on: the pieces that
 * decide something are plain functions, given what Windows would answer. And on a Mac every one of them gives exactly
 * what the code did before.
 */

describe("the process list on Windows (data lock, leftovers)", () => {
  it("reads pid, start time and command line; the quoted program loses its quotes, pgid is the pid", () => {
    const out = parseWindowsProcesses('4120|1795000000123|"C:\\Program Files\\AI\\bin\\ffmpeg.exe" -y -i in.mp4\r\n77|1795000000999|C:\\x\\node.exe server.mjs\r\n\r\nnot a line\r\n');
    expect([...out.values()]).toEqual([
      { pid: 4120, pgid: 4120, startedAt: 1795000000123, args: "C:\\Program Files\\AI\\bin\\ffmpeg.exe -y -i in.mp4" },
      { pid: 77, pgid: 77, startedAt: 1795000000999, args: "C:\\x\\node.exe server.mjs" },
    ]);
  });

  it("an empty answer is no process at all", () => {
    expect(parseWindowsProcesses("").size).toBe(0);
  });

  it("a process list that could not be read is 「not known」, never 「none there」", async () => {
    const refused = async () => ({ stdout: "", stderr: "blocked by policy", code: 1 });
    expect(await windowsProcesses([4120], refused)).toBeNull();
    expect(await windowsProcesses([4120], async () => ({ stdout: "", stderr: "", code: 0 }))).toEqual(new Map());
  });
});

describe("Windows' own programs", () => {
  it("are run from the Windows folder, never found through PATH", () => {
    const was = process.env.SystemRoot;
    process.env.SystemRoot = "D:\\Win";
    try {
      expect(systemTool("powershell")).toBe("D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
      expect(systemTool("taskkill")).toBe("D:\\Win\\System32\\taskkill.exe");
      expect(systemTool("where")).toBe("D:\\Win\\System32\\where.exe");
      expect(systemTool("explorer")).toBe("D:\\Win\\explorer.exe");
      delete process.env.SystemRoot;
      expect(systemTool("taskkill")).toBe("C:\\Windows\\System32\\taskkill.exe");
    } finally {
      if (was === undefined) delete process.env.SystemRoot; else process.env.SystemRoot = was;
    }
  });

  it("explorer's /select gets the path quoted as it is; a path with a comma is shown by its folder instead", () => {
    expect(explorerSelect("C:\\My Videos\\a b.mp4")).toEqual({ args: ['/select,"C:\\My Videos\\a b.mp4"'], verbatim: true });
    expect(explorerSelect("C:\\v\\a,b.mp4")).toBeNull();
  });
});

describe("paths a request names (UNC: a page could make the server open a share on another computer)", () => {
  it("Windows: a local absolute path, not \\\\host\\share or //host/share", () => {
    expect(localAbsolutePath("C:\\v\\a.mp4", "win32")).toBe(true);
    expect(localAbsolutePath("\\\\evil\\share\\a.png", "win32")).toBe(false);
    expect(localAbsolutePath("//evil/share/a.png", "win32")).toBe(false);
    expect(localAbsolutePath("relative\\a.png", "win32")).toBe(false);
  });

  it("macOS: what isAbsolute said", () => {
    expect(localAbsolutePath("/Users/x/a.mp4", "darwin")).toBe(true);
    expect(localAbsolutePath("//Users/x/a.mp4", "darwin")).toBe(true);
    expect(localAbsolutePath("a.mp4", "darwin")).toBe(false);
  });

  it("a file asked for inside a folder: the folder is checked first, the disk is not touched for one outside", () => {
    const touched: string[] = [];
    const exists = (p: string) => { touched.push(p); return p.endsWith("cover.png"); };
    expect(fileInside("/drafts", "/elsewhere/x", ["draft_cover.jpg", "cover.png"], exists)).toBeNull();
    expect(touched).toEqual([]);
    expect(fileInside("/drafts", "/drafts/x", ["draft_cover.jpg", "cover.png"], exists)).toBe(join("/drafts/x", "cover.png"));
    expect(inside("/drafts", "/drafts/x")).toBe(true);
  });
});

describe("keys on Windows: a DPAPI-sealed file answering like `security`", () => {
  let dir = "";
  const keychainSwitch = process.env.AICUT_KEYCHAIN;
  // a stand-in for DPAPI: reversible, and visibly not the plain value
  const sealing: Protector = { protect: async (t) => `sealed:${Buffer.from(t).toString("base64")}`, unprotect: async (s) => Buffer.from(s.slice(7), "base64").toString() };
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "aicut-win-keys-"));
    delete process.env.AICUT_KEYCHAIN;
  });
  afterAll(async () => {
    if (keychainSwitch === undefined) delete process.env.AICUT_KEYCHAIN; else process.env.AICUT_KEYCHAIN = keychainSwitch;
    await rm(dir, { recursive: true, force: true });
  });

  it("not there: 44, like 「item not found」", async () => {
    const kc = windowsKeychain(sealing, dir);
    expect((await kc(["find-generic-password", "-s", "svc", "-a", "evolink", "-w"]))?.code).toBe(44);
    expect((await kc(["delete-generic-password", "-s", "svc", "-a", "evolink"]))?.code).toBe(44);
  });

  it("the lines both key stores give `security -i` are understood, and the file holds only the sealed value", async () => {
    const kc = windowsKeychain(sealing, dir);
    const own = PRODUCT.storage.keychainOwnKeys;
    const platform = PRODUCT.storage.keychainPlatform;
    // keys/store.ts and generate/client.ts write exactly these
    expect((await kc(["-i"], `add-generic-password -U -s "${own}" -a "evolink" -l "${PRODUCT.name} 我的 Key（evolink）" -w cn|sk-test-0123456789\n`))?.code).toBe(0);
    expect((await kc(["-i"], `add-generic-password -U -s "${platform}" -a "https://platform.aicut.test" -l "${PRODUCT.name} 平台接入密钥" -w fcwj_test_0123456789abcdef\n`))?.code).toBe(0);
    expect((await kc(["find-generic-password", "-s", own, "-a", "evolink", "-w"]))?.stdout.trim()).toBe("cn|sk-test-0123456789");
    expect((await kc(["find-generic-password", "-s", platform, "-a", "https://platform.aicut.test", "-w"]))?.stdout.trim()).toBe("fcwj_test_0123456789abcdef");
    const onDisk = await readFile(join(dir, `${encodeURIComponent(own)}.json`), "utf8");
    expect(onDisk).not.toContain("sk-test-0123456789");
    expect((await kc(["delete-generic-password", "-s", own, "-a", "evolink"]))?.code).toBe(0);
    expect((await kc(["find-generic-password", "-s", own, "-a", "evolink", "-w"]))?.code).toBe(44);
  });

  it("DPAPI that did not answer reads as 「did not answer」 (null), never as 「no key」", async () => {
    const kc = windowsKeychain(sealing, dir);
    await kc(["-i"], 'add-generic-password -U -s "svc" -a "minimax" -l "x" -w abcdefgh12345678\n');
    const broken = windowsKeychain({ protect: async () => null, unprotect: async () => null }, dir);
    expect(await broken(["find-generic-password", "-s", "svc", "-a", "minimax", "-w"])).toBeNull();
    expect(await broken(["-i"], 'add-generic-password -U -s "svc" -a "heygen" -l "x" -w abcdefgh12345678\n')).toBeNull();
  });

  it("a store file that cannot be read is 「did not answer」, and is never written over (the other services' keys stay)", async () => {
    const kc = windowsKeychain(sealing, dir);
    const file = join(dir, `${encodeURIComponent("broken")}.json`);
    await writeFile(file, "{ not json");
    expect(await kc(["find-generic-password", "-s", "broken", "-a", "evolink", "-w"])).toBeNull();
    expect(await kc(["-i"], 'add-generic-password -U -s "broken" -a "evolink" -l "x" -w abcdefgh12345678\n')).toBeNull();
    expect(await readFile(file, "utf8")).toBe("{ not json");
  });

  it("saves at the same moment both stay (read, change, write under the file's lock)", async () => {
    const kc = windowsKeychain(sealing, dir);
    await Promise.all(["evolink", "minimax", "heygen", "wavespeed"].map((a) => kc(["-i"], `add-generic-password -U -s "together" -a "${a}" -l "x" -w abcdefgh12345678\n`)));
    for (const a of ["evolink", "minimax", "heygen", "wavespeed"]) expect((await kc(["find-generic-password", "-s", "together", "-a", a, "-w"]))?.code).toBe(0);
  });

  it("the tests' switch (AICUT_KEYCHAIN=none) is honoured: nothing is there, nothing is written", async () => {
    process.env.AICUT_KEYCHAIN = "none";
    try {
      const kc = windowsKeychain(sealing, dir);
      expect((await kc(["-i"], 'add-generic-password -U -s "svc" -a "wavespeed" -l "x" -w abcdefgh12345678\n'))?.code).toBe(44);
    } finally {
      delete process.env.AICUT_KEYCHAIN;
    }
  });
});

describe("program names", () => {
  it("`.exe` on Windows only", () => {
    expect(exe("ffmpeg", "win32")).toBe("ffmpeg.exe");
    expect(exe("whisper-cli", "darwin")).toBe("whisper-cli");
    expect(exe("ffprobe", "linux")).toBe("ffprobe");
  });
});

describe("paths in pages and shared code", () => {
  it("a macOS path splits exactly as split(\"/\") did, a backslash in a name included", () => {
    for (const p of ["/Users/x/Movies/a.mp4", "/a\\b/c.mp4", "relative/name.mov", "/ends/with/"]) expect(pathParts(p)).toEqual(p.split("/"));
    expect(fileBaseName("/ends/with/")).toBe("");
  });

  it("a Windows path splits on both slashes", () => {
    expect(pathParts("C:\\Users\\x\\Videos\\a.mp4")).toEqual(["C:", "Users", "x", "Videos", "a.mp4"]);
    expect(fileBaseName("D:/素材/b.mov")).toBe("b.mov");
    expect(fileBaseName("\\\\nas\\share\\c.wav")).toBe("c.wav");
  });
});

describe("runs from source", () => {
  it("Windows under Electron (pnpm desktop): tsx's script runs as Node, so the MCP child is not an Electron window", () => {
    expect(devTsx("win32", true).env).toEqual({ ELECTRON_RUN_AS_NODE: "1" });
    expect(devTsx("win32", false).env).toEqual({});
    expect(devTsx("darwin", true)).toEqual({ command: join(REPO_ROOT, "node_modules/.bin/tsx"), pre: [], env: {} });
  });

  it("on a Mac: tsx and Electron where they always were", () => {
    if (process.platform !== "darwin") return;
    expect(DEV_TSX).toEqual({ command: join(REPO_ROOT, "node_modules/.bin/tsx"), pre: [], env: {} });
    expect(DEV_ELECTRON).toBe(join(REPO_ROOT, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"));
  });
});
