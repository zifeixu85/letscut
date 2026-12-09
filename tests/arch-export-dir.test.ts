import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultExportDir } from "../src/server/delivery.ts";

// 一条测试把导出文件夹设到一个还没建的临时文件夹，exportFolder() 退回默认值，
// 往用户真的 ~/Downloads 里放了一个文件。tests/arch-setup-all.ts 让每个测试文件的默认导出文件夹都是临时文件夹。
describe("测试不往真的「下载」和「桌面」里交付", () => {
  it("没传 home 时，默认导出文件夹是测试自己的临时文件夹", () => {
    const dir = defaultExportDir();
    expect(dir).toBe(process.env.AICUT_DEFAULT_EXPORT_DIR);
    expect(dir.startsWith(tmpdir())).toBe(true);
    expect(dir.startsWith(join(homedir(), "Downloads"))).toBe(false);
    expect(dir.startsWith(join(homedir(), "Desktop"))).toBe(false);
  });

  it("传了 home 的照旧按那个 home 找（应用里的行为不变）", () => {
    expect(defaultExportDir("/nonexistent-home-for-this-test")).toBe("/nonexistent-home-for-this-test");
  });
});
