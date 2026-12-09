#!/usr/bin/env node
// 开发用样板数据：往一个开发数据目录里种切片台、混剪台、包装台各一份「走到最后一步」的任务，每一步都能直接打开看
// （界面审视用：工作台后面的步骤以前从来没截到过）。
//
// 用法：npx tsx scripts/dev-seed.mjs <数据目录>（要 tsx：服务端代码用了 node 自己剥不掉的 TS 写法）
//   npx tsx scripts/dev-seed.mjs .aicut-dev/home-seed
// 然后用这个目录起开发后端（AICUT_HOME=<数据目录>），打开下面打印出来的地址。
//
// 只认 .aicut-dev/ 下的目录或系统临时目录；别的路径（包括安装版数据目录和客户目录）一律拒绝。
// 不调 AI、不下载模型、不花钱：素材是 ffmpeg 现生成的测试图和提示音（应用自带的 ffmpeg 是 LGPL 版，没有 libx264，用 VideoToolbox 编码），识别结果、候选、方案、AI 标签都是写好的；
// 混剪台的镜头切分和缩略图走它自己的分析（只用 ffmpeg）。客户素材和个人素材不进来。
// 要真跑一遍才有的状态（正在做的任务、AI 真给的回答、生成的配乐）不造，见文末 NOT_SEEDED。
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";

const arg = process.argv[2];
if (!arg) {
  console.error("用法：npx tsx scripts/dev-seed.mjs <数据目录>，比如 npx tsx scripts/dev-seed.mjs .aicut-dev/home-seed");
  process.exit(2);
}
const ROOT = resolve(arg);
const under = (dir, base) => dir === base || dir.startsWith(base + sep);
const tmp = [tmpdir(), realpathSync(tmpdir())];
if (!ROOT.split(sep).includes(".aicut-dev") && !tmp.some((t) => under(ROOT, t))) {
  console.error(`只能种进 .aicut-dev/ 下的开发数据目录或系统临时目录，这个不是：${ROOT}`);
  process.exit(2);
}
mkdirSync(ROOT, { recursive: true });
// seeded once already: a second run would add a second copy of everything; say where it is instead
const MARK = join(ROOT, "seed.json");
if (existsSync(MARK)) {
  console.log(`这个目录已经种过了（${MARK}），要重种就删掉这个目录再跑。地址：`);
  console.log(JSON.parse(readFileSync(MARK, "utf8")).urls.join("\n"));
  process.exit(0);
}
// the app's modules read the data folder when they load: set it first
process.env.AICUT_HOME = ROOT;

const { FFMPEG, probe } = await import("../src/server/media.ts");
const { run } = await import("../src/server/process.ts");
const { ProjectStore } = await import("../src/server/store.ts");
const clips = {
  ...(await import("@aicut/workbench/clips/model.ts")),
  ...(await import("@aicut/workbench/clips/store.ts")),
};
const remix = {
  ...(await import("@aicut/workbench/remix/backend/analyze.ts")),
  ...(await import("@aicut/workbench/remix/engine/presets.ts")),
};
// the workbenches by their alias (tsconfig paths: private/workbenches first, then src/workbenches; tsx reads them)
const pkg = await import("@aicut/workbench/package/plan.ts");

const US = 1_000_000;
const now = new Date().toISOString();
const MEDIA = join(ROOT, "seed-media");
mkdirSync(MEDIA, { recursive: true });
const wb = (id) => join(ROOT, "workbenches", id);

// ---------- media: test patterns and a tone, made here ----------

async function ffmpeg(args, out) {
  if (existsSync(out)) return out;
  const r = await run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args, out]);
  if (r.code !== 0) throw new Error(`ffmpeg 没做出 ${out}：${r.stderr.slice(-400)}`);
  return out;
}
const video = (name, src, seconds, size, hz = 330) => ffmpeg(["-f", "lavfi", "-i", `${src}=size=${size}:rate=30:duration=${seconds}`, "-f", "lavfi", "-i", `sine=frequency=${hz}:duration=${seconds}`, "-shortest", "-c:v", "h264_videotoolbox", "-b:v", "2M", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k"], join(MEDIA, name));
/** three different patterns back to back: the 混剪台 analysis finds three shots */
const cuts = (name, sources, each, size) => ffmpeg([
  ...sources.flatMap((s) => ["-f", "lavfi", "-i", `${s}=size=${size}:rate=30:duration=${each}`]),
  "-f", "lavfi", "-i", `sine=frequency=440:duration=${each * sources.length}`,
  "-filter_complex", `${sources.map((_, i) => `[${i}:v]`).join("")}concat=n=${sources.length}:v=1:a=0[v]`,
  "-map", "[v]", "-map", `${sources.length}:a`, "-shortest", "-c:v", "h264_videotoolbox", "-b:v", "2M", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k",
], join(MEDIA, name));
const still = (name, src, size) => ffmpeg(["-f", "lavfi", "-i", `${src}=size=${size}`, "-frames:v", "1"], join(MEDIA, name));

console.log("生成测试素材…");
const talkPath = await video("访谈-测试图.mp4", "testsrc2", 75, "1280x720");
const verticalPath = await video("竖版样片.mp4", "testsrc2", 12, "720x1280", 523);
const coverPath = await still("封面.png", "testsrc2", "720x1280");
const remixPaths = [
  await cuts("素材-开箱.mp4", ["testsrc2", "smptebars", "rgbtestsrc"], 4, "1280x720"),
  await cuts("素材-上手.mp4", ["pal100bars", "testsrc", "smptehdbars"], 4, "1280x720"),
  await cuts("素材-细节.mp4", ["yuvtestsrc", "testsrc2", "pal75bars"], 4, "1280x720"),
  await cuts("素材-场景.mp4", ["pal75bars", "rgbtestsrc", "testsrc"], 4, "1280x720"),
];

// ---------- the words of the talk (75 s): written, not recognized ----------

const LINES = [
  "大家好，今天聊聊普通人怎么用 AI 提高效率。", "很多人一上来就背提示词，其实方向错了。", "第一件事，是把你每天重复的工作列出来。",
  "比如写周报、整理会议纪要、回复客户的常见问题。", "第二件事，挑一件最烦的，让 AI 先做八十分。", "剩下的二十分，你来改，这样最省时间。",
  "我自己试了三个月，写周报从一小时变成十五分钟。", "第三件事，把好用的做法存下来，下次直接用。", "有人问，会不会被 AI 取代？",
  "我的看法是，会用 AI 的人，会取代不会用的人。", "最后给一个建议：每周只学一个新用法。", "坚持一个月，你会发现自己快了很多。",
  "好，今天就聊到这里，我们下期见。",
];
function talkWords(total) {
  const words = [];
  const per = total / LINES.length;
  LINES.forEach((line, i) => {
    const parts = line.match(/.{1,3}/gu) ?? [line];
    const step = (per * 0.9) / parts.length;
    parts.forEach((text, k) => {
      const start = Math.round(i * per + k * step);
      words.push({ start, end: Math.round(start + step * 0.95), text });
    });
  });
  return words;
}
const at = (i) => Math.round(i * ((75 * US) / LINES.length));

// ---------- 切片台 ----------

async function seedClips() {
  const talk = await probe(talkPath, "footage");
  const store = new clips.SessionStore(wb("clips"));
  const s = await store.create("样板：普通人怎么用 AI 提效（访谈）");
  const words = talkWords(talk.duration);
  await store.saveWords(s.id, "src_talk", words);
  const seg = (id, a, b, label = "") => ({ id, sourceId: "src_talk", start: at(a), end: at(b), label });
  const chapters = [
    { id: "ch_1", sourceId: "src_talk", start: at(0), end: at(4), title: "别先背提示词", summary: "方向比技巧重要：先列出重复的工作。", keywords: ["提示词", "重复工作"], quotes: ["很多人一上来就背提示词，其实方向错了。"] },
    { id: "ch_2", sourceId: "src_talk", start: at(4), end: at(8), title: "让 AI 先做八十分", summary: "挑最烦的一件，AI 打底，人来收尾。", keywords: ["八十分", "周报"], quotes: ["写周报从一小时变成十五分钟。"] },
    { id: "ch_3", sourceId: "src_talk", start: at(8), end: at(13), title: "会不会被取代", summary: "会用 AI 的人取代不会用的人；每周学一个新用法。", keywords: ["取代", "每周一个"], quotes: ["会用 AI 的人，会取代不会用的人。"] },
  ];
  const score = (a, b, c, d) => ({ standalone: a, hook: b, density: c, emotion: d });
  const candidates = [
    { id: "cd_1", family: "short", title: "别再背提示词了", hook: "很多人一上来就背提示词，其实方向错了。", summary: "方向比技巧重要", reason: "反常识，开头抓人", segments: [seg("sg_1", 1, 3)], scores: score(9, 9, 7, 7), total: 8.3, tags: ["AI 精选"], chapterIds: ["ch_1"] },
    { id: "cd_2", family: "short", title: "周报一小时变十五分钟", hook: "我自己试了三个月……", summary: "一个具体的数字", reason: "有数字，可信", segments: [seg("sg_2", 4, 7)], scores: score(8, 8, 8, 6), total: 7.6, tags: [], chapterIds: ["ch_2"] },
    { id: "cd_3", family: "short", title: "会用 AI 的人取代不会用的", hook: "有人问，会不会被 AI 取代？", summary: "金句", reason: "情绪强，适合结尾", segments: [seg("sg_3", 8, 10)], scores: score(7, 8, 6, 9), total: 7.4, tags: ["需检查：开头太短"], chapterIds: ["ch_3"] },
    { id: "cd_4", family: "long", title: "普通人 AI 提效三件事（完整版）", hook: "今天聊聊普通人怎么用 AI 提高效率。", summary: "从列清单到存做法", reason: "讲完一个完整话题", segments: [seg("sg_4", 0, 13)], scores: score(9, 6, 8, 6), total: 7.2, tags: [], chapterIds: ["ch_1", "ch_2", "ch_3"] },
    { id: "cd_5", family: "long", title: "合集：三个省时间的做法", hook: "第一件事……", summary: "跨段拼接", reason: "围绕同一主题的三段", segments: [seg("sg_5a", 2, 3, "列出来"), seg("sg_5b", 4, 6, "先做八十分"), seg("sg_5c", 7, 8, "存下来")], scores: score(8, 7, 9, 5), total: 7.1, tags: [], chapterIds: ["ch_1", "ch_2"] },
  ].map((c) => clips.Candidate.parse(c));
  const plan = (id, c, extra = {}) => clips.ClipPlan.parse({ id, candidateId: c.id, family: c.family, title: c.title, hook: c.hook, segments: c.segments.map((x) => ({ ...x, id: `${id}_${x.id}` })), ...extra });
  const sample = { path: verticalPath, cover: coverPath, seconds: 12, at: now, qaOk: true, qa: [] };
  const plans = [
    plan("cl_1", candidates[0], { sample, approved: true }),
    plan("cl_2", candidates[1], { sample: { ...sample, qaOk: false, qa: ["开头 3 秒没有字幕"] } }),
    plan("cl_3", candidates[4], { order: "ai" }),
  ];
  // one export batch, its files inside the data folder
  const folder = join(wb("clips"), "exports", "ex_seed1");
  mkdirSync(folder, { recursive: true });
  const exVideo = join(folder, "别再背提示词了.mp4");
  const exCover = join(folder, "别再背提示词了.png");
  const exSrt = join(folder, "别再背提示词了.srt");
  copyFileSync(verticalPath, exVideo);
  copyFileSync(coverPath, exCover);
  writeFileSync(exSrt, "1\n00:00:00,000 --> 00:00:03,000\n很多人一上来就背提示词\n");
  const manifest = join(folder, "manifest.json");
  writeFileSync(manifest, JSON.stringify({ clips: ["cl_1"] }, null, 2));
  await store.update(s.id, (x) => {
    x.kind = "interview";
    x.goal = "面向想入门 AI 的职场人，多切实操方法";
    x.sources.push(clips.Source.parse({ id: "src_talk", path: talkPath, name: "访谈-测试图.mp4", duration: talk.duration, width: talk.width, height: talk.height, fps: 30, hasAudio: true, transcript: { status: "done", words: words.length, reused: null, error: null }, audio: { floorDb: -60, speechDb: -18, bed: false, gaps: 8, music: 0 }, sound: { status: "unavailable", music: null } }));
    x.analysis = clips.Analysis.parse({ status: "done", engine: "ai", chapters, candidates, at: now, note: "样板数据：章节和候选是写好的，不是 AI 给的" });
    x.clips = plans;
    x.exports = [clips.ExportRecord.parse({ id: "ex_seed1", at: now, folder, delivered: null, deliveryError: null, manifest, clips: [{ clipId: "cl_1", title: "别再背提示词了", video: exVideo, srt: exSrt, cover: exCover, projectId: "", duration: 12, qaOk: true, draft: null }] })];
    x.step = 5;
  });
  return s.id;
}

// ---------- 混剪台 ----------

const TAGS = [
  ["开箱：手拿包装盒", "包装盒", "打开", "样板产品", "期待", "近景", "hook"],
  ["产品放在桌面上", "产品", "静置", "样板产品", "干净", "特写", "selling"],
  ["手指点按屏幕", "手", "点按", "样板产品", "专注", "特写", "proof"],
  ["在办公桌前使用", "人物", "使用", "样板产品", "轻松", "中景", "scene"],
  ["细节：接口和按键", "产品", "旋转", "样板产品", "精致", "微距", "selling"],
  ["对比旧款", "两台设备", "并排", "样板产品", "对比", "全景", "pain"],
];
async function seedRemix() {
  const root = wb("remix");
  const id = "rmx_seedtest";
  const materials = [];
  const shots = [];
  for (const path of remixPaths) {
    const m = await remix.probeMaterial(path, MEDIA);
    const r = await remix.analyzeMaterial(m, root);
    const sharp = r.shots.map((x) => x.sharpness).sort((a, b) => a - b);
    const found = remix.finishShots(m, r.shots, sharp[Math.floor(sharp.length / 2)] || 1);
    materials.push({ ...m, status: "ready", cacheKey: r.cacheKey, ...(r.sprite ? { sprite: r.sprite } : {}), sounds: "none" });
    shots.push(...found);
  }
  shots.forEach((s, i) => {
    const [desc, subject, action, product, mood, shotType, best] = TAGS[i % TAGS.length];
    const roles = Object.fromEntries(["hook", "pain", "selling", "proof", "scene", "cta"].map((r) => [r, r === best ? 0.9 : 0.3]));
    s.ai = { desc, subject, action, product, mood, shotType, roles };
  });
  const brief = remix.defaultBrief("ecommerce", 6);
  const roles = ["hook", "selling", "proof", "cta"];
  const variant = (index, opts) => {
    const pick = [0, 1, 2, 3].map((k) => shots[(index * 2 + k * 3) % shots.length]);
    let t = 0;
    const slots = pick.map((s, k) => {
      const duration = Math.min(2 * US, s.end - s.start);
      const slot = { sectionIndex: k, role: roles[k], shotId: s.id, materialId: s.materialId, start: t, duration, in: s.start, speed: 1, beats: 4, reason: "样板数据" };
      t += duration;
      return slot;
    });
    const titles = ["这台小东西，让我每天省一小时", "别再买错了：三个细节先看", "上手三天的真实感受", "办公桌上最常用的一件", "对比旧款，差在哪", "值不值得买，看这一条"];
    return {
      id: `v_seed${index}`, index, seed: index * 7, status: "done", selected: opts.selected ?? true, sample: opts.sample ?? false,
      slots, duration: t, bodyDuration: t, hookTitle: titles[(index - 1) % titles.length],
      texts: [{ start: 0, duration: 2 * US, text: titles[(index - 1) % titles.length], kind: "hook" }],
      script: [], captionTemplate: "bar", pacing: "medium", similarity: 0.2 + index * 0.03,
      explanation: ["开头用开箱镜头", "中段两处卖点", "结尾行动号召"],
      render: { path: verticalPath, duration: 12 * US, quality: opts.sample ? "preview" : "final", at: now, version: 1, qa: { ok: index !== 5, checks: index === 5 ? [{ name: "开头", ok: false, detail: "开头 1 秒是黑屏" }] : [] } },
    };
  };
  const variants = [
    variant(1, { sample: true }), variant(2, { sample: true }), variant(3, { sample: true }),
    variant(4, {}), variant(5, {}), variant(6, { selected: false }),
  ];
  const session = {
    id, name: "样板：桌面小设备 · 6 条带货", createdAt: now, updatedAt: now, step: 5,
    roots: [MEDIA], materials, shots, brief, variants, approved: true, pinnedHooks: [], exports: [],
  };
  mkdirSync(join(root, "sessions", id), { recursive: true });
  writeFileSync(join(root, "sessions", `${id}.json`), JSON.stringify(session, null, 2));
  return id;
}

// ---------- 包装台 ----------

async function seedPackage() {
  const store = new ProjectStore(join(ROOT, "projects"));
  const p = await store.create("样板：三分钟讲清 AI 提效", { width: 1280, height: 720, fps: 30 });
  const asset = { ...(await probe(talkPath, "footage")), words: talkWords(75 * US) };
  const done = await store.edit(p.id, [
    { type: "addAssets", assets: [asset] },
    { type: "addClip", trackKind: "video", clip: { id: "c_talk", assetId: asset.id, start: 0, duration: asset.duration } },
  ], { author: "user", label: "导入口播（样板数据）" });
  const version = done.version ?? (await store.get(p.id)).version;
  const item = (id, kind, start, seconds, template, params, reason) => ({ id, kind, enabled: true, start, duration: seconds * US, template, params, reason, by: "rules" });
  const plan = pkg.Plan.parse({
    style: "keynote", version,
    items: [
      item("it_title", "title", 300_000, 3.2, "title", { title: "三分钟讲清 AI 提效", subtitle: "普通人也能用" }, "开头点题"),
      item("it_name", "lowerthird", at(1), 4, "lowerthird", { name: "主讲人", role: "效率顾问" }, "讲话人的名字和身份"),
      item("it_ch1", "chapter", at(2), 2.8, "chapter", { index: 1, title: "列出重复的工作" }, "进入新段落"),
      item("it_em1", "emphasis", at(6), 3.2, "emphasis", { text: "一小时 → 十五分钟" }, "关键数字"),
      item("it_ch2", "chapter", at(8), 2.8, "chapter", { index: 2, title: "会不会被取代" }, "进入新段落"),
      { ...item("it_off", "emphasis", at(10), 3.2, "emphasis", { text: "每周一个新用法" }, "收尾的建议"), enabled: false },
    ],
  });
  const exportDir = join(ROOT, "exports", p.id);
  mkdirSync(exportDir, { recursive: true });
  copyFileSync(verticalPath, join(exportDir, "package-sample-1.mp4"));
  const session = {
    projectId: p.id,
    analysis: {
      summary: "讲普通人用 AI 提效的三件事", scene: "知识口播", by: "rules", notes: ["样板数据：分析是写好的，不是 AI 给的"], numbers: 2, sentences: LINES.length,
      styles: [{ id: "keynote", name: "极简大字", reason: "干净克制，适合口播" }, { id: "data", name: "数据新闻", reason: "有两个数字" }, { id: "editorial", name: "杂志", reason: "知识类，显得有质感" }],
    },
    plan, planAt: now,
    samples: [{ name: "package-sample-1.mp4", start: 0, end: 12 * US, at: now, style: "keynote", planKey: pkg.planKey(plan) }],
    updatedAt: now,
  };
  mkdirSync(wb("package"), { recursive: true });
  writeFileSync(join(wb("package"), `${p.id}.json`), JSON.stringify(session, null, 2));
  return p.id;
}

const clipsId = await seedClips();
console.log("切片台 ✓");
const remixId = await seedRemix();
console.log("混剪台 ✓");
const pkgId = await seedPackage();
console.log("包装台 ✓");

/** what fake data cannot show: it only exists while or after the real thing runs */
const NOT_SEEDED = [
  "正在做的任务（识别中、分析中、出样片中、导出中）：进度来自任务运行器里真在跑的任务",
  "AI 真给的回答和它的用量、花费记录",
  "混剪台的配乐（AI 生成的音乐要真生成）；音效分类（这台电脑能不能分类声音）",
  "包装台「已应用到项目」的样子：要真把包装片段放进时间线",
  "多语言台：这次不做",
];

// 切片台的 step 从 0 数，混剪台、包装台从 1 数
const urls = [
  ...[0, 1, 2, 3, 4, 5].map((n) => `  切片台第 ${n + 1} 步：/?wb=clips&s=${clipsId}&step=${n}`),
  ...[1, 2, 3, 4, 5].map((n) => `  混剪台第 ${n} 步：/?wb=remix&s=${remixId}&step=${n}`),
  ...[1, 2, 3, 4, 5].map((n) => `  包装台第 ${n} 步：/?wb=package&pid=${pkgId}&step=${n}`),
];
writeFileSync(MARK, JSON.stringify({ at: now, clips: clipsId, remix: remixId, package: pkgId, urls }, null, 2));
console.log(`\n种好了：${ROOT}`);
console.log("用这个目录起开发后端（AICUT_HOME），然后打开：");
console.log(urls.join("\n"));
console.log(`\n假数据打不开的：\n${NOT_SEEDED.map((x) => `  - ${x}`).join("\n")}`);
