import { vi } from "vitest";

/** the copy into the export folder: when held, it writes half the file and stops there (as if the app were killed) */
const copy = vi.hoisted(() => ({ hold: false }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    copyFile: async (from: string, to: string, mode?: number) => {
      if (!copy.hold) return fs.copyFile(from, to, mode);
      const data = await fs.readFile(from);
      await fs.writeFile(to, data.subarray(0, data.length / 2));
      await new Promise(() => {});
    },
  };
});

import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { deliverExport, exportFolder } from "../src/server/delivery.ts";

/**
 * 往导出文件夹拷到一半应用被关掉（服务端停下时宽限时间里没拷完、被 SIGKILL）：导出文件夹里不会出现一个看着完整、其实
 * 只有一半的成片——拷的时候用的是隐藏名，拷完才起正式的名字；那个进程留下的隐藏半截，下次交付同名文件时清掉。
 */

const box = mkdtempSync(join(tmpdir(), "aicut-delivery-half-"));
afterAll(() => rmSync(box, { recursive: true, force: true }));

describe("交付拷到一半被打断", () => {
  it("拷的时候看不到正式名字；死掉的进程留下的半截下次清掉，交付的是完整的文件", async () => {
    const src = join(box, "成片-v3.mp4");
    writeFileSync(src, Buffer.alloc(64 * 1024, 7));
    const { path: dir } = await exportFolder();
    copy.hold = true;
    void deliverExport(src);
    let half: string | undefined;
    for (let k = 0; k < 200 && !half; k++) {
      half = readdirSync(dir).find((f) => f.startsWith(".成片-v3.mp4.aicut-"));
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(half, "隐藏的半截在拷").toBeDefined();
    expect(readdirSync(dir).filter((f) => !f.startsWith(".")), "正式的名字还没有").toEqual([]);

    // that process is gone now: its half copy carries a pid nobody has
    const dead = half!.replace(/\.aicut-\d+-/, ".aicut-999999-");
    renameSync(join(dir, half!), join(dir, dead));
    copy.hold = false;
    const r = await deliverExport(src);
    expect(r.error).toBeUndefined();
    expect(readFileSync(r.path).length).toBe(64 * 1024);
    expect(readdirSync(dir).filter((f) => f.includes("999999")), "死掉的进程留下的半截清掉了").toEqual([]);
  });
});
