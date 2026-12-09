import { mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DATA_ROOT, JIANYING_DRAFTS, PROJECTS_DIR } from "../src/server/config.ts";
import { defaultExportDir } from "../src/server/delivery.ts";
import { codexModels } from "../src/server/agent-models.ts";
import { moveToTrash } from "../src/server/files.ts";
import { codexHome, userCodexModel } from "../src/server/settings.ts";

/**
 * 测试不碰用户自己的东西：一个测试文件什么都不设时，数据目录、剪映草稿目录、我的声音的档案、
 * 废纸篓、默认导出文件夹都落在临时目录（tests/arch-setup-all.ts），不落在 ~/Movies、~/Downloads、~/.Trash。
 * 钥匙串另有 tests/arch-keychain.test.ts。这个文件故意什么都不设。
 */

const temp = tmpdir();
const real = userInfo().homedir;

describe("测试默认不碰真实目录", () => {
  it("数据目录、项目目录在临时目录里，不在默认数据目录", () => {
    for (const dir of [DATA_ROOT, PROJECTS_DIR]) {
      expect(dir.startsWith(temp), dir).toBe(true);
      expect(dir.startsWith(join(real, "Movies"))).toBe(false);
    }
  });

  it("剪映草稿目录、我的声音的档案、默认导出文件夹在临时目录里", () => {
    expect(JIANYING_DRAFTS.startsWith(temp)).toBe(true);
    expect(process.env.AICUT_VOICE_TOOLKIT_HOME?.startsWith(temp)).toBe(true);
    expect(defaultExportDir().startsWith(temp)).toBe(true);
  });

  it("HOME 还是用户自己的时，移到废纸篓落在测试自己的废纸篓", async () => {
    expect(homedir()).toBe(real);
    const box = mkdtempSync(join(temp, "aicut-trash-item-"));
    const item = join(box, "要删的");
    writeFileSync(item, "x");
    const where = await moveToTrash(item);
    expect(where?.startsWith(process.env.AICUT_TEST_TRASH!)).toBe(true);
    expect(where?.startsWith(join(real, ".Trash"))).toBe(false);
  });

  it("Codex 的配置和模型列表（~/.codex）读的是测试自己的空目录：答案不随真实的 config.toml 变", async () => {
    expect(homedir()).toBe(real);
    expect(codexHome().startsWith(temp), codexHome()).toBe(true);
    expect(codexHome().startsWith(join(real, ".codex"))).toBe(false);
    expect(userCodexModel()).toBeUndefined();
    const listed = await codexModels.models();
    expect(listed.default).toBeUndefined();
  });

  it("设了 CODEX_HOME 就照 Codex 自己的规矩读那里", () => {
    const before = process.env.CODEX_HOME;
    const own = mkdtempSync(join(temp, "aicut-codex-home-"));
    writeFileSync(join(own, "config.toml"), 'model = "gpt-own"\n');
    process.env.CODEX_HOME = own;
    try {
      expect(codexHome()).toBe(own);
      expect(userCodexModel()).toBe("gpt-own");
    } finally {
      if (before === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = before;
    }
  });
});

