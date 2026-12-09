import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

// 数据放临时目录，不碰默认数据目录
const env = vi.hoisted(() => {
  const before = process.env.AICUT_HOME;
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-vibe-shot-test-${process.pid}`;
  return { before };
});

import { musicGrid, type MusicSpec } from "../src/core/motion/music.ts";
import { styleFromTheme } from "../src/core/motion/style.ts";
import { motionTheme } from "../src/core/motion/themes.ts";
import { REPO_ROOT } from "../src/server/config.ts";
import type { writePage } from "../src/server/motion/craft-ai.ts";
import type { VibeDirection, VibeShot } from "../src/server/motion/film-ai.ts";
import { shotBars } from "../src/server/motion/film3.ts";
import { stopMotionRenderers } from "../src/server/motion/renderer.ts";
import { MOTION_DIR, shotReviewOf } from "../src/server/motion/shot.ts";
import { draftKey, renderVibeShot, renderVibeStill, type CraftStage, type VibeDraft } from "../src/server/motion/vibe-shot.ts";
import type { Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { StalledError } from "../src/server/structured.ts";

const home = join(process.env.AICUT_HOME!);
const ELECTRON = join(REPO_ROOT, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
const suite = existsSync(ELECTRON) && process.env.AICUT_SKIP_ELECTRON !== "1" ? describe : describe.skip;

afterAll(async () => {
  // 先停下、等渲染进程都退出再删临时 AICUT_HOME：测试超时时它们可能还在启动，删早了会读不到任务文件
  await stopMotionRenderers();
  await rm(home, { recursive: true, force: true });
  if (env.before === undefined) delete process.env.AICUT_HOME;
  else process.env.AICUT_HOME = env.before;
});

const music: MusicSpec = { bpm: 120, root: "D", scale: "minor", progression: [1, 6, 3, 7], palette: "pulse", seed: 3 };
const direction = { name: "测试方向", oneLine: "一块方块在台面上下落", beats: "落下 → 弹起", aspect: "9:16", style: styleFromTheme(motionTheme("paper")), music, mood: "轻快", protagonist: "一块方块", emotion: "好奇 → 明白", firstTwoSeconds: "方块悬着", why: "测试" } as unknown as VibeDirection;
const shot = (k: number): VibeShot => ({ role: "铺垫", lines: ["落下"], narration: `第${k}镜方块落下`, picture: `第 ${k} 镜：方块落下`, beats: [{ action: "方块落下", line: "落下", new: "落下" }, { action: "方块弹起", line: "", new: "弹起" }], energy: 0.5 });

describe("示意图的页面只按画面认", () => {
  it("旁白、前后镜变了还是同一页；画面说明、画面字、节拍、尺寸、风格、字幕画不画变了才换", () => {
    const style = styleFromTheme(motionTheme("paper"));
    const script = [shot(1), shot(2), shot(3)];
    const base = { script, index: 1, size: { width: 540, height: 960 }, captions: false };
    const k = draftKey(base, style);
    const with_ = (i: number, patch: Partial<VibeShot>) => ({ ...base, script: script.map((v, j) => (j === i ? { ...v, ...patch } : v)) });
    expect(draftKey(with_(1, { narration: "另一句旁白" }), style)).toBe(k);
    expect(draftKey(with_(0, { picture: "上一镜换了" }), style)).toBe(k);
    expect(draftKey(with_(2, { picture: "下一镜换了" }), style)).toBe(k);
    expect(draftKey(with_(1, { picture: "这一镜换了" }), style)).not.toBe(k);
    expect(draftKey(with_(1, { lines: ["新的字"] }), style)).not.toBe(k);
    expect(draftKey(with_(1, { beats: [{ action: "换了动作", line: "落下", new: "x" }] }), style)).not.toBe(k);
    expect(draftKey({ ...base, size: { width: 960, height: 540 } }, style)).not.toBe(k);
    expect(draftKey({ ...base, captions: true }, style)).not.toBe(k);
    expect(draftKey(base, styleFromTheme(motionTheme("night")))).not.toBe(k);
  });
});

suite("renderVibeShot（分镜台按镜出讲解片）", () => {
  it("按讲解片的规矩做一镜：放进项目素材，长度是整小节，交回这一镜的音效（页面报的事件在那一帧、换镜补呼啸）", { timeout: 180_000 }, async () => {
    expect(MOTION_DIR.startsWith(home)).toBe(true);
    const store = new ProjectStore(join(home, "projects"));
    const p = await store.create("讲解片测试", { width: 540, height: 960 });
    const services = { store } as unknown as Services;
    const script = [shot(1), shot(2), shot(3)];
    const grid = musicGrid(music, 1);
    const bars = shotBars(script[1]!, 1.5, grid);
    const chars = [...script[1]!.narration].map((_, k) => ({ start: k * 0.2, end: k * 0.2 + 0.2 }));
    const briefs: string[] = [];
    const writer: typeof writePage = async (b) => {
      briefs.push(`${b.index}|${b.music?.bpm}|${b.beats?.length}|${b.caption.top}`);
      return {
        html: `<html><head><style>body{background:var(--bg)}#b{position:absolute;left:220px;width:100px;height:100px;background:var(--main)}</style></head><body><div id="b"></div><script>
window.render = (t) => { document.getElementById("b").style.top = (120 + motion.progress(t, 0, 0.5, "cubic-bezier(0.5, 0, 1, 1)") * 500) + "px"; };
window.soundEvents = [{ at: 0.5, sound: "thud", event: "方块落地" }];
</script></body></html>`,
        note: "方块落下",
      };
    };
    const x = { projectId: p.id, storyboardId: "sb1", shotId: "s2", topic: "测试", oneThing: { core: "c", takeaway: "t", example: "e" }, direction, script, index: 1, bars, grid, size: { width: 540, height: 960 }, fps: 10, voice: { chars, offset: 0.25 } };
    const out = await renderVibeShot(services, { ...x, writer, reviewer: false });

    // 写页面拿到的是讲解片的说明：第 2 镜、音乐拍子、节拍；字幕不画进画面，但字幕带照样留空
    expect(briefs[0]).toMatch(/^2\|120\|2\|\d+/);
    expect(Number(briefs[0]!.split("|")[3])).toBeLessThan(960);
    expect(out.result.seconds).toBeCloseTo(bars * grid.bar);
    expect(out.hook).toBeUndefined(); // 只有第一镜过开头检查
    const asset = (await store.get(p.id)).assets.find((a) => a.id === out.result.assetId)!;
    expect(asset).toMatchObject({ kind: "video", width: 540, height: 960, hasAudio: false });
    expect(asset.tags).toContain("shot:sb1/s2");
    expect(existsSync(asset.path)).toBe(true);
    expect(out.sfx).toContainEqual(expect.objectContaining({ id: "thud", at: 0.5, exact: true }));
    expect(out.sfx).toContainEqual(expect.objectContaining({ id: "whoosh", at: 0 }));
    // 普通页面：渲染器一次也没等，motion-log 里照样有一行合计（0 次），交回的结果里没有这一项
    expect(out.unpainted).toBeUndefined();
    const totals = (await readFile(join(store.projectDir(p.id), "motion-log.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { step: string; waited?: number; kept?: number }).filter((l) => l.step === "渲染合计");
    expect(totals).toEqual([expect.objectContaining({ waited: 0, kept: 0 })]);
    // 做法留着：按新长度重渲时能拿回页面和风格
    expect((await shotReviewOf(asset))?.plan?.html).toContain("soundEvents");
    const source = JSON.parse(await readFile(join(asset.path, "..", "source.json"), "utf8")) as { sfx: unknown[] };
    expect(source.sfx.length).toBe(out.sfx.length);

    // 同样的输入走缓存：不再写页面
    const written = briefs.length;
    await renderVibeShot(services, { ...x, writer, reviewer: false });
    expect(briefs.length).toBe(written);

    // 只是长度变了：沿用上一版的页面，不让 AI 重写；长度正好是新的小节数
    const longer = bars + 1;
    const again = await renderVibeShot(services, { ...x, bars: longer, previous: { assetId: out.result.assetId }, writer, reviewer: false });
    expect(briefs.length).toBe(written);
    expect(again.result.seconds).toBeCloseTo(longer * grid.bar);
    expect(again.result.assetId).not.toBe(out.result.assetId);

    // 出错时写明是哪一镜、哪一步
    await expect(renderVibeShot(services, { ...x, index: 9, writer })).rejects.toThrow(/第 10 镜在「准备」这一步失败/);
  });

  it("画面只有字：改满轮数还是这样就不交出去；直接跳帧画不出来（从头播却有）：认出来，这一轮不复查，只修跳帧", { timeout: 300_000 }, async () => {
    const store = new ProjectStore(join(home, "projects"));
    const p = await store.create("空镜测试", { width: 540, height: 960 });
    const services = { store } as unknown as Services;
    const script = [shot(21), shot(22), shot(23)];
    const grid = musicGrid(music, 1);
    const bars = shotBars(script[1]!, 1.5, grid);
    const chars = [...script[1]!.narration].map((_, k) => ({ start: k * 0.2, end: k * 0.2 + 0.2 }));
    const x = { projectId: p.id, storyboardId: "sb3", shotId: "s2", topic: "测试", oneThing: { core: "c", takeaway: "t", example: "e" }, direction, script, index: 1, bars, grid, size: { width: 540, height: 960 }, fps: 10, voice: { chars, offset: 0.25 }, rounds: 1 };
    // 只有一行字：两轮都这样，报错，不放进项目
    const onlyText = `<html><body style="background:#16140f"><div style="position:absolute;left:40px;top:40px;font-size:48px;color:#eee">落下</div><script>window.render = () => {};</script></body></html>`;
    await expect(renderVibeShot(services, { ...x, writer: async () => ({ html: onlyText, note: "只有字" }), reviewer: false })).rejects.toThrow(/画面只有字，没有画出主体/);
    expect((await store.get(p.id)).assets.filter((a) => a.tags.includes("shot:sb3/s2"))).toHaveLength(0);

    // 方块要从头一帧帧播下来才出现（第 4 次 render 以后）：直接跳到某一帧时只有字
    const stateful = `<html><body style="background:#16140f"><div style="position:absolute;left:40px;top:40px;font-size:48px;color:#eee">落下</div><div id="b" style="position:absolute;left:150px;top:300px;width:240px;height:240px;background:#d8a040;opacity:0"></div><script>
let calls = 0;
window.render = (t) => { calls += 1; document.getElementById("b").style.opacity = calls > 3 ? "1" : "0"; document.getElementById("b").style.top = (300 + t * 20) + "px"; };
</script></body></html>`;
    const reviewed: string[] = [];
    const asked: string[][] = [];
    const out = await renderVibeShot(services, {
      ...x, shotId: "s3", force: true,
      writer: async (_b, o) => { asked.push(o?.problems ?? []); return { html: stateful, note: "要从头播" }; },
      reviewer: async (input) => { reviewed.push(input.sheet); return { sees: "看到了", issues: [] }; },
    });
    // 认出来了，但不交回去改（多半是渲染环境），复查照常做、看的是从头播时截的画面
    expect(asked.flat().join("")).not.toContain("画面除了字是空的");
    expect(reviewed.length).toBeGreaterThan(0);
    // 留给用户的那句不怪页面：从头播是正常的，成片不受影响
    const said = out.result.review?.findings.find((f) => f.what.includes("小样没画出来"))?.what ?? "";
    expect(said).toContain("从头播是正常的，成片不受影响");
    expect(said).not.toMatch(/render|页面/);

    // 复查看出除了字什么都没画（canvas 上的字量不出来时靠这一条）：算硬伤，改满轮数还这样就不交出去
    const box = stateful.replace("calls > 3", "true");
    await expect(renderVibeShot(services, { ...x, shotId: "s4", force: true, writer: async () => ({ html: box, note: "x" }), reviewer: async () => ({ sees: "只有字", issues: [], blank: true }) })).rejects.toThrow(/画面只有字/);
  });

  it("渲染器等过几次重绘记得下来：每轮的 rounds.json、项目的 motion-log.jsonl、交回的结果里都有", { timeout: 180_000 }, async () => {
    const store = new ProjectStore(join(home, "projects"));
    const p = await store.create("等重绘测试", { width: 540, height: 960 });
    const services = { store } as unknown as Services;
    const script = [shot(31), shot(32), shot(33)];
    const grid = musicGrid(music, 1);
    const bars = shotBars(script[1]!, 1.5, grid);
    const chars = [...script[1]!.narration].map((_, k) => ({ start: k * 0.2, end: k * 0.2 + 0.2 }));
    const x = { projectId: p.id, storyboardId: "sb4", shotId: "s2", topic: "测试", oneThing: { core: "c", takeaway: "t", example: "e" }, direction, script, index: 1, bars, grid, size: { width: 540, height: 960 }, fps: 10, voice: { chars, offset: 0.25 }, rounds: 1 };
    // 新开的窗口跳到某一帧以后 300 毫秒（真实时间）才画出来：一整块纯黑先盖着，就像机器忙时图块还没画好
    const late = `<html><head><style>body{background:var(--bg)}#b{position:absolute;left:150px;width:240px;height:240px;background:var(--main)}</style></head><body><div id="cover" style="position:absolute;inset:0;background:#000;z-index:10"></div><div id="b"></div><script>
window.render = (t) => { document.getElementById("b").style.top = (200 + t * 100) + "px"; if (!window.__late) window.__late = window.__motionNativeSetTimeout(() => document.getElementById("cover").remove(), 300); };
</script></body></html>`;
    const out = await renderVibeShot(services, { ...x, writer: async () => ({ html: late, note: "晚画" }), reviewer: false });
    // 只查记得对不对、几处对得上；等到了几次、等满了几次看机器忙不忙（负载 15–30 时等满过一次），不在这里断言
    expect((out.unpainted?.waited ?? 0) + (out.unpainted?.kept ?? 0)).toBeGreaterThan(0);
    const asset = (await store.get(p.id)).assets.find((a) => a.id === out.result.assetId)!;
    const rounds = JSON.parse(await readFile(join(asset.path, "..", "rounds.json"), "utf8")) as { rounds: Array<{ unpainted?: { waited: number; kept: number } }> };
    const first = rounds.rounds[0]!.unpainted;
    expect((first?.waited ?? 0) + (first?.kept ?? 0)).toBeGreaterThan(0);
    type Line = { step: string; shot?: number; when?: string; waited?: number; kept?: number };
    const log = (await readFile(join(store.projectDir(p.id), "motion-log.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as Line);
    expect(log.find((l) => l.step === "渲染等重绘" && l.when === "第 1 轮小样")).toMatchObject({ shot: 2 });
    const totals = log.filter((l) => l.step === "渲染合计");
    expect(totals).toHaveLength(1);
    expect(totals[0]).toMatchObject({ shot: 2, waited: out.unpainted!.waited, kept: out.unpainted!.kept });
    // 各次加起来就是合计
    const each = log.filter((l) => l.step === "渲染等重绘");
    expect(each.reduce((a, l) => a + (l.waited ?? 0), 0)).toBe(out.unpainted!.waited);
    expect(each.reduce((a, l) => a + (l.kept ?? 0), 0)).toBe(out.unpainted!.kept);
  });

  it("先出静态帧：写一次页面、渲一帧、放进项目；动画从这一页接着做，第一张没硬伤的小样先交，进度报第几轮在做什么", { timeout: 180_000 }, async () => {
    const store = new ProjectStore(join(home, "projects"));
    const p = await store.create("静态帧测试", { width: 540, height: 960 });
    const services = { store } as unknown as Services;
    const script = [shot(11), shot(12), shot(13)];
    const grid = musicGrid(music, 1);
    const bars = shotBars(script[1]!, 1.5, grid);
    const page = `<html><body><div id="b" style="position:absolute;left:220px;top:300px;width:100px;height:100px;background:var(--main)"></div><script>
window.render = (t) => { document.getElementById("b").style.top = (300 + t * 40) + "px"; };
</script></body></html>`;
    const briefs: string[] = [];
    const efforts: unknown[] = [];
    const writer: typeof writePage = async (b, o) => { briefs.push(o?.problems ? "改" : "写"); efforts.push(o?.effort); return { html: page, note: "方块" }; };
    const x = { projectId: p.id, storyboardId: "sb2", shotId: "s2", topic: "测试", oneThing: { core: "c", takeaway: "t", example: "e" }, direction, script, index: 1, bars, grid, size: { width: 540, height: 960 }, fps: 10 };
    const still = await renderVibeStill(services, { ...x, writer });
    expect(still.problems).toEqual([]);
    expect(briefs).toEqual(["写"]);
    expect(efforts).toEqual(["low"]); // 示意图默认低思考
    const img = (await store.get(p.id)).assets.find((a) => a.id === still.assetId)!;
    expect(img).toMatchObject({ kind: "image", width: 540, height: 960 });
    expect(img.tags).toEqual(expect.arrayContaining(["示意图", "shot:sb2/s2"]));
    expect(img.tags.join() + img.name).not.toContain("草稿"); // 界面上统一叫示意图
    expect(existsSync(still.image!)).toBe(true);
    expect(still.at).toBeGreaterThan(0);
    expect(still.at).toBeLessThan(still.seconds);
    expect(await readFile(still.page!, "utf8")).toContain("window.render"); // 能接着做动画的代码
    // 再要一次：沿用，不调 AI
    expect((await renderVibeStill(services, { ...x, writer })).reused).toBe(true);
    expect(briefs).toEqual(["写"]);
    // 只改了旁白、前后镜：还是这一张（分镜那边这时不重出示意图），不调 AI
    const retold = script.map((v, k) => (k === 1 ? { ...v, narration: "旁白换了一句" } : { ...v, picture: `${v.picture}（改过）` }));
    expect((await renderVibeStill(services, { ...x, script: retold, writer })).reused).toBe(true);
    expect(briefs).toEqual(["写"]);
    // 每一步都当场记了下来
    const steps = (await readFile(join(still.page!, "..", "log.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { step: string; ms: number });
    expect(steps.map((l) => l.step)).toEqual(["开始", "写页面", "写好页面", "渲好一帧", "交图", "沿用", "沿用"]);

    // 做动画：有草稿就不再写第一版；第一张小样没有硬伤，先交一张图；进度带着第几轮、做什么
    const drafts: VibeDraft[] = [];
    const stages: CraftStage[] = [];
    const chars = [...script[1]!.narration].map((_, k) => ({ start: k * 0.2, end: k * 0.2 + 0.2 }));
    const out = await renderVibeShot(services, { ...x, voice: { chars, offset: 0.25 }, writer, reviewer: false, onDraft: (d) => { drafts.push(d); }, onProgress: (_p, _m, st) => { if (st) stages.push(st); } });
    expect(briefs.filter((b) => b === "写")).toHaveLength(1); // 第一版只在静态帧写过一次（量出来的问题照常改）
    expect(briefs.filter((b) => b === "改").length).toBeLessThanOrEqual(2);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.round).toBe(1);
    expect((await store.get(p.id)).assets.find((a) => a.id === drafts[0]!.assetId)?.tags).toContain("示意图");
    expect(stages.map((st) => st.step)).toContain("sample");
    expect(stages.map((st) => st.step)).toContain("render");
    expect(stages.every((st) => st.of === 3 && st.round >= 1 && st.round <= st.of)).toBe(true); // 最多改 2 轮：3 次小样
    expect(out.result.assetId).toBeTruthy();

    // 字出了画面：带着问题改一次，还在就不交图（分镜卡留文字）
    const off = `<html><body><div style="position:absolute;left:-200px;top:200px;font-size:60px;white-space:nowrap">出画的一行字</div><script>window.render = () => {};</script></body></html>`;
    const tries: string[] = [];
    const bad: typeof writePage = async (b, o) => { tries.push(o?.problems ? `改:${o.problems.join("|")}` : "写"); return { html: off, note: "出画" }; };
    const r = await renderVibeStill(services, { ...x, shotId: "s3", index: 2, bars: shotBars(script[2]!, 1.5, grid), writer: bad });
    expect(tries[0]).toBe("写");
    expect(tries[1]).toMatch(/^改:.*出画的一行字.*出了画面/);
    expect(r.assetId).toBeUndefined();
    expect(r.problems.join("")).toContain("出了画面");
    expect(r.reason).toBe("有字出了画面"); // 卡上写「示意图没放：有字出了画面」，一句短话

    // 页面报错（sonnet 那次的 SyntaxError，渲出来是一张白图）：不交图，带回原因
    const broken = `<html><body><div id="b"></div><script>let wins = 1; let wins = 2; window.render = () => {};</script></body></html>`;
    const e1 = await renderVibeStill(services, { ...x, shotId: "s4", index: 0, bars: shotBars(script[0]!, 1.5, grid), writer: async () => ({ html: broken, note: "报错" }) });
    expect(e1.assetId).toBeUndefined();
    expect(e1.problems.join("")).toMatch(/页面报错|渲染失败|没有渲出画面/);
    expect(e1.reason).toBe("页面出错，画不出来");
    expect((await store.get(p.id)).assets.some((a) => a.tags.includes("shot:sb2/s4"))).toBe(false);
    // 画面字压在同样浅的色块上看不清：硬伤，不交图（「浮还是沉？」白字压在浅色蜡块上）
    const pale = `<html><body style="background:#111"><div style="position:absolute;left:60px;top:180px;width:420px;height:160px;background:#f2e6c8"></div><div style="position:absolute;left:80px;top:200px;font-size:64px;color:#fafafa;white-space:nowrap">落下</div><div style="position:absolute;left:80px;top:700px;font-size:40px;color:#fafafa">清楚的字</div><script>window.render = () => {};</script></body></html>`;
    const c1 = await renderVibeStill(services, { ...x, shotId: "s6", index: 0, bars: shotBars(script[0]!, 1.5, grid), force: true, writer: async () => ({ html: pale, note: "看不清" }) });
    expect(c1.assetId).toBeUndefined();
    expect(c1.reason).toBe("有字压在画面上看不清");
    expect(c1.problems.join("")).toContain("「落下」压在画面上看不清");
    // 不是画面字的小字看不清：只记下来，照样交图
    const small = pale.replace(">落下<", ">注释<").replace("top:700px", "top:400px").replace(">清楚的字<", ">落下<");
    const c2 = await renderVibeStill(services, { ...x, shotId: "s7", index: 0, bars: shotBars(script[0]!, 1.5, grid), force: true, writer: async () => ({ html: small, note: "注释看不清" }) });
    expect(c2.assetId).toBeTruthy();
    const notes = (await readFile(join(c2.page!, "..", "log.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { step: string; notes?: string[] }).filter((l) => l.notes).flatMap((l) => l.notes!);
    expect(notes.join("")).toContain("「注释」压在画面上看不清");
    // 画面只有字（第 2 镜只剩一行「更会写歌？」）：示意图不交
    const onlyText = `<html><body style="background:#16140f"><div style="position:absolute;left:40px;top:40px;font-size:48px;color:#eee">落下</div><script>window.render = () => {};</script></body></html>`;
    const e0 = await renderVibeStill(services, { ...x, shotId: "s8", index: 0, bars: shotBars(script[0]!, 1.5, grid), force: true, writer: async () => ({ html: onlyText, note: "只有字" }) });
    expect(e0.assetId).toBeUndefined();
    expect(e0.reason).toBe("画面只有字，没有主体");
    // AI 两次都没写出能用的页面：也只回原因，不抛错
    const e2 = await renderVibeStill(services, { ...x, shotId: "s5", index: 0, bars: shotBars(script[0]!, 1.5, grid), force: true, writer: async () => { throw new Error("AI 写的页面里没有 window.render"); } });
    expect(e2.assetId).toBeUndefined();
    expect(e2.page).toBeUndefined();
    expect(e2.problems.join("")).toContain("没有 window.render");
    expect(e2.reason).toBe("AI 写的页面不能用");
    expect(still.reason).toBeUndefined();
  });

  it("写页面时本机 AI 没有动静：重新写一次（不当成硬伤去改），进度说在重来；两次都这样，卡上写本机 AI 没有回应", { timeout: 180_000 }, async () => {
    const store = new ProjectStore(join(home, "projects"));
    const p = await store.create("没动静的示意图", { width: 540, height: 960 });
    const services = { store } as unknown as Services;
    const script = [shot(21), shot(22)];
    const grid = musicGrid(music, 1);
    const page = `<html><body><div id="b" style="position:absolute;left:220px;top:300px;width:100px;height:100px;background:var(--main)"></div><script>
window.render = (t) => { document.getElementById("b").style.top = (300 + t * 40) + "px"; };
</script></body></html>`;
    const x = { projectId: p.id, storyboardId: "sbq", topic: "测试", oneThing: { core: "c", takeaway: "t", example: "e" }, direction, script, index: 0, bars: shotBars(script[0]!, 1.5, grid), grid, size: { width: 540, height: 960 }, fps: 10 };
    // the write went quiet once (StalledError of structured.ts, after its quiet limit): written again from scratch
    const asks: string[] = [];
    let n = 0;
    const once: typeof writePage = async (_b, o) => { asks.push(o?.problems ? "改" : "写"); if (n++ === 0) throw new StalledError(300_000); return { html: page, note: "方块" }; };
    const lines: string[] = [];
    const r = await renderVibeStill(services, { ...x, shotId: "q1", writer: once, onProgress: (_p, m) => { lines.push(m); } });
    expect(r.assetId).toBeTruthy();
    expect(asks).toEqual(["写", "写"]);
    expect(lines).toContain("AI 没有回应，正在重来");
    expect(lines.join("|")).not.toContain("硬伤");
    // quiet twice: no still, and the card says why (not 「AI 写的页面不能用」)
    const twice = await renderVibeStill(services, { ...x, shotId: "q2", force: true, writer: async () => { throw new StalledError(300_000); } });
    expect(twice.assetId).toBeUndefined();
    expect(twice.reason).toBe("本机 AI 两次都没有回应，可能是网络问题");
  });
});
