import { vi } from "vitest";
// a stand-in for the recogniser (set before any module reads the folder) and a data folder of its own
const env = vi.hoisted(() => {
  const before = { home: process.env.AICUT_HOME, whisper: process.env.AICUT_WHISPER_DIR };
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-relisten-test-${process.pid}`;
  process.env.AICUT_HOME = `${root}/home`;
  process.env.AICUT_WHISPER_DIR = `${root}/whisper`;
  return { before, root };
});
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { US, type Asset } from "../src/core/model.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { callTool, type ToolContext } from "../src/server/tools.ts";

const answer = { transcription: [{ offsets: { from: 0, to: 1000 }, text: "我会把", tokens: [
  { text: "我", id: 1, p: 1, t_dtw: 266, offsets: { from: 2640, to: 2780 } },
  { text: "会", id: 2, p: 1, t_dtw: 280, offsets: { from: 2780, to: 2900 } },
  { text: "把", id: 3, p: 1, t_dtw: 292, offsets: { from: 2900, to: 3080 } },
] }] };

describe("重听这段", { timeout: 30_000 }, () => {
  const dir = join(env.root, "whisper");
  const args = join(env.root, "args.log");
  let services: Services;
  let projectId: string;
  const talk: Asset = { id: "a1", kind: "audio", name: "t.wav", path: join(env.root, "t.wav"), duration: 20 * US, hasAudio: true, role: "voice", tags: [] };
  const mute: Asset = { ...talk, id: "a2", path: join(env.root, "m.mp4"), hasAudio: false, kind: "video", width: 16, height: 16 };
  const ctx = () => ({ author: "ai", services }) as unknown as ToolContext;
  const listen = (input: Record<string, unknown>) => callTool("relisten", { projectId, assetId: "a1", ...input }, ctx());

  beforeAll(async () => {
    await mkdir(dir, { recursive: true });
    await mkdir(process.env.AICUT_HOME!, { recursive: true });
    await writeFile(join(dir, "ggml-large-v3-turbo-q5_0.bin"), "x");
    await writeFile(join(env.root, "answer.json"), JSON.stringify(answer));
    // writes down how it was started and answers in the file after -of
    await writeFile(join(dir, "whisper-cli"), `#!/bin/sh\nprintf '%s\\n' "$@" > '${args}'\nwhile [ $# -gt 0 ]; do [ "$1" = -of ] && cp '${join(env.root, "answer.json")}' "$2.json"; shift; done\n`);
    await chmod(join(dir, "whisper-cli"), 0o755);
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=220:duration=20", talk.path]);
    const store = new ProjectStore(join(env.root, "projects"));
    services = new Services(store, new Jobs());
    const p = await store.create("重听");
    projectId = p.id;
    await store.edit(p.id, [{ type: "addAssets", assets: [talk, mute] }], { author: "user", label: "素材" });
  });

  afterAll(async () => {
    await rm(env.root, { recursive: true, force: true });
    for (const [key, value] of [["AICUT_HOME", env.before.home], ["AICUT_WHISPER_DIR", env.before.whisper]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  it("gives each word's time in the source, with a second of sound either side of the range", async () => {
    const r = await listen({ start: 10, end: 12 }) as { text: string; from: number; to: number; words: Array<{ text: string; start: number; end: number }> };
    expect(r).toMatchObject({ text: "我会把", from: 9, to: 13 });
    // 9 s into the source plus 2.66 s into what was heard
    expect(r.words[0]).toMatchObject({ text: "我" });
    expect(r.words[0]!.start).toBeCloseTo(11.64, 1);
    expect(r.words.map((w) => w.text)).toEqual(["我", "会", "把"]);
  });

  it("listens without a prompt: on a few seconds its words come back as speech", async () => {
    await listen({ start: 10, end: 12 });
    expect(await readFile(args, "utf8")).not.toContain("--prompt");
  });

  it("stays inside the source", async () => {
    await expect(listen({ start: 0, end: 2 })).resolves.toMatchObject({ from: 0, to: 3 });
    await expect(listen({ start: 18, end: 30 })).resolves.toMatchObject({ from: 17, to: 20 });
  });

  it("only listens: the project stays as it was", async () => {
    const before = (await services.store.get(projectId)).version;
    await listen({ start: 10, end: 12 });
    expect((await services.store.get(projectId)).version).toBe(before);
  });

  it("refuses a range it cannot hear", async () => {
    await expect(listen({ start: 12, end: 10 })).rejects.toThrow("结束时间");
    await expect(listen({ start: 0, end: 31 })).rejects.toThrow("30 秒");
    await expect(listen({ start: 25, end: 28 })).rejects.toThrow("超出");
    await expect(listen({ assetId: "nope", start: 0, end: 2 })).rejects.toThrow("素材");
    await expect(listen({ assetId: "a2", start: 0, end: 2 })).rejects.toThrow("音轨");
  });
});
