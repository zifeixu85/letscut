import { vi } from "vitest";
// app data in a temp dir of its own (set before any module reads it)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-canvas-usage-test-${process.pid}`;
});

import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readCanvas, type CanvasItem } from "../src/core/canvas/model.ts";
import { startCanvasGeneration } from "../src/server/canvas/generate.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { Jobs, Services, writeSettings } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { readUsage } from "../src/server/usage.ts";

vi.setConfig({ testTimeout: 30_000 });

/** 画布写文本是一次花 token 的 AI 调用：和别处一样记到项目的 usage.jsonl（docs/workbenches.md「AI 消耗」） */

const TOKENS = { input_tokens: 900, cached_input_tokens: 100, output_tokens: 240, reasoning_output_tokens: 0 };
let services: Services;

beforeAll(async () => {
  await mkdir(DATA_ROOT, { recursive: true });
  // a stand-in for the local Codex: answers the schema and reports its tokens, as the real one does
  const answer = join(DATA_ROOT, "answer.json");
  const codex = join(DATA_ROOT, "codex");
  await writeFile(answer, JSON.stringify({ texts: ["冰里藏着空格子", "所以冰浮在水上"] }));
  await writeFile(codex, `#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done\ncp '${answer}' "$out"\necho '${JSON.stringify({ type: "turn.completed", usage: TOKENS })}'\n`);
  await chmod(codex, 0o755);
  await writeSettings({ agent: "codex", codexPath: codex });
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
});
afterAll(async () => {
  await rm(DATA_ROOT, { recursive: true, force: true });
});

describe("画布生成的 AI 消耗", () => {
  it("写文本那次调用记进项目账本，带标签和 token", async () => {
    const p = await services.store.create("画布记账");
    const src: CanvasItem = { id: "t1", kind: "text", x: 0, y: 0, w: 240, h: 88, text: "大多数东西冻住会沉下去", from: [], by: "user", at: "2026-11-13T00:00:00.000Z" };
    await services.store.edit(p.id, [{ type: "editCanvas", put: [src] }], { author: "user", label: "画布：放卡" });
    const { items, done } = await startCanvasGeneration(services, p.id, { kind: "text", refs: ["t1"], prompt: "写两句旁白", count: 2 } as Parameters<typeof startCanvasGeneration>[2]);
    await done;
    expect(readCanvas((await services.store.get(p.id)).canvas).items[items[0]!]?.text).toBe("冰里藏着空格子");
    const ledger = await readUsage(services.store.projectDir(p.id));
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ label: "画布：写文本", source: "codex" });
    expect((ledger[0]!.input ?? 0) + (ledger[0]!.output ?? 0)).toBeGreaterThan(0);
  });
});
