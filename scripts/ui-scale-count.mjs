#!/usr/bin/env node
// 界面上的尺度有几种：圆角、控件高度、字号、字重、字号加字重、阴影、边框色、底色（整体质感方案用的数，能复跑，以后进棘轮）。
// 在真页面里量（本机 Chrome 无头 + playwright-core），每个场景亮暗各一遍，只算看得见、在窗口里的元素。
//
// 用法：node scripts/ui-scale-count.mjs <页面地址> <种过样板数据的目录> [--json 输出文件] [--css 临时样式] [--js 临时脚本] [--shots 截图目录] [--width 1024]
//   node scripts/ui-scale-count.mjs http://localhost:5442 .aicut-dev/home-seed --json docs/requests/ui-scale/before.json
// 开发后端要用同一个数据目录起（scripts/dev-seed.mjs）。--css / --js 用来量「套上新尺度以后」（设计稿的改后图），
// 只加在这次打开的页面里，不进产品代码。
//
// 怎么算：
// - 圆角：有底色、边框或阴影、左上角圆角不为 0 的元素；圆角不小于短边一半的记「胶囊」。
// - 控件高度：按钮、页签、单选、菜单项、输入框、下拉、小标签，高度不超过 48 的（更高的是卡片做成的按钮，不算）。
// - 字号、字重：直接含字的元素。
// - 阴影、边框色、底色：看得见的才算；颜色按浏览器算出来的值去重。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { measure } from "./ui-scale-measure.mjs";

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const [base, seedDir] = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--")));
if (!base || !seedDir) {
  console.error("用法：node scripts/ui-scale-count.mjs <页面地址> <种过样板数据的目录> [--json 输出文件] [--css 临时样式] [--js 临时脚本] [--shots 截图目录]");
  process.exit(2);
}
const seed = JSON.parse(readFileSync(join(resolve(seedDir), "seed.json"), "utf8"));
const extraCss = flag("--css") ? readFileSync(resolve(flag("--css")), "utf8") : null;
const extraJs = flag("--js") ? readFileSync(resolve(flag("--js")), "utf8") : null;
const shotsDir = flag("--shots") ? resolve(flag("--shots")) : null;
const pid = seed.package;
/** window width (default 1440×900; 1024 opens at 1024×768) */
const W = Number(flag("--width") ?? 1440);
const H = W >= 1440 ? 900 : 768;

/** a waiting AI plan, so the 「AI 生成」 button shows (it hides while there is nothing to confirm) */
const fakePlans = {
  plans: [{ id: "plan_scale", projectId: pid, title: "片头空镜", note: "开头 3 秒缺画面", createdAt: new Date().toISOString(), by: "codex", surface: "app", approvals: [],
    items: [{ id: "it_1", label: "00:00 深夜城市空镜", kind: "image", prompt: "深夜的城市街道，霓虹倒影", model: "image", params: {}, results: [], versions: [], placed: [] }], status: "waiting", waiting: 1, spent: 0 }],
  limits: { perCard: 50, perDay: 200, spentToday: 0 }, allowance: null,
};

const view = (id) => async (page) => { await page.locator(`[data-testid="view-${id}"]`).click(); await page.waitForTimeout(1500); };

/** what each scene opens, and which part of the page it measures (null: the whole window) */
const SCENES = [
  { id: "home", name: "首页", url: "/", scope: null },
  { id: "editor-timeline", name: "编辑页 · 时间线", url: `/?project=${pid}`, before: view("timeline"), scope: null },
  { id: "editor-storyboard", name: "编辑页 · 分镜", url: `/?project=${pid}`, before: view("storyboard"), scope: null },
  { id: "editor-canvas", name: "编辑页 · 画布", url: `/?project=${pid}`, before: view("canvas"), scope: null },
  { id: "workbench", name: "工作台一步（包装台 · 方案）", url: `/?wb=package&pid=${pid}&step=3`, scope: null },
  { id: "settings", name: "设置窗口", url: "/", before: async (page) => { await page.getByRole("button", { name: "设置" }).first().click(); await page.waitForTimeout(1200); }, scope: ".modal" },
  {
    id: "menu", name: "右键菜单（时间线片段）", url: `/?project=${pid}`,
    before: async (page) => { await view("timeline")(page); await page.locator(".clip").first().click({ button: "right" }); await page.waitForTimeout(600); },
    scope: '[role="menu"]',
  },
  {
    id: "ai-dock", name: "「AI 生成」悬浮球和面板", url: `/?project=${pid}`, plans: true,
    before: async (page) => { await view("timeline")(page); await page.locator(".gen-fab").click(); await page.waitForTimeout(800); },
    scope: ".gen-dock-root",
  },
];

/** runs in the page: the distinct values of each scale and how many elements use each */

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const result = { at: new Date().toISOString(), css: flag("--css") ?? null, js: flag("--js") ?? null, viewport: `${W}×${H}`, scenes: {} };
for (const scheme of ["dark", "light"]) {
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, colorScheme: scheme, deviceScaleFactor: 1 });
  await ctx.addInitScript(() => { try { localStorage.setItem("aicut-theme", "system"); } catch { /* no storage */ } });
  if (extraCss) await ctx.addInitScript((css) => {
    const put = () => { const st = document.createElement("style"); st.id = "scale-proposal"; st.textContent = css; document.head.append(st); };
    if (document.head) put(); else document.addEventListener("DOMContentLoaded", put);
  }, extraCss);
  if (extraJs) await ctx.addInitScript({ content: extraJs });
  for (const sc of SCENES) {
    const page = await ctx.newPage();
    if (sc.plans) await page.route(`**/api/generation/${pid}/plans`, (r) => r.fulfill({ json: fakePlans }));
    try {
      await page.goto(base + sc.url);
      await page.waitForTimeout(2500);
      if (sc.before) await sc.before(page);
      const m = await page.evaluate(measure, sc.scope);
      if (!m) throw new Error(`没找到 ${sc.scope}`);
      (result.scenes[sc.id] ??= { name: sc.name })[scheme] = m;
      if (shotsDir) { mkdirSync(shotsDir, { recursive: true }); await page.screenshot({ path: join(shotsDir, `${sc.id}-${scheme}.jpg`), type: "jpeg", quality: 70 }); }
    } catch (e) {
      (result.scenes[sc.id] ??= { name: sc.name })[scheme] = { error: String(e.message ?? e).split("\n")[0] };
    }
    await page.close();
  }
  await ctx.close();
}
await browser.close();

const KINDS = [["radius", "圆角"], ["height", "控件高"], ["fontSize", "字号"], ["fontWeight", "字重"], ["type", "字号×字重"], ["shadow", "阴影"], ["border", "边框色"], ["bg", "底色"]];
const rows = [["场景", "主题", ...KINDS.map(([, n]) => n)]];
for (const [, sc] of Object.entries(result.scenes)) {
  for (const scheme of ["dark", "light"]) {
    const m = sc[scheme];
    rows.push([sc.name, scheme === "dark" ? "暗" : "亮", ...KINDS.map(([k]) => (m?.out ? String(Object.keys(m.out[k]).length) : "×"))]);
  }
}
console.log(rows.map((r) => r.join("\t")).join("\n"));
const errors = Object.entries(result.scenes).flatMap(([id, sc]) => ["dark", "light"].filter((t) => sc[t]?.error).map((t) => `${id} ${t}: ${sc[t].error}`));
if (errors.length) console.log(`\n没量到：\n${errors.join("\n")}`);
const json = flag("--json");
if (json) { mkdirSync(dirname(resolve(json)), { recursive: true }); writeFileSync(resolve(json), `${JSON.stringify(result, null, 1)}\n`); console.log(`\n写到 ${json}`); }
