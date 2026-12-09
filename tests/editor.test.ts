import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRODUCT } from "../src/core/product.ts";
import { CAPTION_FONTS, CAPTION_TEMPLATES, autoKeywords, captionState, findTemplate, fontGaps, fontsFor, keywordCandidates, lineFont, scriptOf, secondLineScale, templateById, type CaptionTemplate } from "../src/core/captions.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CaptionView } from "../src/web/captions/CaptionView.tsx";
import { lineOptions, projectScripts, setBottom, setTop, twoLines } from "../src/web/captions/lines.ts";
import { holdSummary } from "../src/web/captions/hold.ts";
import { buildDraftInfo } from "../src/jianying/draft.ts";
import { TextStyle, US, findClip, projectDuration, type Asset, type Clip } from "../src/core/model.ts";
import { applyOps } from "../src/core/ops.ts";
import { aspectLabel, canvasForFootage, createProject, trimToRange } from "../src/core/project.ts";
import { SCENE_GROUPS, SCENES, recommendScenes, sceneBrief, sceneById, sceneQuestions } from "../src/core/scenes.ts";
import { MUSIC_STYLES, SFX_TYPES, VISUAL_STYLES } from "../src/core/styles.ts";
import { AgentHub, CLAUDE_OPEN_TOOLS, CLAUDE_READ_TOOLS, claudeSandbox, codexSandbox, toolCaches, toolErrorText, turnPrompt } from "../src/server/agent.ts";
import { AGENT_INSTRUCTIONS, AUTO_BRIEF } from "../src/server/agent-prompt.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { AUTO_EMPHASIS_LABEL, Jobs, Services, emphasisFor } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { LINK_PARTS, TOKEN, linkTarget, shortUrl } from "../src/web/lib/chat-text.ts";
import { apiCostText, apiNote, FOLD_KEEP, foldList, hasApiCost, projectFacts, tokenCount, tokenNote, unsureNote, usageLines, usageTotal, usdText, yuanText } from "../src/web/lib/project-info.ts";
import { claudeTokens, codexTokens, readUsage, recordUsage, summarize, toolCost } from "../src/server/usage.ts";
import { STRIP_FRAMES, posterTime, stripTimes } from "../src/server/project-strip.ts";
import { defaultExportDir, freeName } from "../src/server/delivery.ts";
import { bitrateFor, estimateBytes, outputSize, pickEncoder, videoArgs } from "../src/server/encode.ts";
import { captionNeighbours, joinText, mergeCaptionOps, splitCaptionOps, splitTime } from "../src/web/captions/edit.ts";
import { AUTO_STEPS, autoStage, busyJobs, defaultFlow, jobPlaces, projectFlow, spent } from "../src/web/lib/auto-flow.ts";
import { cutPoint, deleteOps, playheadAfterTrim, rightParts, selectAfterSplit, splitOps, trimOps } from "../src/web/lib/cut-ops.ts";
import type { ChatMessage as WebChatMessage } from "../src/web/lib/api.ts";
import { alignScript, isVoiceover, scriptUnits, spokenText, spreadScript } from "../src/core/script-words.ts";
import { buildTranscript, captionTextOps, isStale, unrecognized, untimedVoiceovers, type TWord } from "../src/web/panels/transcript-model.ts";
import { soundSpans, voiceoverWords } from "../src/server/voiceover-words.ts";
import { menuPlace } from "../src/web/components/ContextMenu.tsx";
import { captionChars, captionLines, carryKeywords, lineWidth, type LineWord } from "../src/core/caption-lines.ts";

const clip = (text: string, keywords?: string[], duration = 2_400_000): Clip => ({ id: `c_${text.length}`, start: 0, duration, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, text, keywords });

describe("scene styles", () => {
  it("has our own library of at least 24 scenes across every group", () => {
    expect(SCENES.length).toBeGreaterThanOrEqual(24);
    expect(new Set(SCENES.map((s) => s.id)).size).toBe(SCENES.length);
    expect(new Set(SCENES.map((s) => s.name)).size).toBe(SCENES.length);
    for (const g of SCENE_GROUPS) expect(SCENES.some((s) => s.group === g.id)).toBe(true);
  });

  it("only refers to caption templates, visual styles, music and sound effects that exist", () => {
    for (const s of SCENES) {
      expect(findTemplate(s.caption), `${s.id} caption`).toBeDefined();
      expect(VISUAL_STYLES.some((v) => v.id === s.visual), `${s.id} visual`).toBe(true);
      expect(MUSIC_STYLES.some((m) => m.id === s.music), `${s.id} music`).toBe(true);
      for (const x of s.sfx) expect(SFX_TYPES.some((t) => t.id === x), `${s.id} sfx ${x}`).toBe(true);
    }
  });

  it("tells how to shoot, edit and where to find inspiration, with sample keywords inside the sample line", () => {
    for (const s of SCENES) {
      expect(s.shoot.camera && s.shoot.light && s.shoot.script).toBeTruthy();
      expect(s.edit.pace && s.edit.cuts && s.edit.packaging).toBeTruthy();
      expect(s.inspiration.length).toBeGreaterThanOrEqual(2);
      for (const k of s.sample.keywords) expect(s.sample.line).toContain(k);
      const qs = sceneQuestions(s);
      expect(qs.length).toBeGreaterThanOrEqual(1);
      for (const q of qs) expect(q.options.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("writes a brief the agent can follow", () => {
    const s = sceneById("knowledge")!;
    const brief = sceneBrief(s, { caption: "荧光笔重点" });
    expect(brief).toContain("干货快讲");
    expect(brief).toContain("怎么拍");
    expect(brief).toContain("荧光笔重点");
    expect(brief).toContain("先问用户");
  });

  it("recommends scenes from the footage and transcript", () => {
    const p = createProject("测试", { width: 1080, height: 1920 });
    const talk: Asset = { id: "a1", kind: "video", name: "t.mp4", path: "/t.mp4", duration: 60 * US, width: 1080, height: 1920, hasAudio: true, role: "footage", tags: [],
      words: "今天教大家三个方法，记住这几个技巧就够了".split("").map((t, i) => ({ start: i * 200_000, end: i * 200_000 + 180_000, text: t })) };
    const recs = recommendScenes(applyOps(p, [{ type: "addAssets", assets: [talk] }]));
    expect(recs.length).toBeGreaterThan(0);
    expect(recs.length).toBeLessThanOrEqual(3);
    expect(recs.map((r) => r.id)).toContain("knowledge");
    for (const r of recs) expect(sceneById(r.id)).toBeDefined();
    expect(recommendScenes(createProject("空")).length).toBeGreaterThan(0);
  });
});

describe("canvas follows the footage", () => {
  it("snaps common shapes to a 1080-class canvas and keeps unusual ones", () => {
    expect(canvasForFootage(1920, 1080)).toEqual({ width: 1920, height: 1080 });
    expect(canvasForFootage(3840, 2160)).toEqual({ width: 1920, height: 1080 });
    expect(canvasForFootage(1280, 720)).toEqual({ width: 1920, height: 1080 });
    expect(canvasForFootage(720, 1280)).toEqual({ width: 1080, height: 1920 });
    expect(canvasForFootage(1440, 1080)).toEqual({ width: 1440, height: 1080 });
    expect(canvasForFootage(1080, 1080)).toEqual({ width: 1080, height: 1080 });
    const odd = canvasForFootage(886, 1920);
    expect(odd.width).toBe(1080);
    expect(odd.height % 2).toBe(0);
    expect(odd.height).toBeGreaterThan(2300);
    expect(aspectLabel(1080, 1920)).toBe("9:16");
    expect(aspectLabel(1080, 1350)).toBe("4:5");
  });
});

describe("samples", () => {
  it("trims a project to a range on every track", () => {
    const talk: Asset = { id: "a1", kind: "video", name: "t.mp4", path: "/t.mp4", duration: 30 * US, width: 1920, height: 1080, hasAudio: true, role: "footage", tags: [] };
    const p = applyOps(createProject("样片"), [
      { type: "addAssets", assets: [talk] },
      { type: "addClip", trackKind: "video", clip: { id: "v1", assetId: "a1", start: 0, duration: 30 * US } },
      { type: "addClip", trackKind: "text", clip: { id: "t1", start: 10 * US, duration: 4 * US, text: "标题" } },
    ]);
    const head = trimToRange(p, 0, 8 * US);
    expect(projectDuration(head)).toBe(8 * US);
    const mid = trimToRange(p, 9 * US, 17 * US);
    expect(projectDuration(mid)).toBe(8 * US);
    const title = mid.tracks.find((t) => t.kind === "text")!.clips[0]!;
    expect(title.start).toBe(1 * US);
    expect(p.tracks.find((t) => t.kind === "video")!.clips[0]!.duration).toBe(30 * US); // the original is untouched
  });
});

describe("automatic caption emphasis", () => {
  it("finds numbers, quotes, absolutes and named terms", () => {
    expect(keywordCandidates("效率直接提升了 3 倍")[0]!.text).toBe("3 倍");
    expect(keywordCandidates("记住「少即是多」这句话")[0]!.text).toBe("少即是多");
    expect(keywordCandidates("这是第6课")[0]!.text).toBe("第6课");
    expect(keywordCandidates("用 Codex 来写代码").map((c) => c.text)).toContain("Codex");
    expect(keywordCandidates("最后我们来总结").map((c) => c.text)).not.toContain("最后我");
    expect(keywordCandidates("今天一个人去吃饭").length).toBe(0);
  });

  it("marks about a quarter to half of the lines, never repeats a word too soon, and only uses substrings", () => {
    const texts = [
      "大家好今天聊聊剪辑", "剪辑最重要的是节奏", "第一步先删掉口癖", "第二步把停顿收紧到 0.3 秒",
      "这样效率能提升 3 倍", "很多人问剪辑要学多久", "其实一周就够了", "关键是每天练",
      "剪辑软件用剪映就行", "记住「少即是多」", "下期我们讲调色", "记得关注我",
    ];
    const lines = texts.map((text, i) => ({ id: `l${i}`, text }));
    const r = autoKeywords(lines);
    const marked = lines.filter((l) => r.get(l.id)!.length);
    expect(marked.length).toBeGreaterThanOrEqual(3);
    expect(marked.length).toBeLessThanOrEqual(10);
    for (const l of lines) {
      const kws = r.get(l.id)!;
      expect(kws.length).toBeLessThanOrEqual(2);
      for (const k of kws) expect(l.text).toContain(k);
    }
    expect(r.get("l4")).toContain("3 倍");
    expect(r.get("l9")).toContain("少即是多");
    const agent = autoKeywords(Array.from({ length: 6 }, (_, i) => ({ id: `a${i}`, text: `我们的agent第${["一", "二", "三", "四", "五", "六"][i]}次出场了` })));
    const agentLines = [...agent.values()].filter((k) => k.includes("agent")).length;
    expect(agentLines).toBeLessThanOrEqual(1);
  });

  it("prefers words the project already emphasises", () => {
    const lines = [{ ...clip("这套剪辑流程很实用"), id: "x1" }, { ...clip("今天说三个方法"), id: "x2" }];
    const items = emphasisFor(lines, [clip("剪辑流程最重要", ["剪辑流程"])]);
    expect(items[0]!.keywords).toEqual(["剪辑流程"]);
    expect(items[1]!.keywords).toEqual(["三个"]);
  });
});

describe("expressive emphasis per template", () => {
  const tpl = (fx: CaptionTemplate["keyword"]["fx"]): CaptionTemplate => ({ ...CAPTION_TEMPLATES[0]!, word: "none", keyword: { color: "#FFE14D", scale: 1.1, fx, boxFill: "#FFE14D", boxText: "#111111", glow: "#FF2DA6" } });
  const line = clip("效率翻了三倍", ["三倍"]);
  const kwAt = (t: CaptionTemplate, us: number) => captionState(line, t, us, "#FFFFFF").words.filter((w) => w.keyword);

  it("every template says how it emphasises", () => {
    for (const t of CAPTION_TEMPLATES) expect(Boolean(t.keyword.fx) || ["marker", "underline", "emphasis", "pop", "box", "karaoke", "glow", "spotlight"].includes(t.word), t.id).toBe(true);
  });

  it("box: a highlight box slides in when the key word is spoken, with dark text on it", () => {
    const before = kwAt(tpl("box"), 100_000);
    expect(before.every((w) => !w.box)).toBe(true);
    const after = kwAt(tpl("box"), 2_300_000);
    expect(after.every((w) => w.box?.kw && w.box.p > 0.99 && w.fill === "#111111")).toBe(true);
  });

  it("stamp, glow, underline and pop react only on key words", () => {
    const stamped = kwAt(tpl("stamp"), 2_300_000);
    expect(stamped.every((w) => w.rot !== undefined && w.rot < 0)).toBe(true);
    expect(kwAt(tpl("glow"), 2_300_000).every((w) => w.glowColor === "#FF2DA6" && w.glow > 0)).toBe(true);
    expect(kwAt(tpl("underline"), 2_300_000).every((w) => w.mark?.thin)).toBe(true);
    const plain = captionState(line, tpl("stamp"), 2_300_000, "#FFFFFF").words.filter((w) => !w.keyword);
    expect(plain.every((w) => w.rot === undefined && !w.box && !w.mark)).toBe(true);
  });

  it("is a pure function of time, so preview and export draw the same frame", () => {
    for (const t of CAPTION_TEMPLATES) {
      expect(JSON.stringify(captionState(line, t, 900_000, "#FFFFFF"))).toBe(JSON.stringify(captionState(line, t, 900_000, "#FFFFFF")));
    }
  });
});

describe("agent instructions", () => {
  it("asks one question at a time, confirms a plan and shows a sample before the full job", () => {
    expect(AGENT_INSTRUCTIONS).toContain("一次只问一个问题");
    expect(AGENT_INSTRUCTIONS).toContain("confirm_plan");
    expect(AGENT_INSTRUCTIONS).toContain("make_sample");
    expect(AGENT_INSTRUCTIONS).toContain("推荐");
    expect(AGENT_INSTRUCTIONS).toContain("knowledge=干货快讲");
  });
});

describe("services: canvas and default emphasis", () => {
  let dir: string;
  let store: ProjectStore;
  let services: Services;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "aicut-editor-"));
    store = new ProjectStore(join(dir, "projects"));
    services = new Services(store, new Jobs());
  });
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  const portrait: Asset = { id: "p1", kind: "video", name: "p.mp4", path: "/p.mp4", duration: 10 * US, width: 1080, height: 1920, hasAudio: true, role: "footage", tags: [] };

  it("takes the first footage's shape unless the user chose a canvas", async () => {
    const p = await store.create("新项目");
    expect(await services.canvasFromFootage(p, [portrait])).toEqual({ width: 1080, height: 1920 });
    const fixed = await store.create("竖屏", { width: 1080, height: 1350 });
    expect(await services.canvasFromFootage(fixed, [portrait])).toBeNull();
    await services.setMeta(fixed.id, { canvas: "footage" });
    expect(await services.canvasFromFootage(fixed, [portrait])).toEqual({ width: 1080, height: 1920 });
    await services.setMeta(p.id, { canvas: "manual" });
    expect(await services.canvasFromFootage(p, [portrait])).toBeNull();
  });

  it("marks key points on new caption lines by default, and stops when turned off", async () => {
    const words = "效率提升了 3 倍，记住这个方法".split("").map((t, i) => ({ start: i * 150_000, end: i * 150_000 + 140_000, text: t }));
    const asset: Asset = { ...portrait, id: "w1", path: "/w.mp4", words };
    const p = await store.create("重点");
    await services.setMeta(p.id, { aiEmphasis: true });
    await store.edit(p.id, [{ type: "addAssets", assets: [asset] }, { type: "addClip", trackKind: "video", clip: { assetId: "w1", start: 0, duration: 10 * US } }], { author: "user", label: "放素材" });
    await store.edit(p.id, [{ type: "generateCaptions", maxChars: 40 }], { author: "user", label: "生成字幕" });
    await new Promise((r) => setTimeout(r, 450));
    const after = await store.get(p.id);
    const caps = after.tracks.filter((t) => t.kind === "caption").flatMap((t) => t.clips);
    expect(caps.some((c) => c.keywords?.includes("3 倍"))).toBe(true);
    expect((await store.history(p.id)).undo[0]!.label).toBe(AUTO_EMPHASIS_LABEL);

    // a rewritten line gets the words that were stressed on the line it replaced
    const capTrack = after.tracks.find((t) => t.kind === "caption")!;
    await store.edit(p.id, [{ type: "setCaptionKeywords", items: caps.map((c) => ({ clipId: c.id, keywords: c.text!.includes("记住") ? ["这个方法"] : [] })) }], { author: "user", label: "手动重点" });
    await store.edit(p.id, [
      { type: "removeClips", clipIds: caps.map((c) => c.id) },
      { type: "addClip", trackId: capTrack.id, clip: { start: 0, duration: 2 * US, text: "其实这个方法谁都能学会" } },
    ], { author: "codex", label: "改写字幕" });
    await new Promise((r) => setTimeout(r, 450));
    const rewritten = (await store.get(p.id)).tracks.find((t) => t.kind === "caption")!.clips[0]!;
    expect(rewritten.keywords).toEqual(["这个方法"]);

    await services.setEmphasis(p.id, "off", { author: "user" });
    expect((await store.get(p.id)).tracks.flatMap((t) => t.clips).every((c) => !c.keywords?.length)).toBe(true);
    await store.edit(p.id, [{ type: "generateCaptions", maxChars: 8 }], { author: "user", label: "重新生成" });
    await new Promise((r) => setTimeout(r, 450));
    expect((await store.get(p.id)).tracks.flatMap((t) => t.clips).every((c) => !c.keywords?.length)).toBe(true);
  });

  it("puts the given tags on new assets in the import itself: one undo step", async () => {
    const file = join(dir, "still.png");
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x36", "-frames:v", "1", file]);
    const p = await store.create("打标签");
    const { assets } = await services.importMedia(p.id, [file], { role: "image", transcribe: false, keepCanvas: true, tags: ["ai-generated", "ai-generated"] });
    expect(assets[0]!.tags).toEqual(["ai-generated"]);
    expect((await store.get(p.id)).assets[0]!.tags).toEqual(["ai-generated"]);
    const { undo } = await store.history(p.id);
    expect(undo.map((u) => u.label)).toEqual(["导入 1 个素材"]);
  });
});


describe("conversation hand-over to a derived project", () => {
  let dir: string;
  beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), "aicut-handoff-")); });
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  it("copies the chat and agent sessions into the new project after a divider, keeping the session folder", async () => {
    const store = new ProjectStore(join(dir, "projects"));
    const hub = new AgentHub(store);
    const wide = await store.create("横屏版");
    const tall = await store.create("竖屏版");
    await writeFile(join(store.projectDir(tall.id), "chat.json"), JSON.stringify({ messages: [{ id: "old", role: "user", text: "旧对话", at: new Date().toISOString() }], sessions: {} }));
    const chat = {
      messages: [{ id: "m1", role: "user", text: "再排一个竖版", at: new Date().toISOString() }, { id: "m2", role: "assistant", text: "好，竖屏版已新建", at: new Date().toISOString() }],
      sessions: { codex: "thread-123" },
    };
    const transfer = Reflect.get(hub, "transfer") as (from: string, to: string, c: unknown, reason?: string) => Promise<void>;
    await transfer.call(hub, wide.id, tall.id, chat, "竖屏版已单独新建");
    const moved = JSON.parse(await readFile(join(store.projectDir(tall.id), "chat.json"), "utf8"));
    expect(moved.messages.map((m: { id: string }) => m.id).slice(0, 2)).toEqual(["m1", "m2"]);
    expect(moved.messages.at(-1).handoff).toMatchObject({ direction: "in", projectId: wide.id, name: "横屏版", reason: "竖屏版已单独新建" });
    expect(moved.sessions).toEqual({ codex: "thread-123" });
    expect(moved.agentDir).toBe(join(store.projectDir(wide.id), "agent"));
    expect(moved.archived[0].messages[0].text).toBe("旧对话"); // the target's own conversation is kept in its history
  });

  it("puts a card on the conversation that asked, even when it is about another project, and after its turn ended", async () => {
    const store = new ProjectStore(join(dir, "projects2"));
    const hub = new AgentHub(store);
    const wide = await store.create("横屏版");
    const tall = await store.create("竖屏版");
    const reply = { id: "r1", role: "assistant", text: "", at: new Date().toISOString(), turnId: "t1", pending: true };
    (Reflect.get(hub, "replies") as Map<string, unknown>).set(wide.id, reply);
    const sample = { status: "rendering" as const, start: 0, seconds: 8 };
    expect(hub.attach(tall.id, { sample }, "t1")).toBe(true);
    expect((reply as { sample?: unknown }).sample).toEqual(sample);
    (Reflect.get(hub, "replies") as Map<string, unknown>).clear();

    await writeFile(join(store.projectDir(wide.id), "chat.json"), JSON.stringify({ messages: [{ ...reply, pending: false, sample }], sessions: {} }));
    (Reflect.get(hub, "finished") as Map<string, unknown>).set("t1", { projectId: wide.id, messageId: "r1" });
    expect(hub.attach(tall.id, { sample: { ...sample, status: "ready", url: "/media/x/y" } }, "t1")).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    const saved = JSON.parse(await readFile(join(store.projectDir(wide.id), "chat.json"), "utf8"));
    expect(saved.messages[0].sample).toMatchObject({ status: "ready", url: "/media/x/y" });
    expect(hub.attach(tall.id, { sample }, "unknown-turn")).toBe(false);
  });

  it("is offered to the agent as a tool", () => {
    expect(AGENT_INSTRUCTIONS).toContain("switch_project");
  });
});

describe("chat text: links and timestamps", () => {
  const tokens = (text: string) => text.split(TOKEN).filter((_, i) => i % 2 === 1);

  it("keeps a link whole and never reads a timestamp out of an address", () => {
    const a = "可以点这里看：[竖屏开场样片](http://127.0.0.1:4719/media/prj_0dENRXvKXO/ast_b547bad129_HBUV)";
    expect(tokens(a)).toEqual(["[竖屏开场样片](http://127.0.0.1:4719/media/prj_0dENRXvKXO/ast_b547bad129_HBUV)"]);
    const b = "新项目：「iPhone Duo（竖屏）」，[在编辑器打开](http://127.0.0.1:4719/?project=prj_u92WZPW2Ui)。全长同样是 02:19。";
    expect(tokens(b)).toEqual(["[在编辑器打开](http://127.0.0.1:4719/?project=prj_u92WZPW2Ui)", "02:19"]);
    expect(tokens("服务在 127.0.0.1:4719 上")).toEqual([]);
    expect(tokens("版本 1.2:30 和 12:345")).toEqual([]);
    expect(tokens("在 01:16 和 02:14–02:19 之间，3.5–6 秒")).toEqual(["01:16", "02:14–02:19", "3.5–6 秒"]);
  });

  it("takes an address written <https://…> whole, brackets and all, and shows it short", () => {
    const line = "Sci-fi atmosphere: <https://freesound.org/people/onderwish/sounds/468407/>";
    expect(tokens(line)).toEqual(["<https://freesound.org/people/onderwish/sounds/468407/>"]);
    // nothing of the brackets is left in the text around it
    expect(line.split(TOKEN).filter((_, i) => i % 2 === 0).join("")).toBe("Sci-fi atmosphere: ");
    expect(shortUrl("https://freesound.org/people/onderwish/sounds/468407/")).toBe("freesound.org/…/468407");
    expect(shortUrl("https://www.example.com/")).toBe("example.com");
    expect(shortUrl("https://example.com/a")).toBe("example.com/a");
    expect(shortUrl("不是网址")).toBe("不是网址");
    // a comparison is not an address
    expect(tokens("当 a < b 而且 b > c 时")).toEqual([]);
  });

  it("knows where a link points", () => {
    expect(linkTarget("http://127.0.0.1:4719/?project=prj_u92WZPW2Ui")).toEqual({ kind: "project", projectId: "prj_u92WZPW2Ui" });
    expect(linkTarget("http://127.0.0.1:4719/media/prj_0dENRXvKXO/ast_b547bad129_HBUV")).toEqual({ kind: "media", path: "/media/prj_0dENRXvKXO/ast_b547bad129_HBUV" });
    expect(linkTarget("/Users/x/Movies/星光剪辑台/exports/a.mp4")).toEqual({ kind: "file", path: "/Users/x/Movies/星光剪辑台/exports/a.mp4" });
    expect(linkTarget("https://example.com/a")).toEqual({ kind: "web", url: "https://example.com/a" });
    expect(linkTarget("javascript:alert(1)")).toBeNull();
    expect(LINK_PARTS.exec("[打开](http://x.com)")?.[2]).toBe("http://x.com");
  });
});

describe("chat cards and the inspector's video facts", () => {
  it("folds a long change list but never hides a single line", () => {
    const steps = Array.from({ length: 13 }, (_, i) => `step ${i + 1}`);
    expect(foldList(steps, false)).toEqual({ shown: steps.slice(0, FOLD_KEEP), hidden: 13 - FOLD_KEEP, foldable: true });
    expect(foldList(steps, true)).toEqual({ shown: steps, hidden: 0, foldable: true });
    const four = steps.slice(0, FOLD_KEEP + 1);
    expect(foldList(four, false)).toEqual({ shown: four, hidden: 0, foldable: false });
  });

  it("describes the whole video when nothing is selected", () => {
    const base = createProject("iPhone Duo", { width: 1920, height: 1080, fps: 30, duckTo: 0.3, captionTemplate: "classic", formats: [{ id: "9:16" }] });
    const clip = (id: string, start: number, extra: Partial<Clip>): Clip => ({ id, start, duration: 2 * US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, ...extra });
    const asset: Asset = { id: "ast_a", kind: "video", name: "a.mp4", path: "/a.mp4", duration: 10 * US, width: 1920, height: 1080, fps: 30, hasAudio: true, role: "footage", tags: [] };
    const spare: Asset = { ...asset, id: "ast_b", name: "b.mp4", path: "/b.mp4" };
    const fill: Partial<Record<string, Clip[]>> = {
      overlay: [clip("o1", 0, { assetId: "ast_a" }), clip("o2", 2 * US, { assetId: "ast_a" })],
      caption: [clip("c1", 0, { text: "先说结论" })],
      music: [clip("m1", 0, { assetId: "ast_a", duration: 138.9 * US })],
    };
    const p = { ...base, assets: [asset, spare], tracks: base.tracks.map((t) => ({ ...t, clips: fill[t.kind] ?? [] })) };
    const f = projectFacts(p);
    expect(f).toMatchObject({ aspect: "16:9", size: "1920×1080", fps: 30, duration: 138.9 * US, assets: { total: 2, used: 1 }, captions: "经典白字", extra: ["9:16"], duckTo: 30 });
    expect(f.counts.map((c) => c.label)).toEqual(["画中画 2 段", "字幕 1 条", "音乐 1 段"]);
    const empty = projectFacts(base);
    expect(empty.counts).toEqual([]);
    expect(empty.captions).toBeUndefined();
    expect(empty.duckTo).toBeUndefined();
  });
});

describe("一镜到底 flow", () => {
  it("sends the 一镜到底 rules with every such message and never with a 逐步确认 one", () => {
    const auto = turnPrompt({ projectId: "prj_a", flow: "auto", text: "做一条 1 分钟的科技测评", attachments: "" });
    expect(auto).toContain("［一镜到底］做一条 1 分钟的科技测评");
    expect(auto).not.toContain("自由探索");
    expect(auto).toContain(AUTO_BRIEF);
    expect(auto).toContain("［方案来源：全网探索］");
    const guided = turnPrompt({ projectId: "prj_a", flow: "guided", scene: { id: "tech-review", name: "科技测评" }, text: "做一条 1 分钟的科技测评", attachments: "" });
    expect(guided).not.toContain("一镜到底");
    expect(guided).not.toContain("自由探索");
    expect(guided).not.toContain("方案来源");
    expect(guided).toContain("场景风格「科技测评」");
    expect(turnPrompt({ projectId: "prj_a", flow: "auto", text: "", attachments: "\n附件：a.png" })).toContain("照着这些附件做一条视频");
  });

  it("names the plan source and the permission level", () => {
    const web = turnPrompt({ projectId: "prj_a", flow: "auto", source: "web", access: "open", text: "做个开场", attachments: "" });
    expect(web).toContain("［方案来源：全网探索］");
    expect(web).toContain("［权限：开放］");
    const limited = turnPrompt({ projectId: "prj_a", flow: "guided", access: "limited", text: "删掉第二句", attachments: "" });
    expect(limited).toContain("［权限：受限］");
    expect(turnPrompt({ projectId: "prj_a", text: "删掉第二句", attachments: "" })).toContain("［权限：开放］");
  });

  it("tells the agent both modes apply turn by turn, and what 一镜到底 must do", () => {
    expect(AGENT_INSTRUCTIONS).toContain("两种模式");
    expect(AGENT_INSTRUCTIONS).toContain("［一镜到底］");
    // Renamed from 自由探索; sessions resumed from before still hold messages marked with the old prefix
    expect(AGENT_INSTRUCTIONS).toContain("旧对话里写作［自由探索］，是同一种做法");
    expect(AGENT_INSTRUCTIONS).toContain("wait_job");
    for (const step of ["调研", "试验", "自检", "不提问", "花钱"]) expect(AUTO_BRIEF).toContain(step);
    // exporting is the user's click: the AI is told not to, and nothing asks it to
    expect(AUTO_BRIEF).toContain("不调用 render_video");
    expect(AUTO_BRIEF).not.toMatch(/出片：|导出文件|做完并导出/);
    expect(AGENT_INSTRUCTIONS).not.toContain("做完并导出");
  });

  it("makes a whole video from an idea only through the storyboard, in 一镜到底 too (the AI made its own 4:40 film beside the storyboard)", () => {
    // the rules that go with every 一镜到底 message say it, not only the instructions file a resumed session does not re-read
    expect(AUTO_BRIEF).toContain("分镜这条路");
    expect(AUTO_BRIEF).toContain("storyboard_start");
    expect(AUTO_BRIEF).toContain("storyboard_produce");
    // the film follows the written storyboard by itself (then=produce), and it stops for the user when the timeline holds another film
    expect(AUTO_BRIEF).toContain("storyboard_choose n=1 then=produce");
    expect(AUTO_BRIEF).toContain("不替他选");
    // no second way: making the film out of motion graphics when there is no footage is gone
    expect(AUTO_BRIEF).not.toContain("没有素材就按主题自己做");
    // waits for the writing, stops and says so when a step fails twice, never works around it
    expect(AUTO_BRIEF).toContain("wait_job");
    expect(AUTO_BRIEF).toContain("不要绕开分镜另做一条");
    // a bigger change of what the user wants goes back into the storyboard
    for (const tool of ["storyboard_ask", "storyboard_directions", "storyboard_sound"]) {
      expect(AUTO_BRIEF).toContain(tool);
      expect(AGENT_INSTRUCTIONS).toContain(tool);
    }
  });

  it("follows a 全自动 turn through its stages from the tools it used", () => {
    const tools = ["读取项目", "联网搜索", "设置场景风格", "修改时间线", "出样片", "修改时间线", "查看画面"];
    const at = (n: number, pending = true): WebChatMessage[] => [
      { id: "u", role: "user", text: "做一条视频", at: "", flow: "auto" },
      { id: "r", role: "assistant", text: "", at: "", flow: "auto", pending, tools: tools.slice(0, n).map((name, i) => ({ id: `t${i}`, name, status: "done" as const })) },
    ];
    expect([1, 2, 3, 4, 5, 6, 7].map((n) => autoStage(at(n)).stage)).toEqual([1, 2, 3, 4, 4, 5, 6]);
    expect(autoStage(at(7, false))).toEqual({ stage: AUTO_STEPS.length, finished: true });
    expect(AUTO_STEPS[AUTO_STEPS.length - 1]).toBe("自检");
    // looking before the full version is still 摸底, not the self-check
    expect(autoStage([{ id: "r", role: "assistant", text: "", at: "", flow: "auto", pending: true, tools: [{ id: "a", name: "查看画面", status: "done" }] }]).stage).toBe(1);
    expect(autoStage([{ id: "r", role: "assistant", text: "", at: "", tools: [] }])).toEqual({ stage: 0, finished: false });
  });

  it("a project without its own choice follows the editor default from the settings", () => {
    expect(projectFlow("prj_new")).toBeNull();
    expect(defaultFlow(null)).toBe("guided");
    expect(defaultFlow({ workbenches: { editor: { defaultFlow: "auto" } } })).toBe("auto");
  });

  it("counts only the background jobs the user cares about, and says how long work took", () => {
    const jobs = {
      a: { status: "running", quiet: false, label: "导出成片" },
      b: { status: "running", quiet: true, label: "缩略图" },
      c: { status: "done", label: "生成动态图形" },
    };
    expect(busyJobs(jobs).map((j) => j.label)).toEqual(["导出成片"]);
    expect(spent(48_000)).toBe("48 秒");
    expect(spent(192_000)).toBe("3 分 12 秒");
  });
});

describe("agent permissions", () => {
  it("lets Claude read files and use a sandboxed shell; writing stays inside its own folder", () => {
    expect(CLAUDE_READ_TOOLS).toEqual(expect.arrayContaining(["Read", "Glob", "Grep", "Bash"]));
    expect(CLAUDE_READ_TOOLS).not.toContain("Edit");
    expect(CLAUDE_READ_TOOLS).not.toContain("Write");
    expect(CLAUDE_OPEN_TOOLS).toEqual(["Write(./**)", "Edit(./**)"]);
    expect(JSON.parse(claudeSandbox("limited"))).toEqual({ sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false } });
    expect(JSON.parse(claudeSandbox("open")).sandbox).toMatchObject({ enabled: true, allowUnsandboxedCommands: false, network: { allowedDomains: ["*"] } });
  });

  it("keeps package caches inside the agent folder, where the sandbox lets it write", () => {
    const env = toolCaches("/x/agent");
    expect(env.npm_config_cache).toBe("/x/agent/.cache/npm");
    expect(Object.values(env).every((v) => v.startsWith("/x/agent/"))).toBe(true);
  });

  it("gives Codex the network only in 开放, in workspace-write on new and resumed sessions", () => {
    expect(codexSandbox("open")).toEqual(["-c", 'sandbox_mode="workspace-write"', "-c", "sandbox_workspace_write.network_access=true"]);
    expect(codexSandbox("limited")).toContain("sandbox_workspace_write.network_access=false");
  });

  it("keeps the reason a tool failed, short", () => {
    expect(toolErrorText("<tool_use_error>Cancelled: parallel tool call Read errored</tool_use_error>")).toBe("Cancelled: parallel tool call Read errored");
    expect(toolErrorText([{ type: "text", text: "Permission to use Read has been denied" }])).toBe("Permission to use Read has been denied");
    expect(toolErrorText(undefined)).toBe("工具出错");
    expect(toolErrorText("x".repeat(400))).toHaveLength(160);
  });
});

describe("AI consumption per project", () => {
  it("reads tokens the way each agent reports them", () => {
    expect(codexTokens({ input_tokens: 28962, cached_input_tokens: 12288, output_tokens: 5, reasoning_output_tokens: 40 })).toEqual({ input: 28962, cached: 12288, output: 5 });
    expect(claudeTokens({ input_tokens: 2, cache_creation_input_tokens: 69774, cache_read_input_tokens: 1000, output_tokens: 4 })).toEqual({ input: 70776, cached: 1000, output: 4 });
    expect(codexTokens(undefined)).toBeNull();
  });

  it("finds what a paid tool call cost, and only that", () => {
    // a voiceover records its own cost where it is made (create_voiceover): not counted again from its result
    expect(toolCost("mcp__aicut__create_voiceover", JSON.stringify({ voice: "林夏", service: "minimax", costYuan: 0.12, seconds: 4, assetId: "ast_vo_1" }))).toBeNull();
    expect(toolCost("generate_video", JSON.stringify({ assetId: "ast_1", credits: 60, model: "kling" }))).toMatchObject({ kind: "generate", credits: 60, ref: "asset:ast_1" });
    expect(toolCost("wait_job", JSON.stringify({ id: "job_1", status: "done", result: { assetId: "ast_2", credits: 8 } }))).toMatchObject({ kind: "generate", credits: 8 });
    expect(toolCost("estimate_generation", JSON.stringify({ credits: 60, estimateId: "est_1" }))).toBeNull();
    expect(toolCost("create_voiceover", JSON.stringify({ voice: "Lili", seconds: 3 }))).toBeNull();
    expect(toolCost("get_project", "not json")).toBeNull();
  });

  it("adds it up per kind, counting a re-delivered generation once", async () => {
    const dir = await mkdtemp(join(tmpdir(), "aicut-usage-"));
    try {
      await recordUsage(dir, { kind: "agent", source: "claude", model: "claude-opus-5-5", input: 70_000, cached: 60_000, output: 2_000, usd: 0.28, label: "对话" });
      await recordUsage(dir, { kind: "agent", source: "codex", model: "gpt-6-astra", input: 29_000, cached: 12_000, output: 500, label: "字幕翻译" });
      await recordUsage(dir, { kind: "voice", source: "minimax", yuan: 0.12 });
      await recordUsage(dir, { kind: "generate", source: PRODUCT.platform.nameZh, credits: 60, ref: "asset:ast_1" });
      await recordUsage(dir, { kind: "generate", source: PRODUCT.platform.nameZh, credits: 60, ref: "asset:ast_1" });
      const s = summarize(await readUsage(dir));
      expect(s.agent).toMatchObject({ turns: 2, input: 99_000, cached: 72_000, output: 2_500, usd: 0.487 });
      expect(s.agent.models.map((m) => m.model)).toEqual(["claude-opus-5-5", "gpt-6-astra"]);
      expect(s.voice).toEqual({ count: 1, yuan: 0.12 });
      expect(s.generate).toEqual({ count: 1, credits: 60, yuan: 6 });
      const lines = usageLines(s);
      // biggest first, each in its own unit; an older generation has no `what`, and no model either: the platform's name
      expect(lines.map((l) => [l.label, l.value])).toEqual([[PRODUCT.platform.nameZh, "60 积分"], ["配音 minimax", "1.2 积分（¥0.12）"], ["Opus 5.5", "72k token"], ["gpt-6-astra", "30k token"]]);
      // the totals: the agents' tokens are never money, so there is no API 费用; 元 go in as 积分, and are kept apart as a detail
      expect(usageTotal(s)).toEqual({ tokens: 101_500, apiUsd: 0, credits: 61.2, yuan: 0.12 });
      expect(hasApiCost(s)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("counts voiceovers read with a platform voice in credits (配音中心)", () => {
    const at = "2026-11-03T10:00:00.000Z";
    const s = summarize([
      { at, kind: "voice", source: "minimax", yuan: 0.12, ref: "asset:ast_vo_1" },
      { at, kind: "voice", source: PRODUCT.platform.nameZh, credits: 0.3, voiceName: "小雅", ref: "asset:ast_vo_2" },
    ]);
    expect(usageLines(s).map((l) => [l.label, l.value])).toEqual([["配音 minimax", "1.2 积分（¥0.12）"], [`配音 ${PRODUCT.platform.nameZh}`, "0.3 积分"]]);
    // ¥0.12 = 1.2 积分, and the platform's 0.3
    expect(usageTotal(s)).toMatchObject({ credits: 1.5, yuan: 0.12 });
    // only platform voices: no ¥0.00
    expect(usageLines(summarize([{ at, kind: "voice", source: PRODUCT.platform.nameZh, credits: 4 }]))[0]!.value).toBe("4 积分");
  });

  it("lists every service and model on its own line, not as one 「云端生成」", () => {
    const at = "2026-11-04T10:00:00.000Z";
    const s = summarize([
      { at, kind: "generate", source: PRODUCT.platform.nameZh, model: "kling-o3", what: "video", seconds: 5, credits: 60, ref: "asset:a" },
      { at, kind: "generate", source: PRODUCT.platform.nameZh, model: "kling-o3", what: "video", seconds: 10, credits: 120, ref: "asset:b" },
      { at, kind: "generate", source: PRODUCT.platform.nameZh, model: "omni-human", what: "talking", seconds: 8, credits: 40, ref: "talk:c" },
      { at, kind: "generate", source: PRODUCT.platform.nameZh, model: "evolink-image", what: "image", credits: 6, ref: "asset:d" },
      { at, kind: "generate", source: PRODUCT.platform.nameZh, model: "suno-v6", what: "music", seconds: 30, credits: 5, ref: "asset:e" },
      // from before the ledger said what was made: its model is all there is
      { at, kind: "generate", source: PRODUCT.platform.nameZh, model: "wan3.0", credits: 4, ref: "asset:f" },
    ]);
    const lines = usageLines(s);
    expect(lines.map((l) => [l.label, l.value])).toEqual([
      ["视频 kling-o3", "180 积分"], ["数字人 omni-human", "40 积分"], ["图片 evolink-image", "6 积分"], ["音乐 suno-v6", "5 积分"], ["wan3.0", "4 积分"],
    ]);
    // the count and the seconds wait behind 「?」; 积分 are not turned into 元
    expect(lines[0]!.detail).toBe("2 个 · 15 秒");
    expect(lines[2]!.detail).toBe("1 张");
    expect(lines[4]!.detail).toBe("1 个");
    expect(new Set(lines.map((l) => l.key)).size).toBe(lines.length);
  });

  it("shows tokens by model, never turned into money", () => {
    const at = "2026-11-04T10:00:00.000Z";
    const s = summarize([
      { at, kind: "agent", source: "claude", model: "claude-opus-5-5", input: 900_000, cached: 800_000, output: 340_000, usd: 1.5 },
      { at, kind: "agent", source: "codex", input: 2_000, cached: 0, output: 500 },
    ]);
    const lines = usageLines(s);
    expect(lines.map((l) => [l.label, l.value])).toEqual([["Opus 5.5", "1.24M token"], ["codex", "2.5k token"]]);
    expect(lines[0]!.detail).toBe("1 次");
    expect(usageTotal(s)).toEqual({ tokens: 1_242_500, apiUsd: 0, credits: 0, yuan: 0 });
    expect(tokenNote(s)).toContain("输入 902k（其中缓存 800k）");
    expect(tokenNote(s)).not.toContain("$");
    expect(hasApiCost(s)).toBe(false);
  });

  it("shows an API 费用 only for what the user's own keys really paid", () => {
    const at = "2026-11-04T10:00:00.000Z";
    const agent = { at, kind: "agent" as const, source: "claude", model: "claude-opus-5-5", input: 900_000, cached: 800_000, output: 340_000, usd: 1.5 };
    const s = summarize([agent, { at, kind: "generate", source: "evolink", model: "kling-o3", what: "video", usd: 0.42, paidBy: "keys", ref: "asset:k1" }, { at, kind: "generate", source: "evolink", usd: 0.08, paidBy: "keys", ref: "asset:k2" }]);
    expect(hasApiCost(s)).toBe(true);
    expect(apiCostText(s)).toBe("$0.50");
    expect(usageTotal(s)).toEqual({ tokens: 1_240_000, apiUsd: 0.5, credits: 0, yuan: 0 });
    // the note says what the figure is and that local agents are counted in tokens only
    expect(apiNote()).toContain("自己的 Key");
    expect(apiNote()).toContain("只按 token 计");
    expect(apiNote()).not.toContain("没有价格");
  });

  it("says which part of the total may have been charged, behind 「?」", () => {
    const at = "2026-11-04T10:00:00.000Z";
    const s = summarize([
      { at, kind: "generate", source: PRODUCT.platform.nameZh, model: "omni-human", what: "talking", seconds: 8, credits: 40, ref: "talk:a" },
      { at, kind: "generate", source: PRODUCT.platform.nameZh, model: "omni-human", what: "talking", seconds: 8, credits: 40, ref: "talk:b", label: "照片说话 2，可能已扣费（没等到平台的结果）" },
      { at, kind: "voice", source: PRODUCT.platform.nameZh, model: "eleven-v4", credits: 0.1, ref: "dub:a", label: "开场（可能已扣费）" },
      { at, kind: "voice", source: PRODUCT.platform.nameZh, model: "eleven-v4", credits: 0.2, ref: "dub:b", label: "收尾（可能已扣费）" },
      { at, kind: "voice", source: "minimax", yuan: 0.12, ref: "asset:c", label: "正常的一句" },
    ]);
    // still in the totals: the note says so rather than leaving it out
    expect(usageTotal(s)).toMatchObject({ credits: 81.5, yuan: 0.12 });
    expect(unsureNote(s)).toBe("其中 40.3 积分可能已扣费，以平台账单为准");
    const [talking, sure, voice] = usageLines(s);
    expect(talking!.detail).toBe("2 段 · 16 秒\n其中 40 积分可能已扣费，以平台账单为准");
    expect(voice!.detail).toContain("其中 0.3 积分可能已扣费");
    expect(sure!.detail).not.toContain("可能已扣费");
  });

  it("writes nothing about it when every charge is sure, and has no amount to give for a voice that hung", () => {
    const at = "2026-11-04T10:00:00.000Z";
    expect(unsureNote(summarize([{ at, kind: "generate", source: PRODUCT.platform.nameZh, model: "kling-o3", what: "video", credits: 60, ref: "asset:a" }]))).toBe("");
    expect(unsureNote(summarize([{ at, kind: "voice", source: "我的声音", ref: "x", label: "开场（可能已扣费）" }]))).toBe("其中 1 笔可能已扣费，以平台账单为准");
    expect(unsureNote(summarize([{ at, kind: "voice", source: "minimax", yuan: 0.12, ref: "x", label: "开场（可能已扣费）" }]))).toBe("其中 ¥0.12可能已扣费，以平台账单为准");
    // credits and 元 side by side: the 元 are not also folded into the credits
    expect(unsureNote(summarize([
      { at, kind: "voice", source: "minimax", yuan: 0.12, ref: "x", label: "开场（可能已扣费）" },
      { at, kind: "voice", source: PRODUCT.platform.nameZh, model: "eleven-v4", credits: 0.3, ref: "y", label: "收尾（可能已扣费）" },
    ]))).toBe("其中 0.3 积分 + ¥0.12可能已扣费，以平台账单为准");
  });

  it("does not show a small cost as nothing", () => {
    expect(["0", "0.004", "0.12", "6.1"].map((n) => yuanText(Number(n)))).toEqual(["¥0", "<¥0.01", "¥0.12", "¥6.10"]);
    expect(["0", "0.004", "0.487", "7.35"].map((n) => usdText(Number(n)))).toEqual(["$0", "<$0.01", "$0.49", "$7.35"]);
    // a ledger line that says nothing about money (a charge not known yet) shows its count, not ¥0
    const at = "2026-11-04T10:00:00.000Z";
    const line = usageLines(summarize([{ at, kind: "generate", source: PRODUCT.platform.nameZh, model: "kling-o3", what: "video", label: "可能已扣费" }]))[0]!;
    expect(line.value).toBe("1 个");
  });

  it("writes token counts short", () => {
    expect([980, 85_300, 1_240_000].map(tokenCount)).toEqual(["980", "85k", "1.24M"]);
    expect(usageLines(summarize([]))).toEqual([]);
    expect(usageTotal(summarize([]))).toEqual({ tokens: 0, apiUsd: 0, credits: 0, yuan: 0 });
  });
});

describe("home cards show the edited video", () => {
  it("samples the whole timeline evenly, and poses the poster after the opening fade", () => {
    const t = stripTimes(120 * US);
    expect(t).toHaveLength(STRIP_FRAMES);
    expect(t[0]).toBe(2.5);
    expect(t.at(-1)).toBe(117.5);
    expect(posterTime(100 * US)).toBe(20);
    expect(posterTime(4 * US)).toBe(0.8);
  });
});

describe("editing caption lines like 剪映", () => {
  // words as recognition gives them: the first word is the tail of the previous sentence
  const line: Clip = {
    id: "cap_a", start: 14_810_000, duration: 1_790_000, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0,
    text: "可能是员工不会给AI提供上下文", keywords: ["AI", "上下文"],
    words: [
      { t: 0, d: 100_000, text: "者，" }, { t: 120_000, d: 200_000, text: "可能是" }, { t: 330_000, d: 200_000, text: "员工" },
      { t: 540_000, d: 250_000, text: "不会给" }, { t: 800_000, d: 150_000, text: "AI" }, { t: 960_000, d: 250_000, text: "提供" },
      { t: 1_220_000, d: 400_000, text: "上下文" },
    ],
  };

  it("splits where the next word is spoken, inside a word in proportion", () => {
    const at = line.text!.indexOf("上下文");
    expect(splitTime(line, line.text!, at)).toBe(1_220_000);
    expect(splitTime(line, line.text!, line.text!.indexOf("下文"))).toBe(1_220_000 + Math.round(400_000 / 3));
    expect(splitTime(line, line.text!, 0)).toBeNull();
    expect(splitTime({ ...line, words: [] }, "一二三四", 2)).toBe(895_000);
  });

  it("Enter in a line makes two lines that keep their timing and emphasis", () => {
    const at = line.text!.indexOf("上下文");
    const ops = splitCaptionOps(line, "trk_cap", line.text!, at, "cap_new")!;
    expect(ops[0]).toMatchObject({ type: "updateClip", clipId: "cap_a", patch: { text: "可能是员工不会给AI提供", duration: 1_220_000, keywords: ["AI"], label: "手改" } });
    const add = ops[1] as Extract<typeof ops[number], { type: "addClip" }>;
    expect(add.clip).toMatchObject({ id: "cap_new", start: 14_810_000 + 1_220_000, duration: 570_000, text: "上下文", keywords: ["上下文"], label: "手改" });
    expect(add.clip.words).toEqual([{ t: 0, d: 400_000, text: "上下文" }]);
    expect(splitCaptionOps(line, "trk_cap", line.text!, line.text!.length, "x")).toBeNull();
  });

  it("Backspace at the start joins the line onto the one above", () => {
    const next: Clip = { ...line, id: "cap_b", start: 16_600_000, duration: 2_160_000, text: "，也可能是功能本身", keywords: [], words: [{ t: 0, d: 300_000, text: "也可能" }], translations: { en: "or the feature itself" } };
    const prev: Clip = { ...line, translations: { en: "Maybe staff don't give AI context" } };
    const [remove, update] = mergeCaptionOps(prev, next);
    expect(update).toMatchObject({ type: "updateClip", clipId: "cap_a", patch: { text: "可能是员工不会给AI提供上下文，也可能是功能本身", duration: 16_600_000 + 2_160_000 - 14_810_000, keywords: ["AI", "上下文"] } });
    const patch = (update as Extract<typeof update, { type: "updateClip" }>).patch;
    expect(patch.words?.at(-1)).toEqual({ t: 16_600_000 - 14_810_000, d: 300_000, text: "也可能" });
    expect(patch.translations).toEqual({ en: "Maybe staff don't give AI context or the feature itself" });
    expect(remove).toEqual({ type: "removeClips", clipIds: ["cap_b"] });
    expect(joinText("Notion", "AI")).toBe("Notion AI");
  });

  it("applies cleanly to a project: split then join gives the line back", () => {
    const base = createProject("x");
    const cap = base.tracks.find((t) => t.kind === "caption")!;
    const p0 = { ...base, tracks: base.tracks.map((t) => (t.id === cap.id ? { ...t, clips: [line] } : t)) };
    const at = line.text!.indexOf("提供");
    const p1 = applyOps(p0, splitCaptionOps(line, cap.id, line.text!, at, "cap_new")!);
    const split = p1.tracks.find((t) => t.id === cap.id)!.clips;
    expect(split.map((c) => c.text)).toEqual(["可能是员工不会给AI", "提供上下文"]);
    const [a, b] = split;
    const p2 = applyOps(p1, mergeCaptionOps(a!, b!));
    const joined = p2.tracks.find((t) => t.id === cap.id)!.clips;
    expect(joined).toHaveLength(1);
    expect(joined[0]).toMatchObject({ text: line.text, start: line.start, duration: line.duration });
    expect(joined[0]!.words).toEqual(line.words);
  });

  it("finds the lines around a caption on its own track", () => {
    const base = createProject("x");
    const cap = base.tracks.find((t) => t.kind === "caption")!;
    const p = { ...base, tracks: base.tracks.map((t) => (t.id === cap.id ? { ...t, clips: [{ ...line, id: "b", start: 2 }, { ...line, id: "a", start: 1 }, { ...line, id: "c", start: 3 }] } : t)) };
    const n = captionNeighbours(p, "b")!;
    expect([n.trackId, n.prev?.id, n.next?.id]).toEqual([cap.id, "a", "c"]);
  });
});

describe("export folder", () => {
  it("defaults to Downloads, else the Desktop, else home", async () => {
    const home = await mkdtemp(join(tmpdir(), "aicut-home-"));
    try {
      expect(defaultExportDir(home)).toBe(home);
      await mkdir(join(home, "Desktop"));
      expect(defaultExportDir(home)).toBe(join(home, "Desktop"));
      await mkdir(join(home, "Downloads"));
      expect(defaultExportDir(home)).toBe(join(home, "Downloads"));
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("never overwrites a file already there", () => {
    const taken = new Set(["/d/片-成片-v3.mp4", "/d/片-成片-v3 (2).mp4"]);
    expect(freeName("/d", "片-成片-v3.mp4", (p) => taken.has(p))).toBe("/d/片-成片-v3 (3).mp4");
    expect(freeName("/d", "新.mp4", (p) => taken.has(p))).toBe("/d/新.mp4");
  });
});

describe("export encoding without GPL encoders", () => {
  it("picks bitrates like 剪映's 更低 / 推荐 / 更高", () => {
    expect(bitrateFor(1920, 1080, 30, "recommended", "h264")).toBe(10_000_000);
    expect(bitrateFor(1080, 1920, 30, "high", "h264")).toBe(16_000_000);
    expect(bitrateFor(1280, 720, 30, "low", "h264")).toBe(3_000_000);
    expect(bitrateFor(1920, 1080, 60, "recommended", "h264")).toBe(15_000_000);
    expect(bitrateFor(1920, 1080, 30, "recommended", "hevc")).toBe(7_000_000);
    const mid = bitrateFor(2560, 1440, 30, "recommended", "h264");
    expect(mid).toBe(18_000_000);
  });

  it("scales the canvas to the chosen short side", () => {
    expect(outputSize({ width: 1080, height: 1920 }, 720)).toEqual({ width: 720, height: 1280 });
    expect(outputSize({ width: 1920, height: 1080 }, 2160)).toEqual({ width: 3840, height: 2160 });
    expect(outputSize({ width: 1920, height: 1080 })).toEqual({ width: 1920, height: 1080 });
  });

  it("uses the system encoder first and x264 only as a fallback", () => {
    expect(pickEncoder(new Set(["h264_videotoolbox", "libx264"]), "h264")).toBe("h264_videotoolbox");
    expect(pickEncoder(new Set(["h264_mf"]), "h264")).toBe("h264_mf");
    expect(pickEncoder(new Set(["libx264"]), "h264")).toBe("libx264");
    expect(pickEncoder(new Set(["h264_videotoolbox"]), "hevc")).toBeNull();
    const vt = videoArgs("hevc_videotoolbox", { codec: "hevc", bitrate: 7_000_000 });
    expect(vt).toEqual(expect.arrayContaining(["-c:v", "hevc_videotoolbox", "-b:v", "7000000", "-tag:v", "hvc1"]));
    expect(videoArgs("h264_videotoolbox", { codec: "h264", bitrate: 10_000_000, draft: true })).toEqual(expect.arrayContaining(["-b:v", "5000000"]));
  });

  it("estimates the file size for the export dialog", () => {
    expect(estimateBytes(1920, 1080, 30, "recommended", "h264", 60)).toBe(Math.round((10_192_000 * 60) / 8));
  });
});

describe("the transcript is what the audience hears", () => {
  const script = "AI画图板，把 Codex 接进来了。2026 年见！";

  it("cuts a script into spoken words with the punctuation attached", () => {
    const units = scriptUnits("「你好」，GPT-4 和 3.5 版。");
    expect(units.map((u) => u.text)).toEqual(["「你", "好」，", "GPT-4", "和", "3.5", "版。"]);
    expect(units.map((u) => u.core)).toEqual(["你", "好", "gpt-4", "和", "3.5", "版"]);
    expect(spokenText(script)).toBe("ai画图板把codex接进来了2026年见");
  });

  it("spreads a script over where the voice has sound", () => {
    const words = spreadScript(script, [[200_000, 1_400_000], [1_800_000, 3_000_000]], 3_200_000);
    expect(words.map((w) => w.text).join("")).toBe(script.replace(/\s/g, ""));
    for (const [i, w] of words.entries()) {
      expect(w.end).toBeGreaterThan(w.start);
      if (i) expect(w.start).toBeGreaterThanOrEqual(words[i - 1]!.end - 1);
      // nothing lands in the silence between the two spans
      expect(w.start >= 1_400_000 && w.end <= 1_800_000).toBe(false);
    }
    expect(words[0]!.start).toBe(200_000);
    expect(words[words.length - 1]!.end).toBe(3_000_000);
  });

  it("aligns a script to what recognition heard, keeping the script's words", () => {
    // the recognizer misheard 画 as 化 and wrote the year in Chinese numerals
    const heard = [
      { start: 0, end: 300_000, text: "AI" }, { start: 300_000, end: 900_000, text: "化图板，" },
      { start: 1_000_000, end: 1_200_000, text: "把" }, { start: 1_200_000, end: 1_700_000, text: "Codex" },
      { start: 1_700_000, end: 2_300_000, text: "接进来了。" }, { start: 2_500_000, end: 3_300_000, text: "二零二六年见！" },
    ];
    const words = alignScript(script, heard, 3_400_000)!;
    expect(words.map((w) => w.text).join("")).toBe(script.replace(/\s/g, ""));
    const at = (t: string) => words.find((w) => w.text.startsWith(t))!;
    expect(at("把").start).toBe(1_000_000);
    expect(at("Codex").start).toBe(1_200_000);
    // the misheard 画 sits between its matched neighbours
    expect(at("画").start).toBeGreaterThanOrEqual(at("AI").end);
    expect(at("画").end).toBeLessThanOrEqual(at("图").start);
    expect(alignScript(script, [{ start: 0, end: 1_000_000, text: "完全不一样的话" }], 1_000_000)).toBeNull();
  });

  it("finds the voiced parts of a file and spreads a voiceover over them", async () => {
    const dir = await mkdtemp(join(tmpdir(), "aicut-vo-"));
    const wav = join(dir, "vo.wav");
    // 1 s tone, 0.6 s silence, 1 s tone
    await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=300:duration=1", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=0.6", "-f", "lavfi", "-i", "sine=frequency=300:duration=1",
      "-filter_complex", "[0][1][2]concat=n=3:v=0:a=1", "-ar", "48000", wav]);
    const spans = await soundSpans(wav, 2_600_000);
    expect(spans).toHaveLength(2);
    expect(spans[0]![1]).toBeGreaterThan(900_000);
    expect(spans[1]![0]).toBeLessThan(1_700_000);
    const asset = { id: "ast_vo_t", kind: "audio", role: "voice", name: "配音：测试.wav", path: wav, duration: 2_600_000, hasAudio: true, tags: ["AI 配音"], code: "第一句。第二句。" } as Asset;
    const r = await voiceoverWords(asset, asset.code!, { recognize: false });
    expect(r.aligned).toBe(false);
    expect(r.words.map((w) => w.text).join("")).toBe("第一句。第二句。");
    await rm(dir, { recursive: true, force: true });
  });

  const project = () => {
    const p = createProject("口播稿");
    const footage: Asset = { id: "ast_case", kind: "video", name: "案例.mp4", path: "/x/case.mp4", duration: 5_000_000, hasAudio: true, role: "footage", tags: [], words: [{ start: 0, end: 500_000, text: "案例原声。" }] };
    const talk: Asset = { id: "ast_talk", kind: "video", name: "口播.mp4", path: "/x/talk.mp4", duration: 5_000_000, hasAudio: true, role: "footage", tags: [] };
    const vo: Asset = { id: "ast_vo_1", kind: "audio", name: "配音：旁白01.wav", path: "/x/vo.wav", duration: 2_000_000, hasAudio: true, role: "voice", tags: ["AI 配音"], code: "大家好。", words: [{ start: 0, end: 400_000, text: "大" }, { start: 400_000, end: 800_000, text: "家" }, { start: 800_000, end: 1_200_000, text: "好。" }] };
    const old: Asset = { ...vo, id: "ast_vo_2", name: "配音：旁白02.wav", path: "/x/vo2.wav", code: "再见。", words: undefined };
    return applyOps(p, [
      { type: "addAssets", assets: [footage, talk, vo, old] },
      { type: "addClip", trackKind: "video", clip: { assetId: "ast_case", start: 0, duration: 2_000_000, volume: 0 } },
      { type: "addClip", trackKind: "video", clip: { assetId: "ast_talk", start: 2_000_000, duration: 2_000_000 } },
      { type: "addClip", trackKind: "voice", clip: { assetId: "ast_vo_1", start: 0, duration: 2_000_000 } },
      { type: "addClip", trackKind: "voice", clip: { assetId: "ast_vo_2", start: 4_000_000, duration: 2_000_000 } },
    ]);
  };

  it("leaves out footage used only for its picture, and labels AI voiceover text", () => {
    const p = project();
    const items = buildTranscript(p);
    const words = items.flatMap((i) => (i.type === "word" ? [i] : []));
    expect(words.map((i) => i.w.word.text).join("")).toBe("大家好。");
    expect(words[0]!.run).toBe("voiceover");
    expect(words.every((i) => i.w.voiceover)).toBe(true);
    expect(unrecognized(p).map((a) => a.id)).toEqual(["ast_talk"]);
    expect(untimedVoiceovers(p).map((a) => a.id)).toEqual(["ast_vo_2"]);
    expect(isVoiceover(p.assets.find((a) => a.id === "ast_case")!)).toBe(false);
    // muting the voice track takes the voiceover out too
    const voice = p.tracks.find((t) => t.kind === "voice")!;
    const muted = applyOps(p, [{ type: "updateTrack", trackId: voice.id, patch: { muted: true } }]);
    expect(buildTranscript(muted).filter((i) => i.type === "word")).toHaveLength(0);
  });

  it("asks once when a voiceover's text was changed, and not after 保持原声", () => {
    const p = project();
    const vo = p.assets.find((a) => a.id === "ast_vo_1")!;
    expect(isStale(vo)).toBe(false);
    const edited = { ...vo, words: vo.words!.map((w, i) => (i === 1 ? { ...w, text: "伙" } : w)) };
    expect(isStale(edited)).toBe(true);
    // 保持原声 adopts the changed text as the script
    const kept = applyOps(applyOps(p, [{ type: "updateAsset", assetId: vo.id, patch: { words: edited.words } }]), [{ type: "updateAsset", assetId: vo.id, patch: { code: "大伙好。" } }]).assets.find((a) => a.id === vo.id)!;
    expect(isStale(kept)).toBe(false);
  });

  it("changes the word in the caption line shown while it is spoken", () => {
    const p = applyOps(project(), [{ type: "addClip", trackKind: "caption", clip: { start: 0, duration: 1_500_000, text: "大家好", words: [{ t: 0, d: 400_000, text: "大家" }, { t: 400_000, d: 800_000, text: "好" }] } }]);
    const w: TWord = { key: "k", assetId: "ast_vo_1", index: 1, word: { start: 400_000, end: 800_000, text: "家" }, t0: 400_000, t1: 800_000, voiceover: true };
    const ops = captionTextOps(p, w, "伙");
    expect(ops).toHaveLength(1);
    const next = applyOps(p, ops).tracks.find((t) => t.kind === "caption")!.clips[0]!;
    expect(next.text).toBe("大伙好");
    expect(next.words?.[0]?.text).toBe("大伙");
    expect(captionTextOps(p, { ...w, t0: 3_000_000, t1: 3_400_000 }, "伙")).toHaveLength(0);
  });
});

describe("a running job is shown in one place", () => {
  const job = (id: string, kind: string, more: { awaited?: boolean; quiet?: boolean; status?: string } = {}) => ({ id, kind, status: "running", ...more });
  const jobs = { e: job("e", "render"), c: job("c", "analyze", { awaited: true }), m: job("m", "graphic"), q: job("q", "keywords", { quiet: true }), d: job("d", "audio", { status: "done" }) };
  const ids = (l: Array<{ id: string }>) => l.map((j) => j.id);
  const view = { cards: [] as string[], chatOpen: true, turnRunning: true };

  it("an open export card says it alone; folded, the top bar does", () => {
    const open = jobPlaces(jobs, { ...view, cards: ["e"] });
    expect(ids(open.chip)).toEqual(["q"]);
    expect(ids(open.chat)).toEqual(["m"]);
    expect(ids(jobPlaces(jobs, view).chip)).toEqual(["e", "q"]);
    // never in the chat's list, whoever started it
    expect(ids(jobPlaces(jobs, { ...view, turnRunning: false }).chat)).not.toContain("e");
  });

  it("what the AI is waiting on goes on its status line, not under 「后台同时在做」", () => {
    const places = jobPlaces(jobs, view);
    expect(places.turn?.id).toBe("c");
    expect(ids(places.chat)).toEqual(["m"]);
    // two at once: the line has room for one, the other stays listed
    const two = jobPlaces({ ...jobs, c2: job("c2", "enhance", { awaited: true }) }, view);
    expect(two.turn?.id).toBe("c");
    expect(ids(two.chat)).toEqual(["m", "c2"]);
    // no AI turn running: a tool someone called by hand, so it is plain background work
    const idle = jobPlaces(jobs, { ...view, turnRunning: false });
    expect(idle.turn).toBeNull();
    expect(ids(idle.chat)).toEqual(["c", "m"]);
  });

  it("with the chat folded everything is back in the top bar, except an open export card", () => {
    const places = jobPlaces(jobs, { ...view, chatOpen: false, cards: ["e"] });
    expect(places.turn).toBeNull();
    expect(places.chat).toEqual([]);
    expect(ids(places.chip)).toEqual(["c", "m", "q"]);
  });

  it("shows every running job somewhere, once", () => {
    for (const cards of [[], ["e"]]) for (const chatOpen of [true, false]) for (const turnRunning of [true, false]) {
      const p = jobPlaces(jobs, { cards, chatOpen, turnRunning });
      const shown = [...ids(p.chip), ...ids(p.chat), ...(p.turn ? [p.turn.id] : []), ...cards];
      expect(shown.sort()).toEqual(["c", "e", "m", "q"]);
    }
  });

  it("the server says a job is awaited only while a tool call sits on it", async () => {
    const queue = new Jobs();
    const seen: Array<boolean | undefined> = [];
    let finish = () => {};
    const j = queue.start("prj_1", "analyze", "出片体检", () => new Promise<void>((done) => { finish = done; }));
    queue.on("job", (e: { id: string; awaited?: boolean }) => { if (e.id === j.id) seen.push(e.awaited); });
    // not waiting at all (wait: false): it never counts
    await queue.settle(j.id, 0);
    expect(seen).toEqual([]);
    // the AI gave up waiting: it is background work again
    await queue.settle(j.id, 5);
    expect(seen).toEqual([true, undefined]);
    expect(queue.list("prj_1")[0]).not.toHaveProperty("awaited");
    const waiting = queue.settle(j.id, 60_000);
    expect(queue.list("prj_1")[0]).toMatchObject({ awaited: true });
    finish();
    const done = await waiting;
    expect(done.status).toBe("done");
    // it is for the page: what a tool hands the AI stays as it was
    expect(done).not.toHaveProperty("awaited");
  });
});

describe("cutting like 剪映", () => {
  const talk: Asset = { id: "a1", kind: "video", name: "t.mp4", path: "/t.mp4", duration: 60 * US, width: 1920, height: 1080, hasAudio: true, role: "footage", tags: [] };
  const base = applyOps(createProject("剪"), [
    { type: "addAssets", assets: [talk] },
    { type: "addClip", trackKind: "video", clip: { id: "v1", assetId: "a1", start: 0, duration: 10 * US } },
    { type: "addClip", trackKind: "video", clip: { id: "v2", assetId: "a1", in: 10 * US, start: 10 * US, duration: 10 * US } },
    { type: "addClip", trackKind: "text", clip: { id: "t1", start: 2 * US, duration: 6 * US, text: "标题" } },
  ]);
  const at = (playhead: number, selection: string[] = []) => ({ project: base, playhead: playhead * US, selection });
  const span = (p: typeof base, id: string) => { const c = findClip(p, id)?.clip; return c && [c.start / US, (c.start + c.duration) / US]; };

  it("splits what is selected, else everything under the playhead; ⌘⇧B ignores the selection", () => {
    expect(splitOps(at(4)).map((o) => o.clipId).sort()).toEqual(["t1", "v1"]);
    expect(splitOps(at(4, ["t1"])).map((o) => o.clipId)).toEqual(["t1"]);
    expect(splitOps(at(4, ["t1"]), true).map((o) => o.clipId).sort()).toEqual(["t1", "v1"]);
    expect(splitOps(at(10))).toEqual([]);
  });

  it("selects the part after the cut, so 删除 takes it next", () => {
    const state = at(4);
    const ops = splitOps(state);
    const cut = applyOps(base, ops);
    // nothing was selected: the main picture's part; deleting it ripples every track anyway
    const parents = selectAfterSplit(state, ops);
    expect(parents).toEqual(["v1"]);
    const [right] = rightParts(cut, parents, 4 * US);
    expect(span(cut, right!)).toEqual([4, 10]);
    expect(deleteOps({ project: cut, playhead: 4 * US, selection: [right!] }, false)).toEqual([{ type: "removeClips", clipIds: [right], ripple: true }]);
    // what was selected stays what is selected
    expect(selectAfterSplit(at(4, ["t1"]), splitOps(at(4, ["t1"])))).toEqual(["t1"]);
    // no main picture under the playhead: every part that was cut
    const textOnly = applyOps(base, [{ type: "removeClips", clipIds: ["v1"] }]);
    const s2 = { project: textOnly, playhead: 4 * US, selection: [] };
    expect(selectAfterSplit(s2, splitOps(s2))).toEqual(["t1"]);
    // the project has not come back yet: the part is not there
    expect(rightParts(base, ["v1"], 4 * US)).toEqual([]);
  });

  it("Q and W take off what is left or right of the playhead, closing the gap on the main picture", () => {
    const left = applyOps(base, trimOps(at(4, ["v1"]), "left"));
    expect(span(left, "v1")).toEqual([0, 6]);
    expect(findClip(left, "v1")!.clip.in).toBe(4 * US);
    expect(span(left, "v2")).toEqual([6, 16]);
    const right = applyOps(base, trimOps(at(4, ["v1"]), "right"));
    expect(span(right, "v1")).toEqual([0, 4]);
    expect(span(right, "v2")).toEqual([4, 14]);
    // nothing selected: the main picture under the playhead
    expect(trimOps(at(14), "left")).toEqual([{ type: "rippleDelete", range: { start: 10 * US, end: 14 * US } }]);
    // the playhead stays on the cut: closing the gap on the left moves the cut back
    expect(playheadAfterTrim(trimOps(at(14), "left"), 14 * US)).toBe(10 * US);
    expect(playheadAfterTrim(trimOps(at(14), "right"), 14 * US)).toBe(14 * US);
    expect(playheadAfterTrim(trimOps(at(4, ["t1"]), "left"), 4 * US)).toBe(4 * US);
  });

  it("a text or overlay is only trimmed: nothing else moves", () => {
    const left = applyOps(base, trimOps(at(4, ["t1"]), "left"));
    expect(span(left, "t1")).toEqual([4, 8]);
    expect(span(left, "v1")).toEqual([0, 10]);
    const right = applyOps(base, trimOps(at(4, ["t1"]), "right"));
    expect(span(right, "t1")).toEqual([2, 4]);
    expect(span(right, "v2")).toEqual([10, 20]);
  });

  it("does nothing where there is nothing to cut", () => {
    expect(trimOps(at(10), "left")).toEqual([]);
    expect(trimOps(at(30), "right")).toEqual([]);
    expect(trimOps(at(4, ["v2"]), "left")).toEqual([]);
  });

  it("↑ and ↓ jump between the clips' edges", () => {
    expect(cutPoint(base, 4 * US, 1)).toBe(8 * US);
    expect(cutPoint(base, 4 * US, -1)).toBe(2 * US);
    expect(cutPoint(base, 10 * US, 1)).toBe(20 * US);
    expect(cutPoint(base, 0, -1)).toBeNull();
    expect(cutPoint(base, 20 * US, 1)).toBeNull();
  });
});

describe("two caption lines in any two languages, each with its own font (2026-11-12)", () => {
  it("knows the writing system of a language", () => {
    expect(["zh", "zh-Hant", "en", "de", "fr", "vi", "ru", "tr", "ar", "fa", "ur", "he", "ja", "ko", "th", "hi"].map(scriptOf)).toEqual([
      "han", "han", "latin", "latin", "latin", "latin", "latin", "latin", "arabic", "arabic", "arabic", "hebrew", "japanese", "korean", "thai", "devanagari",
    ]);
  });

  it("gives a Chinese line the style's font and a Western line its own; unset follows the template", () => {
    const style = { font: "Kaiti SC", fonts: { latin: "Noto Serif SC Variable" } };
    expect(lineFont(style, "zh")).toBe("Kaiti SC");
    expect(lineFont(style, "en")).toBe("Noto Serif SC Variable");
    expect(lineFont(style, "de")).toBe("Noto Serif SC Variable");
    expect(lineFont(style, "ja")).toBeNull();
    expect(lineFont({ font: "Noto Sans SC" }, "zh")).toBeNull();
    expect(lineFont({ font: "Kaiti SC", fonts: { latin: "auto" } }, "en")).toBeNull();
  });

  it("offers for a writing system only fonts that have it, and only bundled ones outside Chinese", () => {
    const latin = fontsFor("latin");
    expect(latin.map((f) => f.name)).toEqual(expect.arrayContaining(["Noto Sans", "Inter", "Montserrat", "Playfair Display", "Caveat"]));
    expect(latin.map((f) => f.name)).not.toContain("苹方");
    expect(latin.every((f) => f.bundled)).toBe(true);
    expect(fontsFor("han").map((f) => f.name)).toContain("苹方");
    expect(CAPTION_FONTS.filter((f) => !f.bundled).every((f) => (f.scripts ?? ["han"]).join() === "han")).toBe(true);
  });

  it("knows which languages a Western font has no letters for", () => {
    const font = (name: string) => CAPTION_FONTS.find((f) => f.name === name)!;
    expect(fontGaps(font("Noto Sans"), ["en", "de", "fr", "vi", "ru", "el"])).toEqual([]);
    expect(fontGaps(font("Bebas Neue"), ["en", "ru", "vi", "el"])).toEqual(["ru", "vi", "el"]);
    expect(fontGaps(font("Anton"), ["de", "uk", "vi"])).toEqual(["uk"]);
    expect(fontGaps(font("Caveat"), ["vi", "ru"])).toEqual(["vi"]);
  });

  it("draws the second line at the project's ratio, each line in its own font", () => {
    expect(secondLineScale({})).toBe(0.62);
    expect(secondLineScale({ captionSecondScale: 0.75 })).toBe(0.75);
    const clip: Clip = { id: "c1", start: 0, duration: 2_000_000, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, text: "林夏写了这封信", translations: { en: "Lin wrote this letter", de: "Lin schrieb diesen Brief" } };
    const style = TextStyle.parse({ font: "Kaiti SC", fonts: { latin: "Noto Serif SC Variable" } });
    const draw = (lines: string[], secondScale?: number) => renderToStaticMarkup(createElement(CaptionView, { clip, tpl: templateById("classic"), style, lines, sourceLang: "zh", t: 1_000_000, px: 40, secondScale }));
    const enDe = draw(["en", "de"], 0.75);
    expect(enDe).toContain("Lin schrieb");
    expect(enDe).toMatch(/font-size:0\.75em[^"]*font-family:&quot;Noto Serif SC Variable&quot;/);
    expect(enDe).not.toContain("Kaiti SC");
    const zhEn = draw(["src", "en"]);
    expect(zhEn).toContain("font-family:&quot;Kaiti SC&quot;");
    expect(zhEn).toContain("font-size:0.62em");
    // no Western pick: the bundled Western font of the template's kind, never a Mac one
    const plain = renderToStaticMarkup(createElement(CaptionView, { clip, tpl: templateById("classic"), style: TextStyle.parse({}), lines: ["src", "en"], sourceLang: "zh", t: 1_000_000, px: 40 }));
    expect(plain).toMatch(/font-size:0\.62em[^"]*font-family:&quot;Noto Sans Variable&quot;/);
  });

  it("lets each line be any language the project has", () => {
    const options = lineOptions("zh", ["en", "de"]);
    expect(options).toEqual([{ value: "src", label: "原文（中文）" }, { value: "en", label: "英语" }, { value: "de", label: "德语" }]);
    expect(lineOptions("en", [])).toEqual([{ value: "src", label: "原文（英语）" }]);
    // two lines: the second is the first other language
    expect(twoLines(["en"], options)).toEqual(["en", "src"]);
    expect(twoLines(["src"], options)).toEqual(["src", "en"]);
    expect(twoLines(["src"], lineOptions("zh", []))).toBeNull();
    // picking the other line's language swaps them
    expect(setTop(["en", "de"], "de")).toEqual(["de", "en"]);
    expect(setTop(["en", "de"], "src")).toEqual(["src", "de"]);
    expect(setTop(["en"], "de")).toEqual(["de"]);
    expect(setBottom(["en", "de"], "src")).toEqual(["en", "src"]);
    expect(setBottom(["en", "de"], "en")).toEqual(["de", "en"]);
  });

  it("asks for a font for each writing system the project's languages use", () => {
    expect(projectScripts("zh", ["en", "de", "ja"])).toEqual(["han", "latin", "japanese"]);
    expect(projectScripts("en", ["de"])).toEqual(["latin"]);
  });
});

describe("how long captions stay says what it did", () => {
  const cap = (id: string, from: number, to: number): Clip => ({ id, start: from * US, duration: (to - from) * US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, text: "字幕" });

  it("counts the lines that changed and about how much", () => {
    expect(holdSummary([cap("a", 0, 1.5), cap("b", 4, 5)], [cap("a", 0, 2.1), cap("b", 4, 5.6)], "read")).toBe("多停一会儿：改了 2 条，平均每条多留 0.6 秒");
    expect(holdSummary([cap("a", 0, 2.1)], [cap("a", 0, 1.5)], "speech")).toBe("跟着说话：改了 1 条，平均每条少留 0.6 秒");
  });

  it("the 剪映 draft takes the same longer lines as the preview and the video (they all read the clip times)", () => {
    const p0 = applyOps(createProject("没有人声"), [{ type: "addClip", trackKind: "text", clip: { start: 0, duration: 12 * US, text: "画面" } }]);
    const track = p0.tracks.find((t) => t.kind === "caption")!;
    const p1 = { ...p0, tracks: p0.tracks.map((t) => (t.id === track.id ? { ...t, clips: [cap("a", 0, 1.5), cap("b", 4, 5)] } : t)) };
    const p2 = applyOps(p1, [{ type: "setCaptionHold", mode: "read" }]);
    const info = buildDraftInfo(p2, "D", "/tmp/d", "5.9.0") as { tracks: Array<{ type: string; segments: Array<{ target_timerange: { start: number; duration: number } }> }> };
    // 剪映 files text tracks as "mixed": every segment, the 12 s title included
    const shown = info.tracks.flatMap((t) => t.segments.map((g) => [g.target_timerange.start / US, (g.target_timerange.start + g.target_timerange.duration) / US]));
    expect(shown).toEqual(expect.arrayContaining([[0, 2.1], [4, 5.6]]));
  });

  it("says why when nothing changed", () => {
    const touching = [cap("a", 0, 1), cap("b", 1, 2), cap("c", 2, 3)];
    expect(holdSummary(touching, touching, "read")).toBe("多停一会儿：每条字幕后面都紧接着下一条，没有空可以多留");
    expect(holdSummary([cap("a", 0, 2)], [cap("a", 0, 2)], "speech")).toBe("跟着说话：字幕已经是这样排的，没有要改的");
  });
});

describe("right-click menus stay in the window", () => {
  it("opens down and right when there is room, up / left near the edges, and never off screen", () => {
    expect(menuPlace(100, 100, 200, 300, 1440, 900)).toEqual({ x: 100, y: 100 });
    // clicked near the bottom (a clip on the lowest track): it opens upward from the pointer
    expect(menuPlace(500, 880, 240, 300, 1440, 900)).toEqual({ x: 500, y: 580 });
    // near the right edge: it opens to the left
    expect(menuPlace(1400, 100, 240, 300, 1440, 900)).toEqual({ x: 1160, y: 100 });
    // taller than the room above and below: pinned 8 px from the top (it scrolls)
    expect(menuPlace(500, 450, 240, 1000, 1440, 900).y).toBe(8);
  });
});

describe("captions split by meaning", () => {
  /** words as offline recognition gives Chinese: a character each, punctuation attached, Latin words whole; `|` = a 1 s pause */
  const words = (text: string, start = 0): LineWord[] => {
    const out: LineWord[] = [];
    let t = start;
    for (const [tok] of text.matchAll(/\||[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*|[^A-Za-z0-9\s|]/g)) {
      if (tok === "|") { t += 1_000_000; continue; }
      if (!/[\p{L}\p{N}]/u.test(tok) && out.length) { out[out.length - 1]!.text += tok; continue; }
      const latin = /^[A-Za-z0-9]/.test(tok) && /[A-Za-z0-9]$/.test(out[out.length - 1]?.text ?? "");
      out.push({ s: t, e: t + 180_000, text: latin ? ` ${tok}` : tok });
      t += 200_000;
    }
    return out;
  };
  const lines = (text: string, maxChars = 16) => captionLines(words(text), { maxChars }).map((l) => l.map((w) => w.text).join(""));

  it("keeps a sentence that fits on one line whole — no scraps after punctuation", () => {
    expect(lines("看员工到底怎么干活。")).toEqual(["看员工到底怎么干活。"]);
    expect(lines("所以，企业不需要FDE？")).toEqual(["所以，企业不需要FDE？"]);
    expect(lines("是……只会交工具的——")).toEqual(["是……只会交工具的——"]);
  });

  it("splits a long sentence at the comma nearest its middle, never inside a word or across sentences", () => {
    expect(lines("你要的如果就是一个工具、一个智能体，那其实不需要FDE。")).toEqual(["你要的如果就是一个工具、", "一个智能体，那其实不需要FDE。"]);
    expect(lines("交了一套挺完善的Skill，后来一问，根本没人用。")).toEqual(["交了一套挺完善的Skill，", "后来一问，根本没人用。"]);
  });

  it("without a comma, splits between words and leaves no piece of a few characters", () => {
    const got = lines("我们发现很多企业其实并不缺工具而是缺一个真正懂业务的人。");
    expect(got.length).toBe(2);
    for (const l of got) expect(lineWidth(l)).toBeGreaterThanOrEqual(5);
    const joined = got.join("|");
    for (const w of ["企业", "工具", "真正", "业务", "其实"]) expect(joined).not.toContain(`${w[0]}|${w[1]}`);
  });

  it("lets a short whole clause stand, but never a scrap; one caption on two lines only when nothing else works", () => {
    // 「终于上线」 is a whole clause: fine on its own
    expect(lines("这个功能我们已经做了三个月了，终于上线。")).toEqual(["这个功能我们已经做了三个月了，", "终于上线。"]);
    // a phrase cut in two is not: the comma nearest the middle would leave the second half too long to fit
    expect(lines("企业缺的从来不是AI，是有人蹲进他的业务里，看员工到底怎么干活、卡在哪、用没用、有没有结果。", 12))
      .toEqual(["企业缺的从来不是AI，", "是有人蹲进他的业务里，", "看员工到底怎么干活、", "卡在哪、用没用、", "有没有结果。"]);
    // rhythm, not parallel: 「工具交了，钱也收了」 is not built alike enough to go one clause a line
    expect(lines("工具交了，钱也收了。")).toEqual(["工具交了，钱也收了。"]);
    // English splits between words, evenly
    expect(lines("Anthropic Claude Code Codex Cursor Windsurf")).toEqual(["Anthropic Claude Code", " Codex Cursor Windsurf"]);
    // nowhere to split (one long word): one caption, two lines on screen
    expect(lines("Supercalifragilisticexpialidocious")).toEqual(["Supercalifragilisticexpialidocious"]);
  });

  it("puts parallel phrases one per line, and starts anew after a long pause", () => {
    expect(lines("看得懂素材，听得懂需求，做得出好片，还能自己检查。")).toEqual(["看得懂素材，", "听得懂需求，", "做得出好片，", "还能自己检查。"]);
    expect(lines("第一件事是看素材|第二件事是写文案")).toEqual(["第一件事是看素材", "第二件事是写文案"]);
  });

  it("holds 16 characters a line in landscape and 12 in portrait", () => {
    expect(captionChars({ width: 1920, height: 1080 })).toBe(16);
    expect(captionChars({ width: 1080, height: 1920 })).toBe(12);
    const portrait = lines("你要的如果就是一个工具、一个智能体，那其实不需要FDE。", 12);
    for (const l of portrait) expect(lineWidth(l)).toBeLessThanOrEqual(12);
    expect(lineWidth("FDE。")).toBeCloseTo(1.65);
  });

  it("carries emphasis to re-split lines when the word is still there", () => {
    const old = [{ start: 0, end: 2_000_000, keywords: ["智能体", "工具"] }, { start: 5_000_000, end: 6_000_000, keywords: ["FDE"] }];
    expect(carryKeywords(old, 1_000_000, 3_000_000, "一个智能体，那其实")).toEqual(["智能体"]);
    expect(carryKeywords(old, 3_000_000, 4_000_000, "工具")).toBeUndefined();
  });
});
