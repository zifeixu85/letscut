// Check a built product for the workbench modules it should and should not have.
//
//   AICUT_WORKBENCHES=clips,remix node scripts/check-modules-out.mjs <built folder>…   (default: all modules)
//
// Every module left out of the build (AICUT_WORKBENCHES) must leave no trace in any text file under the folders: not
// its routes (/api/wb/<id>), not its folder (workbenches/<id>/). Every module included must be there (its routes).
// scripts/package-share.mjs runs it on the app it packs; it can be run on dist/web and dist/app as well.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { includedModules, moduleFolders } from "./workbench-modules.mjs";

const TEXT = /\.(m?js|cjs|json|html|css|map|txt)$/;

const textFiles = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = join(dir, e.name);
  return e.isSymbolicLink() ? [] : e.isDirectory() ? textFiles(p) : TEXT.test(e.name) && statSync(p).size < 200 * 1024 * 1024 ? [p] : [];
});

/** what gives a module away in a built file */
const traces = (id) => [`/api/wb/${id}`, `workbenches/${id}/`];

/** { leftIn: ["remix in dist/app/server.mjs (/api/wb/remix)"…], missing: ["clips"…] } */
export function checkModules(dirs, wanted = process.env.AICUT_WORKBENCHES, root) {
  const included = includedModules(root, wanted);
  const left = moduleFolders(root).filter((m) => !included.includes(m));
  const leftIn = [];
  const seen = new Set();
  for (const dir of dirs) {
    for (const f of textFiles(dir)) {
      const text = readFileSync(f, "utf8");
      for (const id of left) for (const t of traces(id)) if (text.includes(t)) leftIn.push(`${id}：${f}（${t}）`);
      for (const id of included) if (text.includes(`/api/wb/${id}`)) seen.add(id);
    }
  }
  return { included, left, leftIn, missing: included.filter((id) => !seen.has(id)) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dirs = process.argv.slice(2);
  if (!dirs.length) { console.error("用法：node scripts/check-modules-out.mjs <构建出来的目录>…"); process.exit(2); }
  const r = checkModules(dirs);
  if (r.leftIn.length) { console.error(`✗ 不该带的工作台还在包里：\n${r.leftIn.join("\n")}`); process.exit(1); }
  if (r.missing.length) { console.error(`✗ 该带的工作台不在包里：${r.missing.join("、")}`); process.exit(1); }
  console.log(`✓ 工作台：带了 ${r.included.join("、") || "（无）"}；没带 ${r.left.join("、") || "（无）"}，包里也找不到它们`);
}
