/**
 * How long the project list takes (store.list): the first call reads and parses every project.json (what every call
 * did before the summary cache), the next ones only check each file's stamp. Run on a copy, never on the real folder:
 *   node_modules/.bin/tsx scripts/store-list-bench.ts <projects folder to copy> [times]
 */
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectStore } from "../src/server/store.ts";

const from = process.argv[2];
const times = Number(process.argv[3] ?? 5);
if (!from || !existsSync(from)) throw new Error("给一个项目文件夹（会先复制一份，只读原来的）");
const box = mkdtempSync(join(tmpdir(), "aicut-list-bench-"));
let bytes = 0;
for (const name of readdirSync(from)) {
  const file = join(from, name, "project.json");
  if (!existsSync(file)) continue;
  cpSync(file, join(box, name, "project.json"));
  bytes += (await import("node:fs")).statSync(file).size;
}
const time = async (store: ProjectStore) => { const t0 = performance.now(); const n = (await store.list()).length; return { n, ms: performance.now() - t0 }; };
await time(new ProjectStore(box)); // warm up the code itself
// a new store has no summaries yet: it parses every file, which is what each call cost before
const full: number[] = [];
for (let k = 0; k < times; k++) full.push((await time(new ProjectStore(box))).ms);
full.sort((a, b) => a - b);
const store = new ProjectStore(box);
const first = await time(store);
const ms = () => time(store);
const next: number[] = [];
for (let k = 0; k < times; k++) next.push((await ms()).ms);
next.sort((a, b) => a - b);
process.stdout.write(`${first.n} 个项目，${(bytes / 1048576).toFixed(1)} MB\n全部解析（等于以前每次）：中位数 ${full[Math.floor(full.length / 2)]!.toFixed(0)} ms（${times} 次）\n之后（没变）：中位数 ${next[Math.floor(next.length / 2)]!.toFixed(1)} ms（${times} 次）\n`);
rmSync(box, { recursive: true, force: true });
