import { describe, expect, it } from "vitest";
import { run, SECURITY_BIN } from "../src/server/process.ts";

/** 测试永远不碰真的钥匙串（tests/arch-setup-all.ts 给每个测试文件设 AICUT_KEYCHAIN=none） */
describe("测试里的钥匙串", () => {
  it("每个测试文件都默认关掉钥匙串，自带 Key 存在临时文件里", () => {
    expect(process.env.AICUT_KEYCHAIN).toBe("none");
    expect(process.env.AICUT_KEYS_FILE).toMatch(/aicut-test-keys-|\.json$/);
  });

  it("关掉时 security 一律答「没有这一项」，不真跑（读、写、删都一样）", async () => {
    for (const args of [["find-generic-password", "-s", "x", "-a", "y", "-w"], ["-i"], ["delete-generic-password", "-s", "x"]]) {
      expect(await run(SECURITY_BIN, args, { check: false, input: "add-generic-password -s x -a y -w secret\n" })).toMatchObject({ code: 44, stdout: "" });
    }
    await expect(run(SECURITY_BIN, ["find-generic-password"])).rejects.toThrow(/退出码 44/);
  });
});
