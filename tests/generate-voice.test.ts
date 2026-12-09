import { vi } from "vitest";
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-generate-voice-test-${process.pid}`;
  process.env.AICUT_PLATFORM_KEY = "fcwj_test_0123456789abcdef";
  process.env.AICUT_POLL_MS = "20";
});

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync } from "node:fs";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isVoiceItem, type GenPlan } from "../src/core/generate/plan.ts";
import { createApp } from "../src/server/app.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { grantAllowance, stopAllowance } from "../src/server/generate/allowance.ts";
import { useTake } from "../src/server/generate/approve.ts";
import { centerFor, type GenerationHub } from "../src/server/generate/center.ts";
import { NeedsCard, registerVoiceKind, voiceHooks, type VoiceAsk, type VoiceQuote } from "../src/server/generate/kinds.ts";
import { rerollItem } from "../src/server/generate/reroll.ts";
import { resumeAll } from "../src/server/generate/runner.ts";
import { quoteCredits, readOrCard, voiceCardFor, voiceItem, type VoiceCardAnswer } from "../src/server/generate/voice-card.ts";
import { voiceoverGroups } from "../src/server/generate/voiceovers.ts";
import { FFMPEG } from "../src/server/media.ts";
import { registerPlatformRoutes } from "../src/server/platform.ts";
import { run } from "../src/server/process.ts";
import { Jobs, Services, writeSettings } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import type { ToolContext } from "../src/server/tools.ts";
import { readUsage, recordUsage } from "../src/server/usage.ts";
import { setWindowSecret, WINDOW_HEADER } from "../src/server/window-gate.ts";

vi.setConfig({ testTimeout: 30_000 });

/**
 * 配音确认卡：花钱的声音由 AI 调用时只出卡，窗口里点了才读，读好放在卡上写的
 * 位置并记账；免费的声音、读过的句子、窗口里的点击照旧直接读。声音用替身（不调任何配音服务，不花钱）。
 */

const PAID = "clone:lin";
const FREE = "Tingting";
/**
 * The stand-in voice: 我的声音 at 1 分 a character, the Mac's free. A line read once is cached in a file of its own; the
 * quote says 「读过」 when the stand-in remembers reading it, and names that file. `synthesized` is every paid read.
 */
const readBefore = new Set<string>();
const reads: VoiceAsk[] = [];
const synthesized: VoiceAsk[] = [];
/** projects whose interrupted paid reads the stand-in was asked to settle, with how many lines it had read by then */
const recovered: Array<{ projectId: string; reads: number }> = [];
const lineKey = (a: Pick<VoiceAsk, "voice" | "text">) => `${a.voice ?? PAID}|${a.text}`;
const priceOf = (text: string) => Math.round([...text].length) / 100;
const cacheFile = (a: Pick<VoiceAsk, "voice" | "text">) => join(DATA_ROOT, "voice-cache", `${Buffer.from(lineKey(a)).toString("hex").slice(0, 40)}.wav`);
let WAV = "";

registerVoiceKind({
  quote: async (_services, ask): Promise<VoiceQuote> => {
    const paid = ask.voice !== FREE;
    return { paid, cached: readBefore.has(lineKey(ask)), file: cacheFile(ask), voiceId: ask.voice ?? PAID, voiceName: paid ? "我的声音（MiniMax）" : "婷婷", ...(paid ? { yuan: priceOf(ask.text) } : {}), seconds: 2 };
  },
  read: async (services, ask, meta) => {
    // allowed without a card because it was read before: only from that file (as voice.ts fromCache does)
    if (meta.use?.file && !existsSync(meta.use.file)) throw new NeedsCard("缓存不在了");
    reads.push(ask);
    const paid = !meta.use?.file && (meta.use?.voiceId ?? ask.voice) !== FREE;
    if (paid) synthesized.push(ask);
    // the id it was told to use (a confirmed card's line, as audio-gen.ts does), or one of its own
    const id = meta.assetId ?? `ast_vo_test${reads.length}`;
    // a file of its own per read (an asset is known by its file)
    const file = join(DATA_ROOT, "reads", `${id}.wav`);
    await mkdir(join(DATA_ROOT, "reads"), { recursive: true });
    await copyFile(WAV, file);
    await services.store.edit(ask.projectId, [
      { type: "addAssets", assets: [{ id, kind: "audio", name: `配音：${ask.text}.wav`, path: file, duration: 2_000_000, hasAudio: true, role: "voice", tags: [] }] },
      { type: "addClip", trackKind: "voice", clip: { assetId: id, start: Math.round(ask.start * 1e6), duration: 2_000_000, volume: 1 } },
    ], { author: meta.author, label: `AI 配音：${ask.label ?? ask.text}`, turnId: meta.turnId });
    if (paid) {
      readBefore.add(lineKey(ask));
      await mkdir(join(DATA_ROOT, "voice-cache"), { recursive: true });
      await copyFile(WAV, cacheFile(ask));
    }
    const yuan = paid ? priceOf(ask.text) : 0;
    // as create_voiceover does: the paid line goes in the project's ledger with its asset and turn
    if (yuan) await recordUsage(services.store.projectDir(ask.projectId), { kind: "voice", source: "minimax", yuan, voiceName: "我的声音", ref: `asset:${id}`, label: ask.label ?? ask.text, ...(meta.turnId ? { turnId: meta.turnId } : {}) });
    return { assetId: id, seconds: 2, yuan };
  },
  recover: async (_services, projectId) => { recovered.push({ projectId, reads: reads.length }); return 0; },
});

let server: Server;
const hub: GenerationHub = { attach: () => true, history: async () => ({ id: "chat_a" }) };
let services: Services;
let app: ReturnType<typeof createApp>;
const WINDOW = "w".repeat(64);

beforeAll(async () => {
  await mkdir(join(DATA_ROOT, "fixtures"), { recursive: true });
  WAV = join(DATA_ROOT, "fixtures", "line.wav");
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "2", WAV]);
  // a stand-in platform that only lists models: reading goes through the stand-in voice, nothing is paid
  server = createServer((_req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ choice: true, defaults: {}, models: [], data: [] })); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  await writeSettings({ platformUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, generationMaxPerCall: 200, generationMaxPerDay: 100_000 });
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  app = createApp(services, (a) => { registerPlatformRoutes(a, services, hub); });
  setWindowSecret(WINDOW);
});

afterAll(async () => {
  server.close();
  await rm(DATA_ROOT, { recursive: true, force: true });
});

const ai = (turnId: string): ToolContext => ({ author: "claude", turnId, services, surface: "app" });
type Read = { assetId: string; seconds: number };
/** create_voiceover's way through: read now (as the gate allows) or a card */
const gate = (ctx: ToolContext, a: VoiceAsk): Promise<Read | VoiceCardAnswer> =>
  readOrCard(ctx, a, (use) => voiceHooks()!.read(services, a, { author: ctx.author, ...(ctx.turnId ? { turnId: ctx.turnId } : {}), ...(use ? { use } : {}) }));
const isCard = (r: Read | VoiceCardAnswer): r is VoiceCardAnswer => "card" in r;
const approveFrom = (where: "window" | "elsewhere", pid: string, plan: GenPlan) =>
  app.request(`/api/generation/${pid}/plans/${plan.id}/approve`, {
    method: "POST",
    headers: { host: "127.0.0.1", "content-type": "application/json", "x-aicut-client": "1", ...(where === "window" ? { [WINDOW_HEADER]: WINDOW } : {}) },
    body: JSON.stringify({ items: plan.items.map((i) => ({ id: i.id, credits: i.credits })), expectTotal: plan.items.reduce((s, i) => s + (i.credits ?? 0), 0) }),
  });
const until = async (ok: () => Promise<boolean>, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!(await ok())) { if (Date.now() > end) throw new Error("等太久了"); await new Promise((r) => setTimeout(r, 20)); }
};
const ask = (projectId: string, text: string, start: number, voice?: string): VoiceAsk => ({ projectId, text, start, ...(voice ? { voice } : {}) });

describe("配音确认卡：花钱的声音先出卡", () => {
  it("AI 用花钱的声音配音只出一张等确认的卡，一句也不读；同一轮的几句在同一张卡上", async () => {
    const p = await services.store.create("出卡");
    const first = await gate(ai("turn_card"), ask(p.id, "为什么天空是蓝的", 0));
    const second = await gate(ai("turn_card"), ask(p.id, "阳光是七种颜色混在一起", 3));
    if (!isCard(first) || !isCard(second)) throw new Error("应该出卡");
    expect(second.planId).toBe(first.planId);
    expect(reads.filter((a) => a.projectId === p.id)).toHaveLength(0);
    const plan = await centerFor(services).get(p.id, first.planId);
    expect(plan.items.map((i) => [i.kind, i.status, i.voice?.start, i.voice?.text])).toEqual([["voice", "pending", 0, "为什么天空是蓝的"], ["voice", "pending", 3, "阳光是七种颜色混在一起"]]);
    // 我的声音 is paid in 元: the card counts 1 元 = 10 积分, and keeps the 元 to show; lines added in the turn say how many
    expect(plan.items[0]!.voice?.yuan).toBe(0.08);
    expect(plan.items[0]!.credits).toBe(0.8);
    expect(plan.title).toBe("配音：2 句");
    expect(second.next).toMatch(/不要说已经配好/);
    expect((await services.store.get(p.id)).tracks.flatMap((t) => t.clips)).toHaveLength(0);
  });

  it("窗口外点确认被拒，卡还在等，一句也不读", async () => {
    const p = await services.store.create("窗口外");
    const card = await gate(ai("turn_out"), ask(p.id, "窗口外不能确认", 1));
    if (!isCard(card)) throw new Error("应该出卡");
    const plan = await centerFor(services).get(p.id, card.planId);
    const r = await approveFrom("elsewhere", p.id, plan);
    expect(r.status).toBe(403);
    expect((await r.json()) as { code: string }).toMatchObject({ code: "window_only" });
    expect((await centerFor(services).get(p.id, plan.id)).items[0]!.status).toBe("pending");
    expect(reads.filter((a) => a.projectId === p.id)).toHaveLength(0);
  });

  it("窗口里确认后读出来，放在卡上写的位置，记进账本；坞站只列这张卡，不再另列一行配音", async () => {
    const p = await services.store.create("确认");
    const card = await gate(ai("turn_ok"), ask(p.id, "确认后才配这一句", 7.5));
    if (!isCard(card)) throw new Error("应该出卡");
    const plan = await centerFor(services).get(p.id, card.planId);
    const r = await approveFrom("window", p.id, plan);
    expect(r.status).toBe(200);
    await until(async () => (await centerFor(services).get(p.id, plan.id)).items[0]!.results[0]?.status === "done");
    const take = (await centerFor(services).get(p.id, plan.id)).items[0]!.results[0]!;
    expect(reads.filter((a) => a.projectId === p.id).map((a) => [a.text, a.start, a.label])).toEqual([["确认后才配这一句", 7.5, "确认后才配这一句"]]);
    const clip = (await services.store.get(p.id)).tracks.find((t) => t.kind === "voice")?.clips.find((c) => c.assetId === take.assetId);
    expect(clip?.start).toBe(7_500_000);
    const ledger = (await readUsage(services.store.projectDir(p.id))).filter((e) => e.kind === "voice");
    expect(ledger).toEqual([expect.objectContaining({ ref: `asset:${take.assetId}`, yuan: 0.08, turnId: "turn_ok" })]);
    expect(take.billed).toBe(0.8);
    expect(await voiceoverGroups(centerFor(services), p.id)).toEqual([]);
  });

  it("放上配音轨、记了账、还没标完成时进程退出：重启后不再读，也不在同一位置再放一条（task-runner.md 十 V2）", async () => {
    const p = await services.store.create("配音中途退出");
    const card = await gate(ai("turn_restart"), ask(p.id, "重启以后只有这一句", 4));
    if (!isCard(card)) throw new Error("应该出卡");
    const plan = await centerFor(services).get(p.id, card.planId);
    expect((await approveFrom("window", p.id, plan)).status).toBe(200);
    await until(async () => (await centerFor(services).get(p.id, plan.id)).items[0]!.results[0]?.status === "done");
    const first = (await centerFor(services).get(p.id, plan.id)).items[0]!.results[0]!;
    // the process stopped after the line was placed and its cost written, before the card said 完成
    await centerFor(services).update(p.id, plan.id, (pl) => { Object.assign(pl.items[0]!.results[0]!, { status: "running", assetId: undefined, billed: undefined, doneAt: undefined }); });
    const before = reads.length;
    const restarted = new Services(services.store, new Jobs());
    await resumeAll(centerFor(restarted));
    await until(async () => (await centerFor(restarted).get(p.id, plan.id)).items[0]!.results[0]?.status === "done");
    expect(reads.length).toBe(before);
    expect((await services.store.get(p.id)).tracks.filter((t) => t.kind === "voice").flatMap((t) => t.clips).filter((c) => c.start === 4_000_000)).toHaveLength(1);
    expect((await centerFor(restarted).get(p.id, plan.id)).items[0]!.results[0]).toMatchObject({ assetId: first.assetId, billed: first.billed });
    expect((await readUsage(services.store.projectDir(p.id))).filter((e) => e.kind === "voice")).toHaveLength(1);
  });

  it("重启时先让配音那边把上次读到一半的记进账本，再接着读这个项目的句子（task-runner.md 十 V1）", async () => {
    const p = await services.store.create("重启先记账");
    const card = await gate(ai("turn_recover"), ask(p.id, "重启后先记账再读", 6));
    if (!isCard(card)) throw new Error("应该出卡");
    const plan = await centerFor(services).get(p.id, card.planId);
    // confirmed, and the server stopped before the line was read
    await centerFor(services).update(p.id, plan.id, (pl) => { pl.items[0]!.status = "approved"; pl.items[0]!.results.push({ id: "gtk_recover001", n: 1, status: "approved", credits: pl.items[0]!.credits!, at: new Date().toISOString() }); });
    const before = reads.length;
    const restarted = new Services(services.store, new Jobs());
    await resumeAll(centerFor(restarted));
    await until(async () => (await centerFor(restarted).get(p.id, plan.id)).items[0]!.results[0]?.status === "done");
    expect(recovered.find((r) => r.projectId === p.id)).toEqual({ projectId: p.id, reads: before });
    expect(reads.length).toBe(before + 1);
  });

  it("免费的声音不出卡，用报价时认定的那个声音读；窗口里的点击就是确认，也不出卡", async () => {
    const p = await services.store.create("免费");
    const free = await gate(ai("turn_free"), ask(p.id, "Mac 的声音不要钱", 0, FREE));
    const clicked = await gate({ ...ai("turn_win"), author: "user", window: true }, ask(p.id, "在窗口里点的配音", 0));
    expect(isCard(free) || isCard(clicked)).toBe(false);
    expect(synthesized.filter((a) => a.projectId === p.id).map((a) => a.text)).toEqual(["在窗口里点的配音"]);
    expect(await centerFor(services).list(p.id)).toEqual([]);
  });

  it("读过的句子不收费：估价是 0，只从那个缓存文件读，不出卡", async () => {
    const p = await services.store.create("读过");
    const q: VoiceQuote = { paid: true, cached: true, voiceName: "我的声音（MiniMax）", yuan: 0.06 };
    expect(quoteCredits(q)).toBe(0);
    const item = await voiceItem(centerFor(services), ask(p.id, "这句之前读过", 0), q);
    expect(item.credits).toBe(0);
    expect(item.voice?.cached).toBe(true);
    // read once in the window (paid there), then the AI asks for the same line: from the cache, no card, no second payment
    await gate({ ...ai("turn_first"), author: "user", window: true }, ask(p.id, "这句之前读过", 0));
    const paidBefore = synthesized.length;
    const again = await gate(ai("turn_cached"), ask(p.id, "这句之前读过", 3));
    expect(isCard(again)).toBe(false);
    expect(synthesized.length).toBe(paidBefore);
    expect(await centerFor(services).list(p.id)).toEqual([]);
  });

  it("说是读过、缓存文件却不在：不发生任何付费读，出卡", async () => {
    const p = await services.store.create("缓存丢了");
    // the stand-in remembers reading it, but the file is not there
    readBefore.add(lineKey({ text: "缓存已经被清掉的一句" }));
    expect(existsSync(cacheFile({ text: "缓存已经被清掉的一句" }))).toBe(false);
    const paidBefore = synthesized.length;
    const r = await gate(ai("turn_lost"), ask(p.id, "缓存已经被清掉的一句", 4));
    if (!isCard(r)) throw new Error("应该出卡");
    expect(synthesized.length).toBe(paidBefore);
    expect(reads.filter((a) => a.projectId === p.id)).toHaveLength(0);
    expect((await readUsage(services.store.projectDir(p.id))).filter((e) => e.kind === "voice")).toEqual([]);
    // priced as a new read, not as 「读过」
    const plan = await centerFor(services).get(p.id, r.planId);
    expect(plan.items[0]!.voice?.cached).toBeUndefined();
    expect(plan.items[0]!.credits).toBe(1);
  });

  it("过渡时的老门（voiceCardFor）对读过的句子也出卡，不交给调用方直接读", async () => {
    const p = await services.store.create("老门");
    readBefore.add(lineKey({ text: "老门里读过的一句" }));
    const r = await voiceCardFor(ai("turn_old"), ask(p.id, "老门里读过的一句", 0));
    expect(r?.card).toBe(true);
    expect(await voiceCardFor(ai("turn_old_free"), ask(p.id, "Mac 的声音", 0, FREE))).toBeNull();
  });

  it("这段对话的自动确认额度对配音同样有效：额度内直接确认并读", async () => {
    const p = await services.store.create("额度");
    grantAllowance(p.id, 5, "chat_a");
    try {
      const card = await gate(ai("turn_auto"), ask(p.id, "额度内自动确认", 2));
      if (!isCard(card)) throw new Error("应该出卡");
      expect(card.auto).toBe(true);
      await until(async () => reads.some((a) => a.projectId === p.id));
      expect(card.next).toMatch(/wait_generation/);
    } finally {
      stopAllowance(p.id);
    }
  });

  it("配音只有一条：不能再来一版，也不能换版", async () => {
    const p = await services.store.create("一条");
    const card = await gate(ai("turn_one"), ask(p.id, "只有一条", 0));
    if (!isCard(card)) throw new Error("应该出卡");
    const plan = await centerFor(services).get(p.id, card.planId);
    const item = plan.items.find(isVoiceItem)!;
    await expect(rerollItem(centerFor(services), p.id, item.id, { mode: "again", takes: 1 })).rejects.toThrow(/不能再来一版/);
    await approveFrom("window", p.id, plan);
    await until(async () => (await centerFor(services).get(p.id, plan.id)).items[0]!.results[0]?.status === "done");
    const takeId = (await centerFor(services).get(p.id, plan.id)).items[0]!.results[0]!.id;
    await expect(useTake(centerFor(services), p.id, takeId, { author: "user" })).rejects.toThrow(/没有别的版本/);
  });
});
