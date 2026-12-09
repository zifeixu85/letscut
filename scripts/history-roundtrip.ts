// Check the undo history format (src/server/history-file.ts) against real projects, and measure it.
//
//   node_modules/.bin/tsx scripts/history-roundtrip.ts [projects folder] [work folder]
//
// The projects folder is only read: every project is copied twice into the work
// folder (default .aicut-dev/history-check), one copy kept in the format it was written in, the other converted to
// today's format. Then, project by project:
// 1. every undo step read back from the new format is byte for byte the snapshot the old file holds;
// 2. undo to the end and redo back on both copies: after every step both projects are byte for byte the same (the
//    clock is held still, so updatedAt does not differ).
// It prints the sizes before and after, and what one edit writes (bytes, milliseconds) in each format, and writes the
// same as JSON to <work folder>/report.json. Exit code 1 when anything differs.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { PRODUCT } from "../src/core/product.ts";

const source = resolve(process.argv[2] ?? join(homedir(), "Movies", PRODUCT.storage.dataDir, "projects"));
const work = resolve(process.argv[3] ?? join(import.meta.dirname, "..", ".aicut-dev", "history-check"));
process.env.AICUT_HOME = join(work, "home");
// the clock held still: undo and redo stamp updatedAt, which would differ between the two copies
const STILL = "2026-11-16T00:00:00.000Z";
Date.prototype.toISOString = () => STILL;

const { ProjectStore } = await import("../src/server/store.ts");
const { loadHistory, loadProject, saveProject } = await import("../src/server/store-files.ts");
const { replaceTogether } = await import("../src/server/base/json-file.ts");

rmSync(work, { recursive: true, force: true });
const OLD = join(work, "old");
const NEW = join(work, "new");
for (const d of [OLD, NEW]) mkdirSync(d, { recursive: true });

const size = (f: string) => (existsSync(f) ? statSync(f).size : 0);
const text = (p: unknown) => JSON.stringify(p);
type Row = { id: string; steps: number; before: number; after: number; ok: boolean; problem?: string };
const rows: Row[] = [];

const ids = readdirSync(source).filter((id) => /^prj_/.test(id) && existsSync(join(source, id, "project.json")));
for (const id of ids) {
  // the two files only (the media stays where the project points)
  for (const d of [OLD, NEW]) {
    mkdirSync(join(d, id));
    for (const f of ["project.json", "history.json"]) if (existsSync(join(source, id, f))) cpSync(join(source, id, f), join(d, id, f));
  }
  const before = size(join(OLD, id, "history.json"));
  // convert the second copy: read as it is, write in today's format
  const loaded = await loadProject(join(NEW, id));
  const history = await loadHistory(join(NEW, id), loaded.project, loaded.written);
  await saveProject(join(NEW, id), loaded.project, history.undo.slice(-50));
  const after = size(join(NEW, id, "history.json"));
  const row: Row = { id, steps: history.undo.length, before, after, ok: true };
  try {
    const oldStore = new ProjectStore(OLD);
    const newStore = new ProjectStore(NEW);
    // 1. each snapshot read back from the new format is the one in the old file
    await oldStore.get(id);
    await newStore.get(id);
    const inside = (s: object) => (s as { loaded: Map<string, { undo: Array<{ before: unknown }> }> }).loaded.get(id)!.undo;
    const a = inside(oldStore).slice(-50);
    const b = inside(newStore);
    if (a.length !== b.length) throw new Error(`撤销步数不一样：老 ${a.length}，新 ${b.length}`);
    for (let k = 0; k < a.length; k++) if (text(a[k]!.before) !== text(b[k]!.before)) throw new Error(`第 ${k + 1} 步的快照不一样`);
    // 2. undo to the end, then redo back: the same project after every step
    if (text(await oldStore.get(id)) !== text(await newStore.get(id))) throw new Error("打开时就不一样");
    let undone = 0;
    for (;;) {
      const x = await oldStore.undo(id).then(() => true, () => false);
      const y = await newStore.undo(id).then(() => true, () => false);
      if (x !== y) throw new Error(`撤销第 ${undone + 1} 步时一边能撤一边不能`);
      if (!x) break;
      undone++;
      if (text(await oldStore.get(id)) !== text(await newStore.get(id))) throw new Error(`撤销第 ${undone} 步后不一样`);
    }
    for (let k = 0; k < undone; k++) {
      await oldStore.redo(id);
      await newStore.redo(id);
      if (text(await oldStore.get(id)) !== text(await newStore.get(id))) throw new Error(`重做第 ${k + 1} 步后不一样`);
    }
    oldStore.forget(id);
    newStore.forget(id);
  } catch (e) {
    row.ok = false;
    row.problem = e instanceof Error ? e.message : String(e);
  }
  rows.push(row);
}

// one edit on the biggest history, written the old way (the list of whole snapshots) and the new way
const biggest = [...rows].sort((x, y) => y.before - x.before)[0]!;
const timing = async (dir: string, how: "old" | "new") => {
  const loaded = await loadProject(join(dir, biggest.id));
  const { undo } = await loadHistory(join(dir, biggest.id), loaded.project, loaded.written);
  const steps = undo.slice(-50);
  const project = JSON.stringify(loaded.project, null, 1);
  const t0 = performance.now();
  const history = how === "old" ? JSON.stringify(steps) : (await import("../src/server/history-file.ts")).encodeHistory(steps, loaded.project);
  await replaceTogether([{ path: join(dir, biggest.id, "history.json"), data: history }, { path: join(dir, biggest.id, "project.json"), data: project, keep: true }]);
  return { bytes: history.length + project.length, ms: Math.round(performance.now() - t0) };
};
const timeDir = join(work, "timing");
mkdirSync(join(timeDir, biggest.id), { recursive: true });
for (const f of ["project.json", "history.json"]) cpSync(join(source, biggest.id, f), join(timeDir, biggest.id, f));
const oldWrite = await timing(timeDir, "old");
// a real edit through the store after the format changed (what every edit costs from now on: the newest step only)
const store = new ProjectStore(NEW);
await store.get(biggest.id);
const edit = async (note: string) => {
  const t0 = performance.now();
  await store.edit(biggest.id, [{ type: "remember", note }], { author: "system", label: "核对" });
  return { bytes: size(join(NEW, biggest.id, "history.json")) + size(join(NEW, biggest.id, "project.json")), ms: Math.round(performance.now() - t0) };
};
const firstEdit = await edit("核对用的第一笔编辑");
const nextEdits = [await edit("第二笔"), await edit("第三笔"), await edit("第四笔")];
const newEdit = { bytes: nextEdits.at(-1)!.bytes, ms: Math.round(nextEdits.reduce((n, e) => n + e.ms, 0) / nextEdits.length) };

const MB = (b: number) => +(b / 1e6).toFixed(2);
const report = {
  source, projects: rows.length, ok: rows.filter((r) => r.ok).length,
  failed: rows.filter((r) => !r.ok).map((r) => ({ id: r.id, problem: r.problem })),
  stepsChecked: rows.reduce((n, r) => n + r.steps, 0),
  historyMB: { before: MB(rows.reduce((n, r) => n + r.before, 0)), after: MB(rows.reduce((n, r) => n + r.after, 0)) },
  biggest: { id: biggest.id, steps: biggest.steps, beforeMB: MB(biggest.before), afterMB: MB(biggest.after) },
  oneEditOnBiggest: {
    oldFormat: { MB: MB(oldWrite.bytes), ms: oldWrite.ms },
    newFormatFirstAfterOpen: { MB: MB(firstEdit.bytes), ms: firstEdit.ms },
    newFormatNext: { MB: MB(newEdit.bytes), msAverageOf3: newEdit.ms },
  },
};
writeFileSync(join(work, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
process.exit(report.failed.length ? 1 : 0);
