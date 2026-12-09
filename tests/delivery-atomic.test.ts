import { vi } from "vitest";
// app data in a temp dir (set before any module reads it); the export folder is set inside it, never the user's own
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-delivery-atomic-test-${process.pid}`;
});
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DATA_ROOT } from "../src/server/config.ts";
import { deliverExport, deliverFolder } from "../src/server/delivery.ts";
import { writeSettings } from "../src/server/services.ts";

/**
 * Handing a finished video to the user's export folder (src/server/delivery.ts): the copy is made under a hidden name
 * and only then named, so a copy cut off halfway — the app closing, a full disk — never leaves half a video under a
 * real name. What a closed app left is cleared only when it is exactly ours, for this very name, and its process is
 * gone; the user's own files are never replaced or removed.
 */

// the copy: as fs does it, unless a test makes it stop halfway (throws) or hang halfway (the app closed meanwhile);
// `stuck` counts the copies that are hanging (a delivery that reached one can never go on). Naming (see `naming`):
// `meet` holds folder deliveries just before they name their copy until that many are there, so they name at once;
// `appear` puts a user's own file or folder of the name there at the moment it is being named; `noLinks` is a disk
// without hard links (exFAT…)
const copy = vi.hoisted(() => ({
  mode: "real" as "real" | "fail" | "hang",
  stuck: 0,
  meet: 0,
  waiting: [] as Array<() => void>,
  appear: null as null | { path: string; folder: boolean; ino?: number },
  noLinks: false,
}));
vi.mock("node:fs/promises", async (orig) => {
  const fs = await orig<typeof import("node:fs/promises")>();
  /** the user's file or folder appears now, if this is the name it was set to appear under (once) */
  const appearAt = async (path: unknown) => {
    const a = copy.appear;
    if (!a || a.ino !== undefined || String(path) !== a.path) return;
    if (a.folder) await fs.mkdir(a.path);
    else await fs.writeFile(a.path, "用户的");
    a.ino = (await fs.stat(a.path)).ino;
  };
  return {
    ...fs,
    rm: async (path: string, o?: object) => {
      // a folder delivery removes its marker right before naming: wait there for the others
      if (copy.meet && String(path).endsWith("/.aicut-part")) {
        await new Promise<void>((go) => {
          copy.waiting.push(go);
          if (copy.waiting.length >= copy.meet) for (const w of copy.waiting.splice(0)) w();
        });
      }
      return fs.rm(path, o);
    },
    mkdir: async (path: string, o?: { recursive?: boolean }) => { if (!o?.recursive) await appearAt(path); return fs.mkdir(path, o as never); },
    open: async (path: string, flags?: string, mode?: number) => { await appearAt(path); return fs.open(path, flags, mode); },
    rename: async (from: string, to: string) => { await appearAt(to); return fs.rename(from, to); },
    link: async (from: string, to: string) => {
      if (copy.noLinks) throw Object.assign(new Error("这个盘不支持硬链接"), { code: "ENOTSUP" });
      return fs.link(from, to);
    },
    copyFile: async (from: string, to: string, mode?: number) => {
      if (copy.mode === "real") return fs.copyFile(from, to, mode);
      const whole = await fs.readFile(from);
      await fs.writeFile(to, whole.subarray(0, Math.floor(whole.length / 2)));
      if (copy.mode === "fail") throw new Error("磁盘满了");
      copy.stuck++;
      return new Promise<void>(() => {}); // never ends: the app closed during the copy
    },
  };
});

/** the export folder of the test running: a fresh one for each test (beforeEach) */
let OUT = "";
const SRC = join(DATA_ROOT, "app-exports");
const VIDEO = "片子-成片-v3.mp4";
const WHOLE = Buffer.alloc(64 * 1024, 7);

/**
 * A process id no process has: above the system's highest (99999 on macOS), and checked to be gone before it is used.
 * Not a child started and waited for: its id could be given to a new process again, and a test that starts processes
 * belongs to the heavy group.
 */
function gonePid(): number {
  for (let pid = 4_000_000; ; pid++) {
    try { process.kill(pid, 0); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ESRCH") return pid; }
  }
}
const GONE = gonePid();

const files = async (dir = OUT) => (await readdir(dir)).sort();
/**
 * The app closing during a copy, as the disk then looks: wait until the delivery is inside the copy that never ends
 * (not merely past making its hidden half folder: until its copy starts it would go on), then give its half copy
 * the id of a process that is gone. 2026-11-13: waiting only for the half folder let the first delivery of a folder
 * carry on after the test had renamed it, take the folder's name, and the retry got 「多尺寸 (2)」 under load.
 */
const closedDuringCopy = async () => {
  await vi.waitFor(() => expect(copy.stuck).toBe(1), { timeout: 5_000, interval: 10 });
  expect((await files()).filter((f) => !f.startsWith("."))).toEqual([]);
  return appGone((await inProgress())!);
};
/** the half copy a copy in progress is writing (this process is alive) */
const inProgress = async () => (await files()).find((f) => new RegExp(`\\.aicut-${process.pid}-[\\w-]{6}\\.part$`).test(f));
/** how the disk looks once the app that was copying has gone: the same half copy, its process no longer there */
const appGone = async (half: string) => {
  const left = half.replace(`.aicut-${process.pid}-`, `.aicut-${GONE}-`);
  await rename(join(OUT, half), join(OUT, left));
  return left;
};

beforeAll(async () => {
  await mkdir(SRC, { recursive: true });
  await writeFile(join(SRC, VIDEO), WHOLE);
  await mkdir(join(SRC, "多尺寸"), { recursive: true });
  await writeFile(join(SRC, "多尺寸", "9x16.mp4"), WHOLE);
  await writeFile(join(SRC, "多尺寸", "16x9.mp4"), WHOLE);
});

beforeEach(async () => {
  copy.mode = "real";
  copy.stuck = 0;
  copy.meet = 0;
  copy.waiting = [];
  copy.appear = null;
  copy.noLinks = false;
  // a folder of its own: a delivery left hanging by an earlier test can never write into this one
  OUT = await mkdtemp(join(DATA_ROOT, "导出-"));
  await writeSettings({ exportDir: OUT });
});

afterAll(async () => {
  await rm(DATA_ROOT, { recursive: true, force: true });
});

describe("a video handed to the export folder", () => {
  it("is there whole under its name, and a taken name gets 「(2)」 without touching the user's file", async () => {
    await writeFile(join(OUT, VIDEO), "用户自己的");
    const r = await deliverExport(join(SRC, VIDEO));
    expect(r.error).toBeUndefined();
    expect(r.path).toBe(join(OUT, "片子-成片-v3 (2).mp4"));
    expect(await files()).toEqual(["片子-成片-v3 (2).mp4", VIDEO]);
    expect(await readFile(join(OUT, VIDEO), "utf8")).toBe("用户自己的");
    expect((await readFile(r.path)).equals(WHOLE)).toBe(true);
  });

  it("a copy that fails halfway leaves nothing in the folder", async () => {
    await writeFile(join(OUT, "别的.txt"), "用户的");
    copy.mode = "fail";
    const r = await deliverExport(join(SRC, VIDEO));
    expect(r.error).toMatch(/磁盘满了/);
    // the same as table words, so the page says it in its own language
    expect(r.errorMsg).toEqual({ key: "errors.deliverFailed", params: { folder: OUT, reason: "磁盘满了" } });
    expect(r.error).toBe(`没能放进导出文件夹（${OUT}）：磁盘满了`);
    expect(r.path).toBe(join(SRC, VIDEO));
    expect(await files()).toEqual(["别的.txt"]);
  });

  it("closed during the copy: no half video under a real name; delivered again, one whole copy, no 「(2)」, the half one gone", async () => {
    copy.mode = "hang";
    void deliverExport(join(SRC, VIDEO));
    await closedDuringCopy();

    // the app starts again and the video is delivered again
    copy.mode = "real";
    const r = await deliverExport(join(SRC, VIDEO));
    expect(r.error).toBeUndefined();
    expect(r.path).toBe(join(OUT, VIDEO));
    expect(await files()).toEqual([VIDEO]);
    expect((await readFile(join(OUT, VIDEO))).equals(WHOLE)).toBe(true);
  });

  it("leaves alone everything that is not exactly a gone process's half copy of this very name", async () => {
    const keep = [
      // a hidden file of the user's that only looks like ours
      `.${VIDEO}.aicut-notours.part`,
      `.${VIDEO}.aicut-${GONE}-abc.part`,
      `.${VIDEO}.aicut-${GONE}-abcdef.part.bak`,
      // ours, but for another name (「(2)」 of it, or another video)
      `.片子-成片-v3 (2).mp4.aicut-${GONE}-abcdef.part`,
      `.别的.mp4.aicut-${GONE}-abcdef.part`,
      // ours for this name, but its process is still running (another task may be copying it right now)
      `.${VIDEO}.aicut-${process.pid}-abcdef.part`,
    ];
    for (const f of keep) await writeFile(join(OUT, f), "半个");
    // and a folder of that name: only files are cleared for a file
    await mkdir(join(OUT, `.${VIDEO}.aicut-${GONE}-folder.part`));
    const left = `.${VIDEO}.aicut-${GONE}-zZ_9-x.part`;
    await writeFile(join(OUT, left), "半个");

    const r = await deliverExport(join(SRC, VIDEO));
    expect(r.path).toBe(join(OUT, VIDEO));
    expect(await files()).toEqual([...keep, `.${VIDEO}.aicut-${GONE}-folder.part`, VIDEO].sort());
  });
});

describe("a folder of results handed to the export folder", () => {
  it("closed halfway: nothing under the folder's name; delivered again, one whole folder without the marker", async () => {
    copy.mode = "hang";
    void deliverFolder(join(SRC, "多尺寸"));
    const half = await closedDuringCopy();
    expect(await readdir(join(OUT, half))).toContain(".aicut-part");

    copy.mode = "real";
    const r = await deliverFolder(join(SRC, "多尺寸"));
    expect(r.error).toBeUndefined();
    expect(r.path).toBe(join(OUT, "多尺寸"));
    expect(await files()).toEqual(["多尺寸"]);
    expect(await files(r.path)).toEqual(["16x9.mp4", "9x16.mp4"]);
    for (const f of ["16x9.mp4", "9x16.mp4"]) expect((await readFile(join(r.path, f))).equals(WHOLE)).toBe(true);
  });

  it("a hidden folder without the marker, or whose process is running, is left alone", async () => {
    const bare = `.多尺寸.aicut-${GONE}-abcdef.part`;
    await mkdir(join(OUT, bare));
    await writeFile(join(OUT, bare, "用户的.txt"), "用户的");
    const busy = `.多尺寸.aicut-${process.pid}-abcdef.part`;
    await mkdir(join(OUT, busy));
    await writeFile(join(OUT, busy, ".aicut-part"), "{}");
    const r = await deliverFolder(join(SRC, "多尺寸"));
    expect(r.path).toBe(join(OUT, "多尺寸"));
    expect(await files()).toEqual([busy, bare, "多尺寸"].sort());
    expect(await files(join(OUT, bare))).toEqual(["用户的.txt"]);
  });

  it("a taken folder name gets 「(2)」 and the user's folder is left as it is", async () => {
    await mkdir(join(OUT, "多尺寸"));
    await writeFile(join(OUT, "多尺寸", "用户的.txt"), "用户的");
    const r = await deliverFolder(join(SRC, "多尺寸"));
    expect(r.path).toBe(join(OUT, "多尺寸 (2)"));
    expect(await readdir(join(OUT, "多尺寸"))).toEqual(["用户的.txt"]);
    copy.mode = "fail";
    const failed = await deliverFolder(join(SRC, "多尺寸"));
    expect(failed.error).toMatch(/磁盘满了/);
    expect(failed.errorMsg?.key).toBe("errors.deliverFailed");
    expect(await files()).toEqual(["多尺寸", "多尺寸 (2)"]);
  });
});

describe("naming: the name is taken first, then the copy put under it", () => {
  const whole = async (folder: string) => {
    expect(await files(folder)).toEqual(["16x9.mp4", "9x16.mp4"]);
    for (const f of ["16x9.mp4", "9x16.mp4"]) expect((await readFile(join(folder, f))).equals(WHOLE)).toBe(true);
  };

  it("two deliveries of one folder name at the very same moment: one gets the name, the other 「(2)」, neither fails", async () => {
    copy.meet = 2;
    const both = await Promise.all([deliverFolder(join(SRC, "多尺寸")), deliverFolder(join(SRC, "多尺寸"))]);
    expect(both.map((r) => r.error)).toEqual([undefined, undefined]);
    expect(both.map((r) => r.path).sort()).toEqual([join(OUT, "多尺寸"), join(OUT, "多尺寸 (2)")]);
    expect(await files()).toEqual(["多尺寸", "多尺寸 (2)"]);
    for (const r of both) await whole(r.path);
  });

  it("an empty folder of the user's appearing under the name right as it is named stays as it is; ours goes to 「(2)」", async () => {
    copy.appear = { path: join(OUT, "多尺寸"), folder: true };
    const r = await deliverFolder(join(SRC, "多尺寸"));
    expect(r.error).toBeUndefined();
    expect(r.path).toBe(join(OUT, "多尺寸 (2)"));
    await whole(r.path);
    // the very folder the user made, still empty
    expect((await stat(join(OUT, "多尺寸"))).ino).toBe(copy.appear.ino);
    expect(await files(join(OUT, "多尺寸"))).toEqual([]);
    expect(await files()).toEqual(["多尺寸", "多尺寸 (2)"]);
  });

  it("a disk without hard links: a file of the user's appearing under the name right then stays; ours goes to 「(2)」", async () => {
    copy.noLinks = true;
    copy.appear = { path: join(OUT, VIDEO), folder: false };
    const r = await deliverExport(join(SRC, VIDEO));
    expect(r.error).toBeUndefined();
    expect(r.path).toBe(join(OUT, "片子-成片-v3 (2).mp4"));
    expect(await readFile(join(OUT, VIDEO), "utf8")).toBe("用户的");
    expect((await readFile(r.path)).equals(WHOLE)).toBe(true);
    expect(await files()).toEqual(["片子-成片-v3 (2).mp4", VIDEO]);
  });

  it("a disk without hard links, nothing in the way: the file under its name, nothing else left", async () => {
    copy.noLinks = true;
    const r = await deliverExport(join(SRC, VIDEO));
    expect(r.path).toBe(join(OUT, VIDEO));
    expect((await readFile(r.path)).equals(WHOLE)).toBe(true);
    expect(await files()).toEqual([VIDEO]);
  });
});
