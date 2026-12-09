import { PRODUCT } from "../src/core/product.ts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { deleteAicutDraft, SIDE_CAR } from "../src/jianying/draft.ts";
import { inside } from "../src/server/base/paths.ts";
import { codeFiles, matchClose, reportFixed, source } from "./arch-lib.ts";

/**
 * 「这个路径在不在某个目录里」一律走 src/server/base/paths.ts 的 inside(dir, file)：按目录比、先规整。
 * 字符串前缀（`file.startsWith(DIR)`）会把 …/web-s2 当成 …/web 里面的，也比不上写成 "//" 或结尾带 "/" 的目录。
 */

/**
 * `.startsWith(…)` whose argument looks like a folder: a separator, a template ending in "/", or a name like DIR / root /
 * folder. Not `startsWith("/")` (is it absolute) and not the `relative()` check `startsWith(\`..${sep}\`)` (that one is right).
 */
const FOLDER_NAME = /\bsep\b|\/`\s*$|\b(?:[A-Z_]*(?:DIR|ROOT|DIST)|[a-z]*(?:Dir|Root|Folder)|dir|root|folder)\b/;
const FOLDERISH = { test: (args: string): boolean => !args.includes("..") && FOLDER_NAME.test(args) };

/** server-side code (not page code) that tests a path with startsWith against something folder-like: file → how many */
export function pathPrefixChecks(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of codeFiles()) {
    if (f.startsWith("src/web/") || /^(src|private)\/workbenches\/[^/]+\/web\//.test(f) || f.startsWith("src/core/") || f === "src/server/base/paths.ts") continue;
    const { code } = source(f);
    for (const m of code.matchAll(/\.startsWith\s*\(/g)) {
      const open = m.index! + m[0].length - 1;
      const end = matchClose(code, open);
      if (end < 0) continue;
      if (FOLDERISH.test(code.slice(open + 1, end - 1))) out[f] = (out[f] ?? 0) + 1;
    }
  }
  return out;
}

/**
 * 2026-11-13 记的。都已经是对的写法（先 resolve 或 realpath、再接分隔符），只是各写各的；改成 inside() 时删掉这一条。
 * 例外，可以一直留着：skills/library.ts 比的是 GitHub 上仓库里的路径（字符串，不在本机盘上）；desktop/main.cjs 比的是
 * 网址（窗口密钥只给本机的编辑页）。
 */
const BASELINE: Record<string, number> = {
  "src/desktop/main.cjs": 1,
  "src/desktop/render-graphic.cjs": 1,
  "src/server/canvas/mine.ts": 1,
  "src/server/exports.ts": 2,
  "src/server/generate/approve.ts": 1,
  "src/server/generate/client.ts": 1,
  "src/server/motion/render-motion.cjs": 1,
  "src/server/skills/library.ts": 2,
  "src/server/visuals/broll.ts": 1,
  "src/server/visuals/three.ts": 1,
  "private/workbenches/clips/server.ts": 1,
};

describe("路径在不在目录里，走 inside()", () => {
  it("服务端里拿 startsWith 判断路径在不在目录里的地方：不比基线多", () => {
    const now = pathPrefixChecks();
    reportFixed("startsWith 判断目录", Object.keys(BASELINE).filter((f) => (now[f] ?? 0) < BASELINE[f]!).map((f) => `${f}: ${now[f] ?? 0} < ${BASELINE[f]}`));
    const over = Object.entries(now).filter(([f, n]) => n > (BASELINE[f] ?? 0)).map(([f, n]) => `${f}: ${n}`);
    expect(over, "用 src/server/base/paths.ts 的 inside(dir, file)").toEqual([]);
  });

  it("认得出：分隔符、结尾 / 的模板、像目录的名字；不管只比文件名前缀的", () => {
    const hit = (args: string) => FOLDERISH.test(args);
    expect(hit("`${resolve(FILES)}${sep}`")).toBe(true);
    expect(hit("`${draftsRoot}/`")).toBe(true);
    expect(hit("WEB_DIST")).toBe(true);
    expect(hit("MOTION_DIR")).toBe(true);
    expect(hit("threeRoot + path.sep")).toBe(true);
    expect(hit('"gfx_"')).toBe(false);
    expect(hit('"/"')).toBe(false);
    expect(hit("`..${sep}`")).toBe(false);
    expect(hit("`${p.id}-${kind}-`")).toBe(false);
    expect(hit('"http"')).toBe(false);
  });
});

describe("inside(dir, file)", () => {
  it("按目录比、先规整：兄弟目录、目录本身、.. 出去、写法不规整", () => {
    expect(inside("/a/web", "/a/web/assets/x.js")).toBe(true);
    expect(inside("/a//web/", "/a/web/x.js")).toBe(true);
    expect(inside("/a/web", "/a/web-s2/x.js")).toBe(false);
    expect(inside("/a/web", "/a/web")).toBe(false);
    expect(inside("/a/web", "/a/web/../web-s2/x")).toBe(false);
    expect(inside("/a/web", "/a/web/assets/../x.js")).toBe(true);
    expect(inside("/a/web", "/a/web/..x.js")).toBe(true);
    expect(inside("/a/web", "/etc/hosts")).toBe(false);
  });

  it("删剪映草稿：「草稿目录/../别处」不算草稿，就算那里也有 本应用 的标记文件", async () => {
    const root = mkdtempSync(join(tmpdir(), "aicut-drafts-"));
    try {
      mkdirSync(join(root, "drafts"));
      mkdirSync(join(root, "elsewhere"));
      writeFileSync(join(root, "elsewhere", SIDE_CAR), "{}");
      await expect(deleteAicutDraft(join(root, "drafts"), join(root, "drafts", "..", "elsewhere"))).rejects.toThrow(`只能删除 ${PRODUCT.name} 导出的草稿`);
      await expect(deleteAicutDraft(join(root, "drafts"), join(root, "drafts"))).rejects.toThrow(/只能删除/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

