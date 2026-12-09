import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain .mjs script without types
import { includedModules, installedModules, moduleDirs, moduleLists, staleLists, writeModuleLists } from "../scripts/workbench-modules.mjs";
// @ts-expect-error a plain .mjs script without types
import { checkModules } from "../scripts/check-modules-out.mjs";
import { INSTALLED } from "../src/workbenches/installed.ts";
import { MODULES, WORKBENCHES } from "../src/workbenches/registry.ts";
import { reportFixed } from "./arch-lib.ts";
import { MODULE_REACH } from "./arch-baseline.ts";
import { moduleReach } from "./arch-rules.ts";

/**
 * 工作台做成可装卸的模块：清单、按清单加载、模块能引什么。
 * 分镜算剪辑台自己的，可装卸的是包装台、多语言台、切片台、混剪台。
 */

const ROOT = join(import.meta.dirname, "..");
/** the module folders this checkout has (src/workbenches and, here, private/workbenches), 分镜 aside */
const DIRS = moduleDirs(ROOT) as Map<string, string>;
const MODS = [...DIRS.keys()].filter((id) => id !== "storyboard").sort();

describe("模块清单", () => {
  it("生成的两份清单和文件夹一致（不一致时跑 pnpm modules）", () => {
    // always against all modules: a shorter list written into the repo (AICUT_WORKBENCHES in the shared folder) fails here
    expect(staleLists(ROOT, "all"), "跑 pnpm modules 重新生成（仓库里的清单要全带）").toEqual([]);
  });

  it("每个模块根目录下除了分镜，每个文件夹都是一个带 manifest.ts 的模块；manifest 的 id 就是文件夹名", () => {
    expect(installedModules(ROOT)).toEqual(MODS);
    for (const m of INSTALLED) {
      expect(MODS).toContain(m.id);
      expect(existsSync(join(ROOT, DIRS.get(m.id)!, m.id, "web/index.tsx")), `${m.id} 没有页面`).toBe(true);
    }
  });

  it("构建参数 AICUT_WORKBENCHES 点名带哪些；默认全带；不认识的名字直接报错", () => {
    expect(includedModules(ROOT, undefined)).toEqual(MODS);
    expect(includedModules(ROOT, "all")).toEqual(includedModules(ROOT, undefined));
    expect(includedModules(ROOT, "none")).toEqual([]);
    if (MODS.length >= 2) expect(includedModules(ROOT, `${MODS[1]}, ${MODS[0]}`)).toEqual([MODS[0], MODS[1]]);
    expect(() => includedModules(ROOT, "storyboard")).toThrow(/不认识/);
    expect(() => includedModules(ROOT, "no-such-module")).toThrow(/不认识/);
  });

  it("清单经别名引模块；不带的模块不在三份清单里；分镜总在", () => {
    const first = MODS[0];
    const lists = moduleLists(ROOT, first ?? "none") as Record<string, string>;
    const all = Object.values(lists).join("\n");
    for (const left of MODS.slice(1)) expect(all, left).not.toContain(`workbench/${left}/`);
    expect(lists["src/web/workbench-pages.ts"]).toContain('"storyboard": () => import("@aicut/workbench/storyboard/web/index.tsx")');
    if (first) expect(lists["src/server/workbench-modules.ts"]).toContain(`@aicut/workbench/${first}/server.ts`);
    expect(all, "清单里不按路径引 private/").not.toMatch(/private\//);
  });

  it("在 git 工作区里不许写少了模块的清单，除非 AICUT_WORKBENCHES_IN_REPO=1；全带照写", () => {
    const root = mkdtempSync(join(tmpdir(), "aicut-modules-repo-"));
    try {
      for (const id of ["alpha", "beta"]) {
        mkdirSync(join(root, "src/workbenches", id, "web"), { recursive: true });
        writeFileSync(join(root, "src/workbenches", id, "manifest.ts"), "export default {};");
        writeFileSync(join(root, "src/workbenches", id, "server.ts"), "export function register() {}");
        writeFileSync(join(root, "src/workbenches", id, "web/index.tsx"), "export default () => null;");
      }
      mkdirSync(join(root, "src/server"), { recursive: true });
      mkdirSync(join(root, "src/web"), { recursive: true });
      mkdirSync(join(root, ".git"));
      expect(() => writeModuleLists(root, "alpha", false)).toThrow(/到副本里做/);
      expect(() => writeModuleLists(root, "none", false)).toThrow(/到副本里做/);
      expect(existsSync(join(root, "src/workbenches/installed.ts")), "拒绝时一个文件都不写").toBe(false);
      expect(writeModuleLists(root, "alpha,beta", false)).toHaveLength(3);
      expect(writeModuleLists(root, "alpha", true)).toHaveLength(3);
      rmSync(join(root, ".git"), { recursive: true });
      expect(writeModuleLists(root, "beta", false), "副本里（没有 .git）照写").toHaveLength(3);
      expect(staleLists(root, "all")).toHaveLength(3);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // needs three modules to leave one out, keep two and miss one: the checkout with private/ has the four workbenches
  it.runIf(MODS.length >= 3)("产物扫描：不带的模块留下路由或目录名就算没去干净；带的模块找不到路由就算缺", () => {
    const [a, b, c] = MODS as [string, string, string];
    const dir = mkdtempSync(join(tmpdir(), "aicut-modules-out-"));
    try {
      mkdirSync(join(dir, "assets"));
      writeFileSync(join(dir, "server.mjs"), `app.route("/api/wb/${a}"); app.route("/api/wb/${b}");`);
      writeFileSync(join(dir, "assets", "page.js"), `fetch("/api/wb/${a}/sessions")`);
      const clean = checkModules([dir], `${a},${b}`, ROOT);
      expect(clean).toMatchObject({ leftIn: [], missing: [], left: MODS.filter((m) => m !== a && m !== b) });
      writeFileSync(join(dir, "assets", "late.js"), `// ${DIRS.get(c)}/${c}/web/index.tsx`);
      expect(checkModules([dir], `${a},${b}`, ROOT).leftIn).toEqual([expect.stringContaining(`${c}：`)]);
      expect(checkModules([dir], `${a},${b},${c}`, ROOT).missing).toEqual([c]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // the four workbenches are in private/ (left out of the public repository)
  it.runIf(MODS.length === 4)("用户看不出变化：工作台、首页大卡片的顺序和名字、颜色和以前一样", () => {
    expect(WORKBENCHES.map((w) => w.id)).toEqual(["editor", "package", "localize", "clips", "remix", "storyboard"]);
    expect(MODULES.map((w) => `${w.name}/${w.color}/${w.status}/${w.icon}`)).toEqual(["包装台/cobalt/beta/layers", "多语言台/teal/beta/globe", "切片台/olive/beta/scissors", "混剪台/rose/beta/shuffle"]);
  });
});

describe("模块只引该引的", () => {
  it("服务端的模块接口在单元测试里能直接加载（不起进程、不读钥匙串），里面的名字都在", async () => {
    const api = await import("../src/server/module-api.ts");
    for (const name of ["registerTool", "workbenchDir", "defineKinds", "live", "probe", "transcribe", "runStructured", "renderProject", "deliverFolder", "recordUsage", "readSettings"]) {
      expect(api, name).toHaveProperty(name);
    }
  }, 30_000); // the first import of the whole server (several hundred files): ~1 s alone, over 5 s when the Mac is busy


  it("模块引剪辑台的文件：不比基线多（迁到模块接口后从基线删掉）", () => {
    const now = moduleReach();
    const known = new Set(MODULE_REACH);
    reportFixed("模块 → 剪辑台", MODULE_REACH.filter((k) => !now.includes(k)));
    expect(now.filter((k) => !known.has(k)), "模块只引 src/core、src/web/components|lib|ui 和 src/workbenches/define.ts；要用剪辑台的能力，从 src/server/module-api.ts、src/web/module-api.ts 引；接口里没有的先问底座").toEqual([]);
  });
});
