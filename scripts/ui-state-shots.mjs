#!/usr/bin/env node
// 「正在做」「没做成」「上次没做完」这些状态的截图（界面审视用）。
// 样板数据（scripts/dev-seed.mjs）只有做完了的样子；这里让页面读任务列表时收到一个造出来的任务（要时再推一条），不调 AI、不真跑。
//
// 用法：node scripts/ui-state-shots.mjs <页面地址> <种过样板数据的目录> [输出目录]
//   node scripts/ui-state-shots.mjs http://localhost:5442 .aicut-dev/home-seed
//   ONLY=package node scripts/ui-state-shots.mjs http://localhost:5442 .aicut-dev/home-seed docs/requests/ui-state-shots/fixes
// 开发后端要用同一个数据目录起。默认输出 docs/requests/ui-state-shots/，不写审视时的原图（ui-step-shots/）。
// 用本机 Chrome 无头跑（playwright-core）；主题跟着系统，所以先把数据目录的主题设成「跟随系统」。
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

const [base, seedDir, outArg] = process.argv.slice(2);
if (!base || !seedDir) {
  console.error("用法：node scripts/ui-state-shots.mjs <页面地址> <种过样板数据的目录> [输出目录]");
  process.exit(2);
}
const OUT = resolve(outArg ?? "docs/requests/ui-state-shots");
if (OUT.endsWith("ui-step-shots")) { console.error("不写审视时的原图（ui-step-shots/）"); process.exit(2); }
const seed = JSON.parse(readFileSync(join(resolve(seedDir), "seed.json"), "utf8"));

const now = Date.now();
const at = (ago) => new Date(now - ago * 1000).toISOString();
/** a task as the task runner reports it (src/server/base/tasks/types.ts) */
const task = (topic, kind, label, status, extra = {}) => ({
  id: `task_${kind.replace(/\W/g, "_")}_${status}`, kind, topic, label, status, progress: null, createdAt: at(90), startedAt: at(80),
  canCancel: status === "running" || status === "queued", canRetry: status === "error" || status === "interrupted", rev: 9,
  ...(status === "running" ? {} : { endedAt: at(5) }), ...extra,
});

const clipsTopic = `clips:${seed.clips}`;
const pkg = seed.package;
const STATES = [
  // 切片台：step 从 0 数
  { wb: "clips", name: "识别中", step: 1, tasks: [task(clipsTopic, "clips.transcribe", "识别口播文字", "running", { progress: 0.42, message: "本机 whisper 识别" })] },
  { wb: "clips", name: "分析中", step: 1, tasks: [task(clipsTopic, "clips.analyze", "AI 分析", "running", { stage: { index: 1, total: 3, name: "读文字稿" }, message: "第 2/4 段" })] },
  { wb: "clips", name: "分析没做成", step: 1, tasks: [task(clipsTopic, "clips.analyze", "AI 分析", "error", { message: "AI 没有回答（演示）" })] },
  { wb: "clips", name: "分析上次没做完", step: 1, tasks: [task(clipsTopic, "clips.analyze", "AI 分析", "interrupted", { message: "应用关掉了" })] },
  { wb: "clips", name: "出样片中", step: 4, tasks: [task(clipsTopic, "clips.sample", "生成样片", "running", { ref: "clip:cl_1", progress: 0.6, message: "合成画面" })] },
  { wb: "clips", name: "样片没做成", step: 4, tasks: [task(clipsTopic, "clips.sample", "生成样片", "error", { ref: "clip:cl_1", message: "渲染出错（演示）" })] },
  { wb: "clips", name: "导出中", step: 5, tasks: [task(clipsTopic, "clips.export", "批量导出", "running", { progress: 0.3, parts: [{ id: "cl_1", status: "done" }, { id: "cl_2", status: "running" }, { id: "cl_3", status: "queued" }] })] },
  { wb: "clips", name: "导出没做成", step: 5, tasks: [task(clipsTopic, "clips.export", "批量导出", "error", { message: "磁盘空间不够（演示）" })] },
  // 混剪台：topic 就是任务 id，step 从 1 数
  { wb: "remix", name: "素材分析中", step: 1, tasks: [task(seed.remix, "remix.analyze", "分析素材", "running", { progress: 0.5, message: "素材-上手.mp4" })] },
  { wb: "remix", name: "AI 打标签中", step: 1, tasks: [task(seed.remix, "remix.ai", "AI 识别镜头", "running", { message: "第 5/12 镜" })] },
  { wb: "remix", name: "出样片中", step: 3, tasks: [task(seed.remix, "remix.samples", "生成样片", "running", { progress: 0.35 })] },
  { wb: "remix", name: "批量生成中", step: 4, tasks: [task(seed.remix, "remix.batch", "批量生成", "running", { progress: 0.5, parts: [1, 2, 3, 4, 5, 6].map((n) => ({ id: `v_seed${n}`, status: n < 4 ? "done" : n === 4 ? "running" : "queued" })) })] },
  { wb: "remix", name: "批量没做成", step: 4, tasks: [task(seed.remix, "remix.batch", "批量生成", "error", { message: "第 4 条渲染出错（演示）" })] },
  { wb: "remix", name: "导出中", step: 5, tasks: [task(seed.remix, "remix.export", "导出", "running", { progress: 0.6 })] },
  // 包装台：项目的任务（topic 是项目 id，种类见 private/workbenches/package/kinds.ts），step 从 1 数
  { wb: "package", name: "转写中", step: 1, tasks: [task(pkg, "transcribe", "识别口播", "running", { progress: 0.4, message: "本机 whisper 识别" })] },
  { wb: "package", name: "分析中", step: 1, tasks: [task(pkg, "package.analyze", "包装台：分析视频", "running", { progress: 0.4, message: "看画面" })] },
  { wb: "package", name: "分析没做成", step: 1, tasks: [task(pkg, "package.analyze", "包装台：分析视频", "error", { message: "AI 没有回答（演示）" })] },
  { wb: "package", name: "分析上次没做完", step: 1, tasks: [task(pkg, "package.analyze", "包装台：分析视频", "interrupted", { message: "应用关掉了" })] },
  { wb: "package", name: "出样片中", step: 4, tasks: [task(pkg, "package.sample", "包装台：生成样片", "running", { progress: 0.4, message: "渲染图形" })] },
  { wb: "package", name: "样片没做成", step: 4, tasks: [task(pkg, "package.sample", "包装台：生成样片", "error", { message: "渲染出错（演示）" })] },
  // 应用包装：写进项目以前能停，写进项目以后不能停（ctx.noStopFromHere 之后 canCancel 是 false）
  { wb: "package", name: "应用中", step: 5, unapplied: true, tasks: [task(pkg, "package.apply", "包装台：应用包装", "running", { progress: 0.4, message: "渲染图形" })] },
  { wb: "package", name: "应用中-不能停", step: 5, unapplied: true, tasks: [task(pkg, "package.apply", "包装台：应用包装", "running", { progress: 0.9, message: "写进项目", canCancel: false })] },
  { wb: "package", name: "应用没做成", step: 5, unapplied: true, tasks: [task(pkg, "package.apply", "包装台：应用包装", "error", { message: "图形渲染出错（演示）" })] },
  { wb: "package", name: "没应用-导出灰着", step: 5, unapplied: true, tasks: [] },
  { wb: "package", name: "导出中", step: 5, tasks: [task(pkg, "visuals.formats", "导出全部尺寸", "running", { progress: 0.3, message: "9:16 竖版" })] },
  { wb: "package", name: "导出没做成", step: 5, tasks: [task(pkg, "visuals.formats", "导出全部尺寸", "error", { message: "磁盘空间不够（演示）" })] },
  // 做完了但没能放进用户的导出文件夹：只在做完的那一下说（推送里收到「做完」），所以先给在做，再推一个做完
  { wb: "package", name: "导出到用户文件夹失败", step: 5, tasks: [task(pkg, "visuals.formats", "导出全部尺寸", "running", { progress: 0.95 })],
    push: task(pkg, "visuals.formats", "导出全部尺寸", "done", { id: "task_visuals_formats_running", progress: 1, rev: 12, result: { results: [], deliverError: "导出文件夹不能写（演示）" } }) },
];

const url = (s) => s.wb === "clips" ? `/?wb=clips&s=${seed.clips}&step=${s.step}` : s.wb === "remix" ? `/?wb=remix&s=${seed.remix}&step=${s.step}` : `/?wb=package&pid=${seed.package}&step=${s.step}`;
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
// ONLY=package：只拍一个工作台（拍改后的图时用，免得盖掉别的工作台改前的图）
const shots = process.env.ONLY ? STATES.filter((s) => s.wb === process.env.ONLY) : STATES;
for (const scheme of ["light", "dark"]) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
  await ctx.addInitScript(() => { try { localStorage.setItem("aicut-theme", "system"); } catch { /* no storage */ } });
  for (const s of shots) {
    const page = await ctx.newPage();
    if (s.tasks) await page.route(/\/api\/tasks\?topic=/, (r) => r.fulfill({ json: { tasks: s.tasks } }));
    // 还没应用包装的样子：会话里去掉「已应用」
    if (s.unapplied) await page.route(`**/api/wb/package/session/${pkg}`, async (r) => { const res = await r.fetch(); r.fulfill({ response: res, json: { ...(await res.json()), applied: undefined } }); });
    // 推送照旧走开发后端，只在需要时多推一条
    let pushTo = null;
    if (s.push) await page.routeWebSocket(/\/ws/, (ws) => { ws.connectToServer(); pushTo = ws; });
    await page.goto(base + url(s)); await page.waitForTimeout(2600);
    if (s.push && pushTo) { pushTo.send(JSON.stringify({ type: "task", topic: s.push.topic, task: s.push })); await page.waitForTimeout(800); }
    mkdirSync(join(OUT, s.wb), { recursive: true });
    await page.screenshot({ path: join(OUT, s.wb, `${s.name}-${scheme}.jpg`), type: "jpeg", quality: 55 });
    await page.close();
  }
  await ctx.close();
}
await browser.close();
console.log(`${shots.length} 个状态 × 亮暗，存在 ${OUT}`);
