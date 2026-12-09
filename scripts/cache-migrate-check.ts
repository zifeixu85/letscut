// Run the move of generated files out of the cache (src/server/cache-migrate.ts) on a copy of a data folder, and check
// it (before the server does it for real at start).
//
//   node_modules/.bin/tsx scripts/cache-migrate-check.ts [data folder] [work folder]
//
// This edition's data folder is only read: its projects (project.json, history.json) and the cache
// files they point to are copied into the work folder (default .aicut-dev/cache-migrate-check; cache files as APFS
// clones, their own files), the copies are pointed at the copied cache, and the move runs there. Checked:
// - afterwards no project (nor undo snapshot) points into the cache at a file that is there;
// - every moved file is under projects/<id>/media/ and has the same content as the original cache file;
// - files already gone are listed, not an error; every project still opens;
// - nothing in the data folder changed (size and modification time of every file read).
// Prints a report (also <work folder>/report.json). Exit code 1 when a check fails.
import { constants, copyFileSync, cpSync, createReadStream, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { PRODUCT } from "../src/core/product.ts";

const source = resolve(process.argv[2] ?? join(homedir(), "Movies", PRODUCT.storage.dataDir));
const work = resolve(process.argv[3] ?? join(import.meta.dirname, "..", ".aicut-dev", "cache-migrate-check"));
const home = join(work, "home");
process.env.AICUT_HOME = home;

const { cacheReferences } = await import("../src/server/cache-refs.ts");
const { migrateCacheRefs } = await import("../src/server/cache-migrate.ts");
const { ProjectStore } = await import("../src/server/store.ts");

const sha1 = (f: string) => new Promise<string>((done, fail) => {
  const h = createHash("sha1");
  createReadStream(f).on("data", (c) => h.update(c)).on("end", () => done(h.digest("hex"))).on("error", fail);
});
const stamp = (f: string) => { const s = statSync(f); return `${s.size}:${s.mtimeMs}`; };

rmSync(work, { recursive: true, force: true });
const realProjects = join(source, "projects");
const realCache = join(source, "cache");
const copyProjects = join(home, "projects");
const copyCache = join(home, "cache");

// 1. what the real data points to (read only), and how every file read looks now
const refs = await cacheReferences(realProjects, realCache);
const touched = new Map<string, string>();
for (const id of readdirSync(realProjects)) for (const f of ["project.json", "history.json"]) {
  const p = join(realProjects, id, f);
  if (existsSync(p)) touched.set(p, stamp(p));
}
for (const r of refs) if (r.exists) touched.set(r.path, stamp(r.path));

// 2. the copy: the projects that point into the cache, and the cache files they point to (clones)
const ids = [...new Set(refs.map((r) => r.projectId))];
for (const id of ids) {
  mkdirSync(join(copyProjects, id), { recursive: true });
  for (const f of ["project.json", "history.json"]) if (existsSync(join(realProjects, id, f))) cpSync(join(realProjects, id, f), join(copyProjects, id, f));
}
const toCopy = new Map<string, string>();
for (const r of refs) {
  const copy = join(copyCache, relative(realCache, r.path));
  toCopy.set(r.path, copy);
  if (r.exists && !existsSync(copy)) {
    mkdirSync(dirname(copy), { recursive: true });
    copyFileSync(r.path, copy, constants.COPYFILE_FICLONE);
  }
}
const store = new ProjectStore(copyProjects);
for (const id of ids) await store.replacePaths(id, toCopy);

// 3. the move, on the copy
const report = await migrateCacheRefs(store, copyCache);

// 4. checks
const problems: string[] = [];
const expected = refs.filter((r) => r.exists);
const movedFrom = new Set(report.moved.map((m) => m.from));
for (const r of expected) if (!movedFrom.has(toCopy.get(r.path)!)) problems.push(`没搬：${r.projectId} ${r.path}`);
for (const m of report.moved) {
  if (!m.to.startsWith(join(copyProjects, m.projectId, "media") + "/")) problems.push(`搬到了项目目录外：${m.to}`);
  const original = [...toCopy].find(([, c]) => c === m.from)?.[0];
  if (!original || (await sha1(m.to)) !== (await sha1(original))) problems.push(`内容不一样：${m.to}`);
}
const left = (await cacheReferences(copyProjects, copyCache)).filter((r) => r.exists);
for (const r of left) problems.push(`还指着缓存：${r.projectId} ${r.at} ${r.path}`);
if (report.failed.length) problems.push(...report.failed.map((f) => `失败：${f.projectId} ${f.path ?? ""} ${f.error}`));
const reopened = new ProjectStore(copyProjects);
for (const id of ids) await reopened.get(id).catch((e: unknown) => problems.push(`打不开：${id} ${String(e)}`));
for (const [f, before] of touched) if (!existsSync(f) || stamp(f) !== before) problems.push(`原件变了：${f}`);

const out = {
  source,
  referencing: { projects: ids.length, files: refs.length, onlyInUndo: refs.filter((r) => r.historyOnly).length, byFolder: Object.fromEntries([...new Set(refs.map((r) => r.folder))].map((f) => [f, refs.filter((r) => r.folder === f).length])) },
  moved: report.moved.length,
  missing: report.missing.map((m) => ({ projectId: m.projectId, at: m.at, path: relative(copyCache, m.path), ...(m.to ? { nowPointsTo: relative(copyProjects, m.to) } : {}) })),
  failed: report.failed.length,
  remaining: report.remaining,
  originalsUnchanged: ![...touched].some(([f, b]) => !existsSync(f) || stamp(f) !== b),
  problems,
};
writeFileSync(join(work, "report.json"), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
process.exit(problems.length ? 1 : 0);
