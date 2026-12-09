import { vi } from "vitest";
// the Trash of this test only (moveToTrash uses ~/.Trash)
const env = vi.hoisted(() => {
  const root = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/aicut-files-trash-${process.pid}`;
  process.env.HOME = `${root}/user`;
  return { root, trash: `${root}/user/.Trash` };
});

import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { moveToTrash } from "../src/server/files.ts";

/** moveToTrash 的「放进废纸篓时用的名字」只认一个普通名字；带斜杠、「.」「..」、空的都退回原来的名字。 */

afterAll(() => rmSync(env.root, { recursive: true, force: true }));
let n = 0;
const item = () => { const p = join(env.root, `草稿-${++n}`); mkdirSync(p, { recursive: true }); writeFileSync(join(p, "x"), "x"); return p; };

describe("移到废纸篓时用的名字", () => {
  it("给了普通名字：用它（同名时 Finder 那样加编号）", async () => {
    expect(await moveToTrash(item(), "更新")).toBe(join(env.trash, "更新"));
    expect(await moveToTrash(item(), "更新")).toBe(join(env.trash, "更新 2"));
  });

  it("带斜杠、「.」「..」、空的：退回原来的名字，不会落到废纸篓外面", async () => {
    for (const bad of ["../逃出去", "a/b", "a\\b", ".", "..", ""]) {
      const p = item();
      const own = p.split("/").pop()!;
      expect(await moveToTrash(p, bad), JSON.stringify(bad)).toBe(join(env.trash, own));
      expect(existsSync(p)).toBe(false);
    }
    expect(existsSync(join(env.root, "user", "逃出去"))).toBe(false);
    expect(readdirSync(env.trash).every((f) => !f.includes("/"))).toBe(true);
  });
});
