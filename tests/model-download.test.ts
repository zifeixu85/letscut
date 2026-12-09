import { vi } from "vitest";
// a data folder of its own, and a speech model folder with nothing in it: packs land here, never in the real one
const env = vi.hoisted(() => {
  const before = { home: process.env.AICUT_HOME, whisper: process.env.AICUT_WHISPER_DIR, gate: process.env.AICUT_WINDOW_GATE };
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-model-download-test-${process.pid}`;
  process.env.AICUT_HOME = `${root}/home`;
  process.env.AICUT_WHISPER_DIR = `${root}/whisper`;
  delete process.env.AICUT_WINDOW_GATE;
  return { before, root };
});
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHub } from "../src/server/agent-flow.ts";
import { AGENT_INSTRUCTIONS, turnRules } from "../src/server/agent-prompt.ts";
import { PACKS_DIR } from "../src/server/config.ts";
import { capabilities, modelOffer, PACKS, removePack, registerCapabilityRoutes } from "../src/server/enhance/packs.ts";
import { callTool, type ToolContext } from "../src/server/tools.ts";
import { setWindowSecret, WINDOW_HEADER } from "../src/server/window-gate.ts";
import { stepNote } from "../src/web/lib/auto-flow.ts";
import { downloadStage, offerRows, sizeText, waitText } from "../src/web/lib/model-offer.ts";

const SECRET = "s".repeat(40);
const data = Buffer.alloc(300_000, 7);
const until = async (done: () => Promise<boolean>) => {
  for (let i = 0; i < 400; i++) {
    if (await done()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out");
};

describe("a model the AI wants", { timeout: 30_000 }, () => {
  let server: Server;
  let url = "";
  let hold = false;
  const app = new Hono();
  const pack = () => capabilities().then((c) => c.packs.find((p) => p.id === "test-model"));
  const post = (path: string, headers: Record<string, string> = {}) => app.request(path, { method: "POST", headers });

  beforeAll(async () => {
    await mkdir(process.env.AICUT_HOME!, { recursive: true });
    server = createServer((req, res) => {
      if (hold) { res.writeHead(200, { "content-length": data.length }); res.write(data.subarray(0, 1000)); return; }
      res.writeHead(200, { "content-length": data.length });
      res.end(data);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/model.bin`;
    PACKS.push({ id: "test-model", name: "测试模型", purpose: "试一下", license: "MIT", files: [{ name: "model.bin", urls: [url], sha256: createHash("sha256").update(data).digest("hex"), size: data.length }] });
    registerCapabilityRoutes(app);
    setWindowSecret(SECRET);
  });

  beforeEach(async () => {
    hold = false;
    await removePack("test-model");
  });

  afterAll(async () => {
    PACKS.pop();
    setWindowSecret("");
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await rm(env.root, { recursive: true, force: true });
    for (const [key, value] of [["AICUT_HOME", env.before.home], ["AICUT_WHISPER_DIR", env.before.whisper], ["AICUT_WINDOW_GATE", env.before.gate]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  it("only downloads when a person clicks in the window, not when the AI calls the API", async () => {
    const r = await post("/api/packs/test-model/download");
    expect(r.status).toBe(403);
    expect((await pack())?.download).toBeNull();
    expect(existsSync(join2())).toBe(false);
    expect((await post("/api/packs/test-model/download", { [WINDOW_HEADER]: "wrong" })).status).toBe(403);
  });

  it("downloads once into the packs folder for every project", async () => {
    expect((await post("/api/packs/test-model/download", { [WINDOW_HEADER]: SECRET })).status).toBe(200);
    await until(async () => (await pack())?.installed === true);
    expect(await readFile(join2())).toEqual(data);
    expect(await modelOffer("test-model", "试")).toBeNull();
  });

  it("shows progress and can be cancelled", async () => {
    hold = true;
    await post("/api/packs/test-model/download", { [WINDOW_HEADER]: SECRET });
    await until(async () => ((await pack())?.download?.received ?? 0) > 0);
    expect((await pack())?.download).toMatchObject({ status: "downloading", received: 1000, total: data.length });
    await post("/api/packs/test-model/cancel");
    await until(async () => (await pack())?.download?.status === "error");
    expect((await pack())?.download?.message).toBe("已取消");
    expect((await pack())?.installed).toBe(false);
  });

  it("says how long it will take only when the speed was measured", async () => {
    const measured = await modelOffer("test-model", "逐字听一遍，找准切点");
    expect(measured).toMatchObject({ packId: "test-model", name: "测试模型", size: data.length, purpose: "逐字听一遍，找准切点" });
    expect(measured!.seconds).toBeGreaterThanOrEqual(0);
    const urls = PACKS.at(-1)!.files[0]!.urls;
    urls[0] = "http://127.0.0.1:9/nothing";
    try {
      expect(await modelOffer("test-model", "试")).not.toHaveProperty("seconds");
    } finally {
      urls[0] = url;
    }
  });

  it("the AI can only offer what is in the list, and the card is all it does", async () => {
    const attached: unknown[] = [];
    connectHub({ attach: (_id, patch) => { attached.push(patch); return true; }, handOff: () => false });
    const ctx = { author: "ai", turnId: "t1", services: {} } as unknown as ToolContext;
    await expect(callTool("offer_model_download", { projectId: "p", packId: "Systran/faster-whisper-medium", why: "听" }, ctx)).rejects.toThrow("不在");
    const r = await callTool("offer_model_download", { projectId: "p", packId: "test-model", why: "逐字听一遍" }, ctx);
    expect(attached).toMatchObject([{ download: { packId: "test-model", purpose: "逐字听一遍" } }]);
    expect(r).toMatchObject({ shown: true });
    expect((await pack())?.download).toBeNull();
    // no conversation to show it in
    connectHub({ attach: () => false, handOff: () => false });
    await expect(callTool("offer_model_download", { projectId: "p", packId: "test-model", why: "听" }, ctx)).resolves.toMatchObject({ shown: false });
  });

  it("tells the AI to ask first, in 开放 and in 一镜到底 too", () => {
    expect(AGENT_INSTRUCTIONS).toContain("不能自己下载模型");
    expect(AGENT_INSTRUCTIONS).toContain("relisten");
    expect(AGENT_INSTRUCTIONS).toContain("offer_model_download");
    expect(AGENT_INSTRUCTIONS).toContain("一镜到底也一样");
    expect(turnRules({ access: "open" })).toContain("模型和大依赖");
  });

  const join2 = () => `${PACKS_DIR}/test-model/model.bin`;
});

describe("a long step says what it is doing", () => {
  const at = "2026-11-07T10:00:00.000Z";
  const started = Date.parse(at);

  it("stays quiet at first, then gives the time and the command", () => {
    const tool = { at, summary: "python dl.py" };
    expect(stepNote(tool, started + 20_000)).toBeNull();
    expect(stepNote(tool, started + 192_000)).toBe("这一步已用 3 分 12 秒：python dl.py");
    expect(stepNote({ at }, started + 40_000)).toBe("这一步已用 40 秒");
    // a turn from before steps had a start time, or none running
    expect(stepNote({ summary: "x" }, started)).toBeNull();
    expect(stepNote(undefined, started)).toBeNull();
  });
});

describe("the chat card", () => {
  const offer = { packId: "m", name: "Whisper medium 语音识别", size: 1_500_000_000, purpose: "逐字听一遍，找准切点", seconds: 1620 };

  it("writes the model, its size and what it is for; the time only when it was measured", () => {
    expect(offerRows(offer)).toEqual([["模型", "Whisper medium 语音识别"], ["大小", "1.5 GB"], ["时间", "按现在的网速约 27 分钟"], ["用途", "逐字听一遍，找准切点"]]);
    const { seconds: _, ...unmeasured } = offer;
    expect(offerRows(unmeasured).map((r) => r[0])).toEqual(["模型", "大小", "用途"]);
  });

  it("reads sizes and waits the way people say them", () => {
    expect([262_000_000, 1_500_000_000].map(sizeText)).toEqual(["262 MB", "1.5 GB"]);
    expect([30, 90, 1620].map(waitText)).toEqual(["按现在的网速不到 1 分钟", "按现在的网速约 2 分钟", "按现在的网速约 27 分钟"]);
  });

  it("knows where it stands", () => {
    const p = { installed: false, download: null };
    expect(downloadStage(p, undefined)).toBe("ask");
    expect(downloadStage(p, "不下载，用现有的")).toBe("declined");
    expect(downloadStage({ installed: false, download: { status: "downloading" as const } }, undefined)).toBe("running");
    expect(downloadStage({ installed: false, download: { status: "verifying" as const } }, undefined)).toBe("running");
    expect(downloadStage({ installed: false, download: { status: "error" as const } }, undefined)).toBe("failed");
    expect(downloadStage({ installed: true, download: null }, undefined)).toBe("done");
    // the list has not been read yet: nothing to offer
    expect(downloadStage(null, undefined)).toBe("loading");
  });
});
