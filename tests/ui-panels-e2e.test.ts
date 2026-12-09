import { vi } from "vitest";
// app data in a temp dir of its own (set before any module reads it)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-ui-panels-e2e-${process.pid}`;
  // the page, built for this run (tests/e2e-web.ts)
  process.env.AICUT_WEB_DIST = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/aicut-ui-panels-e2e-web-${process.pid}`;
});

/**
 * The editor is a set of panels on the machine body (docs/design-system.md 第六节): in a real page, across the three
 * views and the panel combinations, every panel has four rounded corners (in the pixels too: the corner shows the
 * machine colour), two panels side by side keep a gap, a panel whose content is taller than it can scroll, and a menu
 * opened inside a panel is not cut by the panel or the window. The checks run on what the page lays out, so a new
 * wrapper that becomes the grid item, a grid column with no gap, or a panel that clips again shows up here. Skipped
 * without local Chrome.
 */

import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerTaskRoutes } from "../src/server/base/tasks/routes.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { usageSummary } from "../src/server/usage.ts";
import { registerWorkbenches } from "../src/server/workbenches.ts";
import { startE2eApp, type E2eApp } from "./e2e-web.ts";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const has = existsSync(CHROME);
vi.setConfig({ testTimeout: 240_000, hookTimeout: 180_000 });

let e2e: E2eApp | undefined;
let browser: import("playwright-core").Browser;
let services: Services;

beforeAll(async () => {
  if (!has) return;
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  e2e = await startE2eApp(services, (a) => {
    registerWorkbenches(a, services);
    a.get("/api/runtimes", (c) => c.json([]));
    a.get("/api/models", (c) => c.json({ codex: [], claude: [] }));
    a.get("/api/voices", (c) => c.json({ voices: [], defaultId: "", toolkit: { found: false, key: false } }));
    a.get("/api/projects/:id/chat", (c) => c.json({ messages: [], running: false, queue: [] }));
    a.get("/api/projects/:id/usage", async (c) => c.json(await usageSummary(services.store.projectDir(c.req.param("id")))));
    registerTaskRoutes(a, services.jobs.runner);
  });
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
});

afterAll(async () => {
  await browser?.close();
  await e2e?.close();
  await rm(DATA_ROOT, { recursive: true, force: true });
});

/** a project with a few seconds of sound on the timeline, so the editor shows its usual panels */
async function sampleProject(): Promise<string> {
  const pid = (await services.store.create("面板", { width: 1280, height: 720, fps: 30 })).id;
  const file = join(DATA_ROOT, "fake", "tone.wav");
  await mkdir(join(file, ".."), { recursive: true });
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000", "-t", "3", file]);
  // a few words, so the transcript tab shows its tools (重新识别 opens a menu)
  const words = "大家好 今天 聊聊 剪辑".split(" ").map((text, i) => ({ start: i * 6e5, end: i * 6e5 + 5e5, text }));
  await services.store.edit(pid, [{ type: "addAssets", assets: [{ id: "ast_tone", kind: "audio", name: "voice.wav", path: file, duration: 3e6, hasAudio: true, role: "voice", tags: [], words }] }], { author: "system", label: "sample" });
  await services.store.edit(pid, [{ type: "addClip", trackKind: "voice", clip: { assetId: "ast_tone", start: 0, duration: 3e6 } }], { author: "system", label: "sample clip" });
  return pid;
}

interface Layout {
  name: string;
  width: number;
  /** short windows (680 is the desktop app's least) make the inspector taller than its panel, so it has to scroll */
  height?: number;
  view: "timeline" | "storyboard" | "canvas";
  chat: "open" | "collapsed" | "full";
  left?: boolean;
  inspector?: boolean;
  timeline?: boolean;
  select?: boolean;
  /** light or dark (dark when left out): the corner caps are painted in each theme's machine colour */
  scheme?: "light" | "dark";
  /** the chat's width (it can be dragged down to 280) */
  chatWidth?: number;
  /** menus to open one by one; each must show whole */
  pops?: Pop[];
}

interface Pop {
  name: string;
  /** what is clicked to open it */
  open: string;
  /** narrows the click target to the button with this text */
  text?: string;
  /** the menu that should appear */
  menu: string;
}

/** the menus inside panels that reach past the panel's edge */
const POPS: Pop[] = [
  { name: "对话的 AI / 模型菜单", open: ".chat .am-button", menu: ".am-menu" },
  { name: "文稿的重新识别", open: ".leftpane button", text: "重新识别", menu: ".t-recog-menu" },
  { name: "预览的尺寸版本", open: ".center-col .vz-pop-anchor button", menu: ".vz-pop" },
];

/** the combinations that change which panels sit next to which (1200 is narrow: the inspector floats) */
const LAYOUTS: Layout[] = [
  { name: "时间线·对话展开", width: 1440, view: "timeline", chat: "open", pops: POPS },
  // the smallest window the desktop app allows (src/desktop/main.cjs), the chat at its narrowest
  { name: "最小窗口·对话最窄", width: 1100, height: 680, view: "timeline", chat: "open", chatWidth: 280, pops: POPS },
  { name: "时间线·对话展开·选中片段", width: 1440, height: 680, view: "timeline", chat: "open", select: true },
  { name: "时间线·对话折叠", width: 1440, view: "timeline", chat: "collapsed" },
  { name: "时间线·对话展开·浅色", width: 1440, view: "timeline", chat: "open", scheme: "light", pops: POPS },
  { name: "时间线·对话折叠·无左栏·无属性栏", width: 1440, view: "timeline", chat: "collapsed", left: false, inspector: false },
  { name: "时间线·对话折叠·无时间线", width: 1440, view: "timeline", chat: "collapsed", timeline: false },
  { name: "时间线·对话占满左侧", width: 1440, view: "timeline", chat: "full" },
  { name: "窄窗·对话折叠·当前视频", width: 1280, view: "timeline", chat: "collapsed" },
  { name: "窄窗·浮起的属性栏", width: 1200, height: 680, view: "timeline", chat: "open", select: true },
  { name: "分镜·对话展开", width: 1440, view: "storyboard", chat: "open" },
  { name: "分镜·对话折叠", width: 1440, view: "storyboard", chat: "collapsed" },
  { name: "画布·对话展开", width: 1440, view: "canvas", chat: "open" },
  { name: "画布·对话折叠", width: 1440, view: "canvas", chat: "collapsed" },
];

/** runs in the page: every panel's corners, scrolling, and the gap to its neighbours; and where to look at the corners */
function inspectPanels(): { problems: string[]; corners: { name: string; x: number; y: number }[] } {
  const grids = [".workspace", ".body-full", ".main-col"];
  const set = new Set<Element>();
  for (const g of grids) {
    for (const parent of document.querySelectorAll(g)) {
      for (const kid of parent.children) {
        // a fieldset with display: contents lays out its children as grid items
        const items = getComputedStyle(kid).display === "contents" ? [...kid.children] : [kid];
        for (const el of items) if (!el.matches(".resizer, .panel-gap, .main-col, .workspace")) set.add(el); // the last two are grids of their own
      }
    }
  }
  for (const el of document.querySelectorAll(".editor > .timeline")) set.add(el);
  const name = (el: Element) => `${el.tagName.toLowerCase()}.${[...el.classList].join(".")}`;
  const panels = [...set].map((el) => ({ el, r: el.getBoundingClientRect() })).filter((p) => p.r.width > 0 && p.r.height > 0);
  const out: string[] = [];
  // a point 1px in from each corner lies outside a 10px rounded corner, so the machine colour shows there
  const corners = panels.flatMap(({ el, r }) => [[r.left + 1, r.top + 1], [r.right - 2, r.top + 1], [r.left + 1, r.bottom - 2], [r.right - 2, r.bottom - 2]]
    .map(([x = 0, y = 0]) => ({ name: name(el), x: Math.round(x), y: Math.round(y) })));
  for (const { el } of panels) {
    const cs = getComputedStyle(el);
    const corners = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].map((v) => parseFloat(v) || 0);
    if (corners.some((v) => v < 8)) out.push(`${name(el)}：有直角（${corners.join(" / ")}）`);
    // a panel either scrolls or its content fits: hidden content cannot be reached, and a panel clips nothing, so
    // content taller than it would spill past its edge
    const scrolls = cs.overflowY === "auto" || cs.overflowY === "scroll";
    if (!scrolls && el.scrollHeight > el.clientHeight + 2) out.push(`${name(el)}：内容 ${el.scrollHeight}px 高、板 ${el.clientHeight}px，${cs.overflowY === "visible" ? "漏出板外" : "滚不动"}`);
    if (cs.overflowX === "visible" && el.scrollWidth > el.clientWidth + 2) out.push(`${name(el)}：内容 ${el.scrollWidth}px 宽、板 ${el.clientWidth}px，漏出板外`);
  }
  panels.forEach((p, i) => {
    for (const q of panels.slice(i + 1)) {
      const a = p.r, b = q.r, pair = `${name(p.el)} 和 ${name(q.el)}`;
      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const gapX = Math.max(b.left - a.right, a.left - b.right);
      const gapY = Math.max(b.top - a.bottom, a.top - b.bottom);
      if (overlapY > 0 && overlapX <= 0 && gapX < 4) out.push(`${pair} 左右挨着，缝 ${Math.round(gapX)}px`);
      if (overlapX > 0 && overlapY <= 0 && gapY < 4) out.push(`${pair} 上下挨着，缝 ${Math.round(gapY)}px`);
      if (overlapX > 0 && overlapY > 0) out.push(`${pair} 叠在一起`);
    }
  });
  return { problems: out, corners };
}

/** runs in the page: how much of the element is visible, after every clipping ancestor and the window */
function visibleShare(sel: string): { share: number; by: string } | null {
  const el = document.querySelector(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  let [L, T, R, B] = [r.left, r.top, r.right, r.bottom];
  const by: string[] = [];
  const fixed = getComputedStyle(el).position === "fixed";
  for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
    const cs = getComputedStyle(a);
    // a fixed layer is clipped only by an ancestor that becomes its containing block
    if (fixed && cs.transform === "none" && cs.filter === "none" && cs.contain === "none") continue;
    const ox = cs.overflowX !== "visible", oy = cs.overflowY !== "visible";
    if (!ox && !oy) continue;
    const ar = a.getBoundingClientRect();
    const [nL, nT, nR, nB] = [ox ? Math.max(L, ar.left) : L, oy ? Math.max(T, ar.top) : T, ox ? Math.min(R, ar.right) : R, oy ? Math.min(B, ar.bottom) : B];
    if (nL > L + 1 || nT > T + 1 || nR < R - 1 || nB < B - 1) by.push(`${a.tagName.toLowerCase()}.${[...a.classList].join(".")}`);
    [L, T, R, B] = [nL, nT, nR, nB];
  }
  const [vL, vT, vR, vB] = [Math.max(L, 0), Math.max(T, 0), Math.min(R, innerWidth), Math.min(B, innerHeight)];
  if (vL > L + 1 || vT > T + 1 || vR < R - 1 || vB < B - 1) by.push("窗口");
  return { share: (Math.max(0, vR - vL) * Math.max(0, vB - vT)) / (r.width * r.height), by: by.join("、") };
}

/** the screenshot's pixels (RGB), decoded by ffmpeg */
async function pixels(png: Buffer, width: number): Promise<(x: number, y: number) => number[]> {
  const dir = join(DATA_ROOT, "shots");
  await mkdir(dir, { recursive: true });
  const src = join(dir, "page.png"), raw = join(dir, "page.rgb");
  await writeFile(src, png);
  await run(FFMPEG, ["-y", "-v", "error", "-i", src, "-f", "rawvideo", "-pix_fmt", "rgb24", raw]);
  const buf = await readFile(raw);
  return (x, y) => [0, 1, 2].map((c) => buf[(y * width + x) * 3 + c] ?? 0);
}

async function check(pid: string, l: Layout): Promise<string[]> {
  const ctx = await browser.newContext({ viewport: { width: l.width, height: l.height ?? 860 }, colorScheme: l.scheme ?? "dark", locale: "zh-CN" });
  await ctx.addInitScript((s) => {
    try {
      localStorage.setItem("aicut-panels", JSON.stringify({ left: s.left ?? true, inspector: s.inspector ?? true, timeline: s.timeline ?? true }));
      localStorage.setItem("aicut-chat-collapsed", s.chat === "collapsed" ? "1" : "0");
      localStorage.setItem("aicut-chat-layout", s.chat === "full" ? "full" : "top");
      if (s.chatWidth) localStorage.setItem("aicut-size-chat", String(s.chatWidth));
      localStorage.setItem("aicut-theme", "system");
    } catch { /* none */ }
  }, l);
  const page = await ctx.newPage();
  try {
    await page.goto(`${e2e!.base}/?project=${pid}`);
    await page.locator(".editor").waitFor({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    if (l.view !== "timeline") {
      await page.locator(`[data-testid=view-${l.view}]`).click();
      await page.waitForTimeout(1200);
    }
    if (l.select) {
      await page.locator(".clip").first().click();
      await page.waitForTimeout(600);
    }
    const { problems, corners } = await page.evaluate(inspectPanels);
    // the corners against the machine colour, read from the editor's own 5px margin at the bottom left
    const px = await pixels(await page.screenshot(), l.width);
    const machine = px(2, (l.height ?? 860) - 2);
    for (const c of corners) {
      const got = px(c.x, c.y);
      if (got.some((v, i) => Math.abs(v - (machine[i] ?? 0)) > 6)) problems.push(`${c.name}：(${c.x}, ${c.y}) 的角是 rgb(${got.join(", ")})，不是机身色 rgb(${machine.join(", ")})，角没圆`);
    }
    for (const pop of l.pops ?? []) {
      await page.goto(`${e2e!.base}/?project=${pid}`);
      await page.locator(".editor").waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1200);
      const target = pop.text ? page.locator(pop.open, { hasText: pop.text }) : page.locator(pop.open);
      await target.first().click();
      await page.locator(pop.menu).first().waitFor({ timeout: 5000 }).catch(() => problems.push(`${pop.name}：没打开`));
      const v = await page.evaluate(visibleShare, pop.menu);
      if (v && v.share < 0.995) problems.push(`${pop.name}：只看得到 ${Math.round(v.share * 100)}%，被 ${v.by} 切掉`);
    }
    return problems.map((m) => `${l.name}（${l.width}）：${m}`);
  } finally {
    await ctx.close();
  }
}

describe.skipIf(!has)("编辑页的板（真浏览器）", () => {
  it("每块板四个圆角、左右上下都隔着缝、内容高了能滚，板里打开的菜单不被切", async () => {
    const pid = await sampleProject();
    const problems: string[] = [];
    for (const l of LAYOUTS) problems.push(...(await check(pid, l)));
    expect(problems).toEqual([]);
  });
});
