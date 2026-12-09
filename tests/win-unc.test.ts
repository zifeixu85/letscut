import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { onThisComputer as revealable } from "../src/server/base/request-path.ts";
import { linkFile } from "../src/server/chat-files.ts";
import { pageTarget } from "../src/server/recording/recorder.ts";
import { inspectSource } from "../src/server/skills/library.ts";
import { importOverlay } from "../src/server/skills/overlay.ts";
import type { Services } from "../src/server/services.ts";
import { canonical } from "../src/server/voices/files.ts";

/**
 * A path a request names that is a share on another computer (\\host\share, //host/share): on Windows the server
 * would connect to it and hand over the user's Windows sign-in (NTLM). Every place that takes such a path refuses it
 * as not a local absolute path before it touches the disk (W4 follow-up). On a Mac these checks are what they were.
 *
 * Written on a Mac: `//` + a real file is a share to Windows' path rules, and on a Mac the same file (a doubled leading
 * slash is one slash there), so a check that let it through would go on to open it.
 */

const real = process.platform;
const as = (p: NodeJS.Platform) => Object.defineProperty(process, "platform", { value: p, configurable: true });
let dir: string;
let share: { file: string; folder: string; page: string };
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "aicut-win-unc-"));
  await mkdir(join(dir, "skill"));
  await writeFile(join(dir, "skill", "SKILL.md"), "---\nname: x\ndescription: x\n---\n");
  for (const f of ["a.png", "a.webm", "deck.html"]) await writeFile(join(dir, f), "x");
  share = { file: `/${join(dir, "a.png")}`, folder: `/${join(dir, "skill")}`, page: `/${join(dir, "deck.html")}` };
});
afterAll(() => rm(dir, { recursive: true, force: true }));
afterEach(() => as(real));

describe("on Windows a network share is refused where a request names a file", () => {
  it("显示在文件夹里 (/api/reveal)", () => {
    as("win32");
    expect(revealable("\\\\evil\\share\\a.png")).toBe(false);
    expect(revealable(share.file)).toBe(false);
    expect(revealable("C:\\v\\a.mp4")).toBe(true);
  });

  it("a file put into the chat", async () => {
    as("win32");
    await expect(linkFile(dir, share.file)).rejects.toThrow("需要文件的完整路径");
  });

  it("a recording sample for a cloned voice", async () => {
    as("win32");
    await expect(canonical(share.file)).rejects.toMatchObject({ key: "voices.server.absolutePath" });
  });

  it("an overlay a Skill made", async () => {
    as("win32");
    await expect(importOverlay({} as Services, "prj_x", `/${join(dir, "a.webm")}`, { start: 0, label: "x", author: "user" })).rejects.toThrow("要给完整路径");
  });

  it("a Skill folder to install", async () => {
    as("win32");
    await expect(inspectSource(share.folder)).rejects.toMatchObject({ key: "skills.server.whereFrom" });
  });

  it("a web page to record", () => {
    as("win32");
    expect(() => pageTarget(share.page)).toThrow("要给完整路径");
  });
});

describe("on a Mac, as before", () => {
  it("显示在文件夹里 takes any path (it only has to exist)", () => {
    if (real !== "darwin") return;
    expect(revealable("relative/a.mp4")).toBe(true);
    expect(revealable(share.file)).toBe(true);
  });

  it("a doubled leading slash is a path on this Mac", async () => {
    if (real !== "darwin") return;
    expect(pageTarget(share.page).url).toMatch(/^file:\/\/.*deck\.html$/);
    expect(await canonical(share.file)).toMatch(/a\.png$/);
  });
});
