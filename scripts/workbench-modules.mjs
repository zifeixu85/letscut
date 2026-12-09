// Write the lists of workbench modules this build includes (七).
//
//   node scripts/workbench-modules.mjs          write the lists when they changed
//   node scripts/workbench-modules.mjs --check  only say whether they are up to date (exit 1 when not)
//
//   AICUT_WORKBENCHES=all (default) | none | clips,remix,…   which modules this build includes, by folder name
//   AICUT_WORKBENCHES_IN_REPO=1   write a list that leaves modules out even inside a git working folder (see below)
//
// The lists are checked in with every module. A list that leaves some out is written only in a copy (git archive …):
// in the shared working folder the next commit by anyone would carry the shorter list (docs/workbenches.md
// 「共用一台机器的规矩」), so there it is refused unless AICUT_WORKBENCHES_IN_REPO=1 says it is meant. --check never writes.
//
// Modules live in src/workbenches/<id> (the editor's own parts and community modules) or private/workbenches/<id> (the
// pro workbenches, left out of the public repository with the rest of private/). The lists import them through the
// alias @aicut/workbench/<id>/…, which tsconfig paths and scripts/edition-slots.mjs resolve to whichever root has it,
// so nothing outside private/ names a private path.
//
// Three lists, plain static imports, so dev (tsx), tests (vitest), the page (Vite) and the packaged server (esbuild)
// all read the same thing:
// - src/workbenches/installed.ts: the included modules' manifests (plain data; the page and the server read it)
// - src/server/workbench-modules.ts: each included module's register
// - src/web/workbench-pages.ts: the pages and settings pages to load on demand, so a module left out is not bundled
//   (an import.meta.glob over all folders would bundle every folder's page)
// Which modules are pro and which build leaves which out is a product decision: the manifests' `edition` is only data here;
// a build names what it includes. vite.config.ts and scripts/bundle.mjs run this before they build.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { usePrivate, WORKBENCH_ALIAS, WORKBENCH_ROOTS } from "./edition-slots.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const HEAD = "// 生成的文件，别手改：`pnpm modules`（scripts/workbench-modules.mjs）按 src/workbenches/*/manifest.ts 和 AICUT_WORKBENCHES 重新生成。";

/** folders under src/workbenches that belong to the editor, always in (分镜) */
export const EDITOR_PARTS = ["storyboard"];

/** the module roots this checkout builds from: private/workbenches only when private/ is used (scripts/edition-slots.mjs) */
const roots = (root) => WORKBENCH_ROOTS.filter((r) => existsSync(join(root, r)) && (!r.startsWith("private/") || usePrivate(root)));

/** module folder name → the root it is in; the same name in two roots is an error */
export function moduleDirs(root = ROOT) {
  const dirs = new Map();
  for (const r of roots(root)) {
    for (const d of readdirSync(join(root, r), { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      if (dirs.has(d.name)) throw new Error(`工作台 ${d.name} 同时在 ${dirs.get(d.name)} 和 ${r} 里`);
      dirs.set(d.name, r);
    }
  }
  return dirs;
}

const folders = (root) => [...moduleDirs(root).keys()].sort();
/** a file of module `id`, wherever it lives */
const fileOf = (root, id, rel) => join(root, moduleDirs(root).get(id) ?? "src/workbenches", id, rel);
const hasManifest = (root, id) => existsSync(fileOf(root, id, "manifest.ts"));
/** how the lists import a module's file */
const spec = (id, rel) => `${WORKBENCH_ALIAS}${id}/${rel}`;

/** every module folder (with a manifest, or not moved to one yet), by name: what AICUT_WORKBENCHES may name */
export function moduleFolders(root = ROOT) {
  return folders(root).filter((f) => !EDITOR_PARTS.includes(f));
}

/** the module folders this build includes; throws on a name that is no module */
export function includedModules(root = ROOT, wanted = process.env.AICUT_WORKBENCHES) {
  const all = moduleFolders(root);
  const w = (wanted ?? "all").trim();
  if (w === "" || w === "all") return all;
  if (w === "none") return [];
  const names = w.split(",").map((s) => s.trim()).filter(Boolean);
  const unknown = names.filter((n) => !all.includes(n));
  if (unknown.length) throw new Error(`AICUT_WORKBENCHES 里有不认识的工作台：${unknown.join("、")}（有的是：${all.join("、")}）`);
  return all.filter((f) => names.includes(f));
}

/** the included modules that have a manifest (the ones the generated lists register) */
export function installedModules(root = ROOT, wanted = process.env.AICUT_WORKBENCHES) {
  return includedModules(root, wanted).filter((id) => hasManifest(root, id));
}

const ident = (id) => `m_${id.replace(/[^\w]/g, "_")}`;

/** path (from the repo root) → the content it should have */
export function moduleLists(root = ROOT, wanted = process.env.AICUT_WORKBENCHES) {
  const ids = installedModules(root, wanted);
  for (const id of ids) {
    if (!existsSync(fileOf(root, id, "server.ts"))) throw new Error(`工作台 ${id} 有 manifest.ts 但没有 server.ts`);
  }
  const manifests = [
    HEAD,
    'import type { WorkbenchManifest } from "./define.ts";',
    ...ids.map((id) => `import ${ident(id)} from "${spec(id, "manifest.ts")}";`),
    "",
    "/** the workbench modules in this build, by folder name (the order they are shown in is each manifest's `order`) */",
    `export const INSTALLED: readonly WorkbenchManifest[] = [${ids.map(ident).join(", ")}];`,
    "",
  ].join("\n");
  const servers = [
    HEAD,
    'import type { Hono } from "hono";',
    'import type { Services } from "./services.ts";',
    ...ids.map((id) => `import { register as ${ident(id)} } from "${spec(id, "server.ts")}";`),
    "",
    "/** each installed module's server part: its routes, AI tools and recovery, registered at startup */",
    `export const MODULE_SERVERS: ReadonlyArray<{ id: string; register: (app: Hono, services: Services) => void }> = [${ids.map((id) => `{ id: "${id}", register: ${ident(id)} }`).join(", ")}];`,
    "",
  ].join("\n");
  // pages: the editor's parts, and every included module folder (one not moved to a manifest yet is still a module)
  const paged = [...EDITOR_PARTS, ...includedModules(root, wanted)].filter((id) => existsSync(fileOf(root, id, "web/index.tsx"))).sort();
  const withSettings = paged.filter((id) => existsSync(fileOf(root, id, "web/settings.tsx")));
  const pages = [
    HEAD,
    'import type { ComponentType } from "react";',
    'import type { WorkbenchSettingsModule } from "./components/WorkbenchSettings.tsx";',
    "",
    "/** the workbench pages in this build, loaded on demand (?wb=<id>) */",
    "export const PAGE_LOADERS: Readonly<Record<string, () => Promise<{ default: ComponentType }>>> = {",
    ...paged.map((id) => `  ${JSON.stringify(id)}: () => import("${spec(id, "web/index.tsx")}"),`),
    "};",
    "",
    "/** their settings pages (src/workbenches/<id>/web/settings.tsx), loaded when opened */",
    "export const SETTINGS_LOADERS: Readonly<Record<string, () => Promise<WorkbenchSettingsModule>>> = {",
    ...withSettings.map((id) => `  ${JSON.stringify(id)}: () => import("${spec(id, "web/settings.tsx")}"),`),
    "};",
    "",
  ].join("\n");
  return { "src/workbenches/installed.ts": manifests, "src/server/workbench-modules.ts": servers, "src/web/workbench-pages.ts": pages };
}

/** the lists that differ from what is on disk */
export function staleLists(root = ROOT, wanted = process.env.AICUT_WORKBENCHES) {
  return Object.entries(moduleLists(root, wanted))
    .filter(([path, text]) => !existsSync(join(root, path)) || readFileSync(join(root, path), "utf8") !== text)
    .map(([path]) => path);
}

/** a list leaving modules out, about to be written into a git working folder without AICUT_WORKBENCHES_IN_REPO=1 */
export function refusedInRepo(root = ROOT, wanted = process.env.AICUT_WORKBENCHES, inRepo = process.env.AICUT_WORKBENCHES_IN_REPO === "1") {
  const partial = includedModules(root, wanted).length !== moduleFolders(root).length;
  return partial && existsSync(join(root, ".git")) && !inRepo;
}

export function writeModuleLists(root = ROOT, wanted = process.env.AICUT_WORKBENCHES, inRepo = process.env.AICUT_WORKBENCHES_IN_REPO === "1") {
  if (refusedInRepo(root, wanted, inRepo)) {
    throw new Error(`AICUT_WORKBENCHES=${wanted} 会把仓库里的工作台清单改成只带 ${includedModules(root, wanted).join("、") || "（无）"}，别人一提交就带进去了：`
      + "到副本里做（git archive HEAD | tar -x -C <目录>）。确实要在这里写，加 AICUT_WORKBENCHES_IN_REPO=1，用完跑一次 pnpm modules 写回全带。");
  }
  const lists = moduleLists(root, wanted);
  const stale = staleLists(root, wanted);
  for (const path of stale) writeFileSync(join(root, path), lists[path]);
  return stale;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--check")) {
    const stale = staleLists();
    if (stale.length) {
      console.error(`工作台模块清单过期了：${stale.join("、")}。跑 pnpm modules`);
      process.exit(1);
    }
  } else {
    let written;
    try {
      written = writeModuleLists();
    } catch (e) {
      console.error(`✗ ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    }
    if (written.length) console.log(`工作台模块：${includedModules().join("、") || "（不带）"} → ${written.join("、")}`);
  }
}
