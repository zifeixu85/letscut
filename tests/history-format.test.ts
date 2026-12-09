import { PRODUCT } from "../src/core/product.ts";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHECKPOINT, HISTORY_FORMAT } from "../src/server/history-file.ts";
import { ProjectStore } from "../src/server/store.ts";

/**
 * 撤销记录改存「改了什么」（server-base.md 10.2 做法 B）：内存里每步仍是整份快照，撤销行为不变；
 * 盘上每步只存差异，每 20 步一份完整的，每步带校验码。老格式照常读、下次保存写成新格式；新版本写的不写回去；
 * 差异坏了退到最近一份完整快照、说清楚丢了哪几步，项目照常打开。
 */

let root: string;
beforeAll(async () => { root = await mkdtemp(join(tmpdir(), "aicut-history-format-")); });
afterAll(() => rm(root, { recursive: true, force: true }));

let n = 0;
const fresh = () => new ProjectStore(join(root, `p${n++}`));
const json = (s: ProjectStore, id: string) => s.get(id).then((p) => JSON.stringify({ ...p, updatedAt: "", version: 0 }));
const histFile = (s: ProjectStore, id: string) => join(s.projectDir(id), "history.json");
const reopen = (s: ProjectStore, id: string) => new ProjectStore(join(s.projectDir(id), ".."));

/** a project with `steps` edits, each adding a long caption-like note to its memory (big snapshots, small changes) */
async function edited(steps: number): Promise<{ s: ProjectStore; id: string; states: string[] }> {
  const s = fresh();
  const p = await s.create("撤销");
  const states = [await json(s, p.id)];
  await s.edit(p.id, [{ type: "remember", note: "很长的一段说明。".repeat(2000) }], { author: "user", label: "第 0 步" }).catch(async () => {
    await s.edit(p.id, [{ type: "rename", name: "很长".repeat(4000) }], { author: "user", label: "第 0 步" });
  });
  states.push(await json(s, p.id));
  for (let k = 1; k < steps; k++) {
    await s.edit(p.id, [{ type: "rename", name: `第 ${k} 步` }], { author: "user", label: `第 ${k} 步` });
    states.push(await json(s, p.id));
  }
  return { s, id: p.id, states };
}

async function undoAll(s: ProjectStore, id: string, states: string[]): Promise<number> {
  let k = states.length - 1;
  for (;;) {
    try { await s.undo(id); } catch { break; }
    k--;
    expect(await json(s, id), `撤销到第 ${k} 个状态`).toBe(states[k]);
  }
  return k;
}

describe("撤销记录的新格式", () => {
  it("存成格式 2：每步是差异、每 20 步一份完整的，比整份快照小得多；重开后逐步撤销到头、再重做回来，每一步都一样", async () => {
    const { s, id, states } = await edited(45);
    const file = JSON.parse(readFileSync(histFile(s, id), "utf8")) as { format: number; steps: Array<{ full?: unknown; patch?: unknown; sum: string }> };
    expect(file.format).toBe(HISTORY_FORMAT);
    expect(file.steps).toHaveLength(45);
    expect(file.steps.filter((x) => x.full).length).toBe(Math.floor(44 / CHECKPOINT));
    const whole = JSON.stringify(file.steps.map(() => JSON.parse(states[1]!))).length;
    expect(statSync(histFile(s, id)).size, "比 45 份整份快照小得多").toBeLessThan(whole / 5);

    const again = reopen(s, id);
    expect(await undoAll(again, id, states)).toBe(0);
    for (let k = 1; k < states.length; k++) {
      await again.redo(id);
      expect(await json(again, id), `重做到第 ${k} 个状态`).toBe(states[k]);
    }
  });

  it("老格式（一串整份快照）照常读；下一次保存写成格式 2，撤销照旧一路回到开头", async () => {
    const { s, id, states } = await edited(6);
    // write the old format as the app did before: the steps with their whole snapshots
    const old = await reopen(s, id).history(id);
    expect(old.undo).toHaveLength(6);
    const loaded = reopen(s, id);
    const steps = (loaded as unknown as { loaded: Map<string, { undo: unknown[] }> });
    await loaded.get(id);
    const oldHistory = JSON.stringify(steps.loaded.get(id)!.undo);
    const projectFile = join(s.projectDir(id), "project.json");
    const projectText = readFileSync(projectFile, "utf8");
    writeFileSync(histFile(s, id), oldHistory);
    const fromOld = reopen(s, id);
    expect(await undoAll(fromOld, id, states)).toBe(0);
    // undoing saved as it went (the project is back at the start): put the old-format files back
    writeFileSync(histFile(s, id), oldHistory);
    writeFileSync(projectFile, projectText);
    // the next save writes the new format
    const writer = reopen(s, id);
    await writer.edit(id, [{ type: "rename", name: "老转新" }], { author: "user", label: "老转新" });
    expect(JSON.parse(readFileSync(histFile(s, id), "utf8")).format).toBe(HISTORY_FORMAT);
    expect(await undoAll(reopen(s, id), id, [...states, await json(writer, id)])).toBe(0);
  });

  it("中间一步的差异坏了：项目照常打开，坏的那步到下一份完整快照之间丢掉、说清楚是哪几步，更老的照常能撤", async () => {
    const { s, id, states } = await edited(45);
    const file = JSON.parse(readFileSync(histFile(s, id), "utf8")) as { steps: Array<{ label: string; full?: unknown; patch?: unknown }> };
    // step 34 (10th from the newest): a difference that does not fit
    file.steps[34]!.patch = { o: { name: { s: "被改坏了" } } };
    writeFileSync(histFile(s, id), JSON.stringify(file));
    const again = reopen(s, id);
    expect(await json(again, id)).toBe(states.at(-1));
    const h = await again.history(id);
    expect(h.note).toMatch(/撤销记录里有 \d+ 步读不回来（第 34 步/);
    // the newer steps are there; the lost ones go at once down to the whole snapshot (index 24 = 20th from the newest)
    expect(h.undo.length).toBeLessThan(45);
    expect(h.undo.length).toBeGreaterThanOrEqual(45 - 10 - 1 - 1);
    for (let k = 0; k < 10; k++) await again.undo(id);
    expect(await json(again, id)).toBe(states[35]);
    await again.undo(id);
    expect(await json(again, id), "跳过坏的几步，退到最近一份完整快照").toBe(states[24]);
  });

  it("新版本写的撤销记录：项目只读打开，说清楚；什么都不写回去", async () => {
    const { s, id } = await edited(3);
    const file = JSON.parse(readFileSync(histFile(s, id), "utf8")) as { format: number };
    file.format = HISTORY_FORMAT + 1;
    writeFileSync(histFile(s, id), JSON.stringify(file));
    const before = readFileSync(histFile(s, id), "utf8");
    const again = reopen(s, id);
    expect(await again.readOnly(id)).toMatch(`撤销记录是新版本的 ${PRODUCT.name} 写的`);
    await expect(again.edit(id, [{ type: "rename", name: "旧版改" }], { author: "user", label: "改" })).rejects.toThrow(/新版本/);
    expect(readFileSync(histFile(s, id), "utf8")).toBe(before);
  });
});
