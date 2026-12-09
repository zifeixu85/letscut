// Which projects use files in the cache folder (src/server/cache-refs.ts). Read only.
//
//   node_modules/.bin/tsx scripts/cache-refs.ts [data folder]      (default: this edition's data folder under ~/Movies)
//
// Prints a count per cache folder and per project, then one line per file; `--json` prints the list as JSON.
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { PRODUCT } from "../src/core/product.ts";
import { cacheReferences } from "../src/server/cache-refs.ts";

const args = process.argv.slice(2);
const json = args.includes("--json");
const home = resolve(args.find((a) => !a.startsWith("--")) ?? join(homedir(), "Movies", PRODUCT.storage.dataDir));
const refs = await cacheReferences(join(home, "projects"), join(home, "cache"));
if (json) {
  console.log(JSON.stringify(refs, null, 2));
} else {
  const by = (key: (r: (typeof refs)[number]) => string) => Object.entries(refs.reduce<Record<string, number>>((n, r) => ({ ...n, [key(r)]: (n[key(r)] ?? 0) + 1 }), {}));
  console.log(`${home}：${new Set(refs.map((r) => r.projectId)).size} 个项目引用了缓存里的 ${refs.length} 个文件`);
  console.log(`按缓存文件夹：${by((r) => r.folder).map(([k, n]) => `${k} ${n}`).join("，")}`);
  console.log(`只在撤销记录里：${refs.filter((r) => r.historyOnly).length}；文件已经不在了：${refs.filter((r) => !r.exists).length}`);
  for (const r of refs) console.log(`${r.projectId}「${r.projectName}」 ${r.at}${r.historyOnly ? "（撤销记录）" : ""}${r.exists ? "" : "（不在了）"}  ${r.path}`);
}
