import { vi } from "vitest";
// app data in a temp dir of its own (set before any module reads it)
vi.hoisted(() => {
  process.env.AICUT_HOME = `${process.env.TMPDIR ?? "/tmp"}/aicut-ui-scale-e2e-${process.pid}`;
  // the page, built for this run (tests/e2e-web.ts)
  process.env.AICUT_WEB_DIST = `${(process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "")}/aicut-ui-scale-e2e-web-${process.pid}`;
});

/**
 * The scale ratchet (docs/design-system.md 第六节): in a real page, how many distinct corner radii, control heights,
 * font sizes and font weights the home page, the editor and the settings dialog use. A count may only go down
 * (tests/ui-scale-baseline.json); UI_SCALE_WRITE=1 lowers the baseline after a clean-up. Skipped without local Chrome.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { measure } from "../scripts/ui-scale-measure.mjs";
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
const BASELINE = join(import.meta.dirname, "ui-scale-baseline.json");
/** the four scales the direction-A ruler fixes (radius 4/6/10/14, height 22/26/30/38, size 11–20, weight 400/560/700) */
const KINDS = ["radius", "height", "fontSize", "fontWeight"] as const;
type Counts = Record<string, Record<(typeof KINDS)[number], number>>;
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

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
  const pid = (await services.store.create("尺度", { width: 1280, height: 720, fps: 30 })).id;
  const file = join(DATA_ROOT, "fake", "tone.wav");
  await mkdir(join(file, ".."), { recursive: true });
  await run(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000", "-t", "3", file]);
  await services.store.edit(pid, [{ type: "addAssets", assets: [{ id: "ast_tone", kind: "audio", name: "voice.wav", path: file, duration: 3e6, hasAudio: true, role: "voice", tags: [] }] }], { author: "system", label: "sample" });
  await services.store.edit(pid, [{ type: "addClip", trackKind: "voice", clip: { assetId: "ast_tone", start: 0, duration: 3e6 } }], { author: "system", label: "sample clip" });
  return pid;
}

async function countScene(url: string, scope: string | null, before?: (page: import("playwright-core").Page) => Promise<void>): Promise<Record<(typeof KINDS)[number], number>> {
  // Chinese, the language the baseline was taken in: the settings say 「follow the system」, so the system's language
  // decides (writing aicut-lang here would make the page reload to follow the settings file)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark", locale: "zh-CN" });
  await ctx.addInitScript(() => { try { localStorage.setItem("aicut-theme", "system"); } catch { /* none */ } });
  const page = await ctx.newPage();
  const errs: string[] = [];
  page.on("pageerror", (e) => errs.push(e.message));
  page.on("response", (r) => { if (r.status() >= 400) errs.push(`${r.status()} ${r.url()}`); });
  await page.goto(url);
  await page.waitForTimeout(2500);
  if (before) await before(page).catch((e: unknown) => { throw new Error(`${(e as Error).message}${errs.length ? `（页面：${errs.slice(0, 6).join(" | ")}）` : ""}`); });
  const m = await page.evaluate(measure, scope);
  await ctx.close();
  if (!m) throw new Error(`没找到 ${scope}`);
  return Object.fromEntries(KINDS.map((k) => [k, Object.keys(m.out[k] ?? {}).length])) as Record<(typeof KINDS)[number], number>;
}

describe.skipIf(!has)("尺度的种数只许变少（真浏览器，方向 A 的尺子）", () => {
  it("首页、编辑页、设置窗口：圆角、控件高、字号、字重各用了几种，不比基线多", async () => {
    const pid = await sampleProject();
    const base = e2e!.base;
    const now: Counts = {
      home: await countScene(`${base}/`, null),
      editor: await countScene(`${base}/?project=${pid}`, null),
      settings: await countScene(`${base}/`, ".modal", async (page) => {
        await page.getByRole("button", { name: "设置", exact: true }).first().click();
        await page.locator(".modal").waitFor({ timeout: 15_000 }).catch(() => { throw new Error("设置窗口没出来"); });
        await page.waitForTimeout(800);
      }),
    };
    if (process.env.UI_SCALE_WRITE === "1" || !existsSync(BASELINE)) {
      const old: Counts = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : now;
      const lowered = Object.fromEntries(Object.entries(now).map(([scene, c]) => [scene, Object.fromEntries(KINDS.map((k) => [k, Math.min(c[k], old[scene]?.[k] ?? c[k])]))]));
      writeFileSync(BASELINE, `${JSON.stringify(lowered, null, 2)}\n`);
    }
    const base0: Counts = JSON.parse(readFileSync(BASELINE, "utf8"));
    const over = Object.entries(now).flatMap(([scene, c]) => KINDS.filter((k) => c[k] > (base0[scene]?.[k] ?? 0)).map((k) => `${scene} · ${k}：${c[k]} 种，基线 ${base0[scene]?.[k] ?? 0}`));
    expect(over).toEqual([]);
  });
});
