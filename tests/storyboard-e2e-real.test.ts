import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 真档端到端（里程碑的固定考题）：用真的本机 AI，在真浏览器里从首页说一句话，
 * 进编辑页的「分镜」看法，左边对话的 AI 开分镜、出 3 个方向，点「用这个」，写好分镜后点「出片」，成片做好后
 * 「到时间线精修」。只花 token，不花积分。要先开着开发服务（aicut-sb-api 4421，从终端起，带网络代理；aicut-sb-web 5421），然后：
 *
 *   AICUT_E2E_REAL=1 pnpm vitest run tests/storyboard-e2e-real.test.ts
 *
 * AICUT_E2E_BASE 换页面地址，AICUT_E2E_TOPICS 用「|」分开换题目。每条片子的分镜、成片、出片体检和截图写进
 * .aicut-dev/e2e-sb/<时间>/，结果再整理进 docs。平时（没设 AICUT_E2E_REAL）跳过。
 */

const REAL = process.env.AICUT_E2E_REAL === "1";
const BASE = process.env.AICUT_E2E_BASE ?? "http://localhost:5421";
const TOPICS = (process.env.AICUT_E2E_TOPICS ?? "讲清楚为什么冰会浮在水上，1 分钟左右|讲讲邓巴数，1 分钟左右|讲讲幸存者偏差，1 分钟左右").split("|").map((t) => t.trim()).filter(Boolean);
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
/** 对话的 AI 读项目、开分镜、出 3 个方向：本机 AI 几分钟，机器忙时更久 */
const DIRECTIONS_MS = 20 * 60_000;
/** 一条成片最多等多久：10 镜左右，每镜本机 AI 写页面、复查约 10 分钟，3 镜同时做 */
const FILM_MS = 150 * 60_000;

interface Board {
  id: string; projectId: string; name: string;
  shots: Array<{ mood?: string; narration: string; lines: string[]; bars?: number; seconds: number; clip: { status: string; review?: { findings: Array<{ what: string; kind: string }> } } }>;
  film?: { seconds: number; sfx: number; hook?: { guess: string; stay: number; ok: boolean; problem: string }; checkup?: { ok: boolean; must: string[]; suggest: string[]; numbers: string[] } };
  compose: { sound: string; exported?: { path: string } }; directions: Array<{ name: string }>; chosen?: number; samples: Record<string, unknown>;
}

const board = async (pid: string): Promise<Board> => ((await (await fetch(`${BASE}/api/projects/${pid}/storyboard`, { headers: { "x-aicut-client": "1" } })).json()) as { storyboard: Board }).storyboard;

describe.skipIf(!REAL || !existsSync(CHROME))("分镜真档：从首页一句话到成片", () => {
  it("makes each topic into a film through the home page, the chat and the 分镜 view", { timeout: (DIRECTIONS_MS + FILM_MS) * TOPICS.length + 10 * 60_000 }, async () => {
    const out = join(process.cwd(), ".aicut-dev", "e2e-sb", new Date().toISOString().replace(/[:.]/g, "-"));
    await mkdir(out, { recursive: true });
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ executablePath: CHROME, headless: true });
    const summary: string[] = [];
    try {
      for (const topic of TOPICS) {
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        const t0 = Date.now();
        const lap = (what: string) => summary.push(`${topic}｜${what}｜${Math.round((Date.now() - t0) / 1000)} 秒`);
        const shot = (name: string) => page.screenshot({ path: join(out, `${topic.slice(0, 12)}-${name}.png`) });

        // 1. the home page: one sentence, 开始 → a new project, the editor
        await page.goto(BASE);
        await page.getByRole("textbox", { name: "想做什么视频" }).fill(topic);
        await page.getByRole("textbox", { name: "想做什么视频" }).press("Enter");
        await page.waitForURL(/[?&]project=prj_/, { timeout: 60_000 });
        const pid = new URL(page.url()).searchParams.get("project")!;
        // the editor lands on 分镜 when only an idea was said (until the home page does it, switch by hand)
        if ((await page.getByTestId("view-storyboard").getAttribute("aria-checked")) !== "true") await page.getByTestId("view-storyboard").click();

        // 2. the chat's AI opens the storyboard and comes back with 3 directions
        await page.getByTestId("sbv-dir-2").waitFor({ timeout: DIRECTIONS_MS });
        lap("3 个方向");
        await shot("方向");
        await page.getByTestId("sbv-dir-0").getByRole("button", { name: "用这个" }).click();
        await page.getByTestId("sbv-shot-3").waitFor({ timeout: DIRECTIONS_MS });
        lap("分镜");
        await shot("分镜");

        // 3. 出片, then the film on the 分镜 view
        await page.getByTestId("sbv-film-go").click();
        await page.getByTestId("sbv-film-video").waitFor({ timeout: FILM_MS });
        lap("成片");
        await shot("成片");
        const b = await board(pid);
        await writeFile(join(out, `${topic.slice(0, 12)}.json`), JSON.stringify(b, null, 1));

        // 4. 到时间线精修
        await page.getByTestId("sbv-to-timeline").click();
        await page.getByTestId("view-timeline").waitFor();
        await shot("时间线");

        const c = b.film?.checkup;
        const left = b.shots.filter((s) => (s.clip.review?.findings ?? []).some((f) => f.kind === "observed")).length;
        summary.push(`${topic}｜方向「${b.directions[b.chosen ?? 0]?.name}」｜${b.shots.length} 镜 ${Math.round(b.film?.seconds ?? 0)} 秒｜音效 ${b.film?.sfx ?? 0} 个｜开头 ${b.film?.hook ? `${b.film.hook.stay}/10${b.film.hook.ok ? "" : " 不够抓人"}` : "?"}｜体检必须改 ${c?.must.length ?? "?"} 条、建议 ${c?.suggest.length ?? "?"} 条｜${(c?.numbers ?? []).join("；")}｜自查留着问题的镜头 ${left} 个｜页面报错 ${errors.length} 个`);
        for (const m of c?.must ?? []) summary.push(`  必须改：${m}`);
        for (const m of c?.suggest ?? []) summary.push(`  建议：${m}`);
        if (b.film?.hook && !b.film.hook.ok) summary.push(`  开头：观众以为在讲「${b.film.hook.guess}」；${b.film.hook.problem}`);
        expect(b.compose.exported?.path).toBeTruthy();
        await page.close();
      }
    } finally {
      await writeFile(join(out, "summary.txt"), `${summary.join("\n")}\n`);
      await browser.close();
      console.log(summary.join("\n"));
    }
  });
});
