import { vi } from "vitest";
// app data in a temp dir of its own (set before any module reads it)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-radio-keys-e2e-${process.pid}`;
  // the page, built for this run (tests/e2e-web.ts)
  process.env.AICUT_WEB_DIST = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/aicut-radio-keys-e2e-web-${process.pid}`;
});

/**
 * 单选组的方向键（src/web/ui/radio-keys.ts）只接管键盘走到的单选，在真浏览器里（本机 Chrome + playwright-core）：
 * - 编辑页：鼠标点一下单选（左边对话的「逐步确认 / 一镜到底」），再按 → / Home / End / ↑ / ↓，选项不变，播放头照旧走
 *   （逐帧、跳头尾、跳剪辑点，快捷键跟剪映走）；
 * - 编辑页：Tab 走到同一个单选再按 → / ↓，选项换了，播放头不动；
 * - 工作台页面（混剪台的设置）：Tab 走到单选按方向键能换选。
 * 本机没有 Chrome 时跳过。
 */

import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Locator } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerTaskRoutes } from "../src/server/base/tasks/routes.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { usageSummary } from "../src/server/usage.ts";
import { registerWorkbenches } from "../src/server/workbenches.ts";
import { INSTALLED } from "../src/workbenches/installed.ts";
import { tc } from "../src/web/lib/format.ts";
import { startE2eApp, type E2eApp } from "./e2e-web.ts";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const has = existsSync(CHROME);
/** opening a page (built once per file, slower while the full check renders video) vs. the page reacting to a key */
const READY_MS = 30_000;
const STEP_MS = 5_000;
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let e2e: E2eApp | undefined;
let browser: import("playwright-core").Browser;
let services: Services;

beforeAll(async () => {
  if (!has) return;
  services = new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs());
  e2e = await startE2eApp(services, (a) => {
    registerWorkbenches(a, services);
    // the editor also asks for these; they live with the agents (src/server/index.ts): empty answers here
    a.get("/api/runtimes", (c) => c.json([]));
    a.get("/api/models", (c) => c.json([]));
    a.get("/api/voices", (c) => c.json([]));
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

/** a project with 3 seconds of sound on the timeline, so the playhead has room to move */
async function projectWithSound(): Promise<string> {
  const pid = (await services.store.create("方向键", { width: 1280, height: 720, fps: 30 })).id;
  const file = join(DATA_ROOT, "fake", "tone.wav");
  await mkdir(join(file, ".."), { recursive: true });
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000", "-t", "3", file]);
  await services.store.edit(pid, [{ type: "addAssets", assets: [{ id: "ast_tone", kind: "audio", name: "口播.wav", path: file, duration: 3e6, hasAudio: true, role: "voice", tags: [] }] }], { author: "system", label: "测试声音" });
  await services.store.edit(pid, [{ type: "addClip", trackKind: "voice", clip: { assetId: "ast_tone", start: 0, duration: 3e6 } }], { author: "system", label: "测试片段" });
  return pid;
}

async function radioState(group: Locator, time?: Locator) {
  const state = await group.evaluate((el) => {
    const active = el.ownerDocument.activeElement;
    const radios = [...el.querySelectorAll('[role="radio"]')];
    const options = radios.map((radio) => ({ label: radio.textContent?.trim(), checked: radio.getAttribute("aria-checked") === "true" }));
    return {
      group: el.getAttribute("aria-label"),
      focused: radios.findIndex((radio) => radio === active),
      focusRole: active?.getAttribute("role") ?? active?.tagName,
      focusLabel: active?.getAttribute("aria-label") ?? active?.textContent?.trim().slice(0, 60),
      checked: options.flatMap((option, index) => option.checked ? [index] : []),
      options,
    };
  });
  return time ? { ...state, playhead: await time.textContent() } : state;
}

describe.skipIf(!has)("单选组的方向键只接管键盘走到的单选（真浏览器）", () => {
  it("编辑页：鼠标点出来的焦点，← → Home End ↑ ↓ 还是播放头的；Tab 走到的，方向键换选、播放头不动", async () => {
    const pid = await projectWithSound();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${e2e!.base}/?project=${pid}`);
    const group = page.getByRole("radiogroup", { name: "做视频的方式" });
    await group.waitFor({ timeout: READY_MS });
    const time = page.locator(".tc b").first();
    await time.waitFor({ timeout: READY_MS });
    const state = () => radioState(group, time);
    const radios = group.getByRole("radio");

    const firstPick = (await radios.nth(0).getAttribute("aria-checked")) === "true" ? 1 : 0;
    const secondPick = 1 - firstPick;
    await radios.nth(firstPick).click();
    const picked = { focused: firstPick, checked: [firstPick] };
    await expect.poll(state, { timeout: STEP_MS }).toMatchObject(picked);

    // The mouse leaves focus on the radio. The editor's keys still move the playhead.
    const start = await time.textContent();
    for (const [key, playhead] of [
      ["ArrowRight", tc(1e6 / 30)],
      ["End", tc(3e6)],
      ["Home", start],
      ["ArrowDown", tc(3e6)],
      ["ArrowUp", start],
    ] as const) {
      await page.keyboard.press(key);
      await expect.poll(state, { timeout: STEP_MS }).toMatchObject({ ...picked, playhead });
    }

    // Shift+Tab reaches the previous radio or leaves the group. Tab must return to the checked radio.
    await page.keyboard.press("Shift+Tab");
    expect(await state()).toMatchObject({ focused: firstPick - 1, checked: [firstPick], playhead: start });
    await page.keyboard.press("Tab");
    expect(await state()).toMatchObject({ ...picked, playhead: start });

    await page.keyboard.press("ArrowRight");
    await expect.poll(state, { timeout: STEP_MS }).toMatchObject({ focused: secondPick, checked: [secondPick], playhead: start });
    await page.keyboard.press("ArrowDown");
    await expect.poll(state, { timeout: STEP_MS }).toMatchObject({ ...picked, playhead: start });
    expect(errors).toEqual([]);
    await page.close();
  });

  // 混剪台 is a pro workbench (private/): this case runs where it is installed
  it.runIf(INSTALLED.some((m) => m.id === "remix"))("工作台页面：Tab 走到单选，方向键换选", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${e2e!.base}/?wb=remix`);
    await page.getByRole("button", { name: "设置" }).click({ timeout: READY_MS });
    const group = page.getByRole("radiogroup", { name: "默认时长" });
    await group.waitFor({ timeout: READY_MS });
    const state = () => radioState(group);
    const radios = group.getByRole("radio");
    const { checked, options } = await state();
    expect(checked).toHaveLength(1);
    const at = checked[0]!;
    await radios.nth(at).focus();
    expect(await state()).toMatchObject({ focused: at, checked: [at] });
    await page.keyboard.press("Shift+Tab");
    expect(await state()).toMatchObject({ focused: at - 1, checked: [at] });
    await page.keyboard.press("Tab");
    expect(await state()).toMatchObject({ focused: at, checked: [at] });
    await page.keyboard.press("ArrowRight");
    const next = (at + 1) % options.length;
    await expect.poll(state, { timeout: STEP_MS }).toMatchObject({ focused: next, checked: [next] });
    expect(errors).toEqual([]);
    await page.close();
  });
});
