import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REPO_ROOT } from "../src/server/config.ts";
import { FFMPEG, FFPROBE } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { inspectPage, pageTarget, recordPage, type RecordResult } from "../src/server/recording/recorder.ts";

/**
 * 真实的离屏录制：一个仿网页 PPT 的小页面（Deck / Motion 接口、视图过渡翻页、分步入场、一直在转的角标、翻页时放一段声音），
 * 照脚本录下来。要的是：帧数对、停着的地方定格、一直在动的地方不定格、两遍逐帧一样、声音混进去了。
 *
 * 会起 Electron 和 FFmpeg，属于 heavy 组：vite.config.ts 的 HEAVY_TESTS 里有 "recording-render" 才跑
 * （或者设 AICUT_RECORDING_E2E=1 单独跑），免得挤在快速组里和别的测试抢 CPU。
 */

const ELECTRON = join(REPO_ROOT, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
const inHeavy = readFileSync(join(REPO_ROOT, "vite.config.ts"), "utf8").includes('"recording-render"');
const enabled = existsSync(ELECTRON) && process.env.AICUT_SKIP_ELECTRON !== "1" && (inHeavy || process.env.AICUT_RECORDING_E2E === "1");
const suite = enabled ? describe : describe.skip;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>测试讲稿</title><style>
html,body{margin:0;width:100%;height:100%;background:#f3efe8;font:48px sans-serif;overflow:hidden}
.slide{position:absolute;inset:0;display:none;padding:60px}
.slide.is-active{display:block}
.step{opacity:0}
.step.on{animation:rise .6s ease-out forwards}
@keyframes rise{from{opacity:0;transform:translateY(40px)}to{opacity:1;transform:none}}
#spin{position:absolute;right:30px;bottom:30px;width:60px;height:60px;background:#c4501a}
.notes{display:none}
</style></head><body>
<section class="slide is-active"><h1>第一页 开场</h1><aside class="notes">大家好，今天讲录屏</aside></section>
<section class="slide"><h1>第二页 两步</h1><p class="step" data-step="1">第一步出现</p><p class="step" data-step="2">第二步出现</p><aside class="notes">这一页分两步讲</aside><div id="spin"></div></section>
<section class="slide"><h1>第三页 结束</h1><aside class="notes">谢谢大家</aside></section>
<audio id="ding" src="ding.wav"></audio>
<script>
const slides = [...document.querySelectorAll(".slide")];
let i = 0, step = 0;
function show(n) { slides.forEach((s, k) => s.classList.toggle("is-active", k === n)); i = n; step = 0; slides[n].querySelectorAll(".step").forEach((e) => e.classList.remove("on")); }
window.Motion = { stepCount: (s) => s.querySelectorAll(".step").length };
window.Deck = {
  get slides() { return slides; }, get index() { return i; }, get step() { return step; },
  go(n, o) { if (document.startViewTransition) document.startViewTransition(() => show(n)); else show(n); if (n === 1) document.getElementById("ding").play(); },
  next() { const steps = slides[i].querySelectorAll(".step"); if (step < steps.length) steps[step++].classList.add("on"); else this.go(Math.min(i + 1, slides.length - 1)); },
  prev() { this.go(Math.max(0, i - 1)); },
};
// 一直在动：第二页的角标按帧回调转
const spin = document.getElementById("spin");
(function tick(t) { spin.style.transform = "rotate(" + (t / 4 % 360) + "deg)"; requestAnimationFrame(tick); })(0);
setTimeout(() => document.documentElement.setAttribute("data-deck-ready", "1"), 50);
</script></body></html>`;

const FPS = 20;
const SIZE = { width: 640, height: 360 };
const ACTIONS = [
  { kind: "go" as const, at: 0.5, page: 1 },
  { kind: "go" as const, at: 1.5, page: 2 },
  { kind: "next" as const, at: 2.5 },
  { kind: "next" as const, at: 3.2 },
  { kind: "go" as const, at: 4.2, page: 3 },
];
const SECONDS = 6;

let dir = "";
let page = "";
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "aicut-recording-"));
  page = join(dir, "deck.html");
  await writeFile(page, PAGE);
  await run(FFMPEG, ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=880:duration=0.6", join(dir, "ding.wav")]);
});
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

const record = (n: number) => recordPage(pageTarget(page), { ...SIZE, fps: FPS, seconds: SECONDS, actions: ACTIONS, out: join(dir, `out-${n}.mp4`), workDir: join(dir, `work-${n}`) });

async function streams(file: string) {
  const r = await run(FFPROBE, ["-v", "error", "-count_frames", "-show_entries", "stream=codec_type,nb_read_frames,width,height", "-of", "json", file]);
  return (JSON.parse(r.stdout) as { streams: Array<{ codec_type: string; nb_read_frames?: string; width?: number; height?: number }> }).streams;
}

suite("照脚本录网页（真实离屏录制）", () => {
  it("读得出网页 PPT 的页、步和讲稿备注", { timeout: 120_000 }, async () => {
    const r = await inspectPage(pageTarget(page), join(dir, "inspect"), SIZE);
    expect(r.deck.kind).toBe("deck");
    expect(r.deck.title).toBe("测试讲稿");
    expect(r.deck.pages.map((p) => [p.n, p.steps, p.notes])).toEqual([[1, 0, "大家好，今天讲录屏"], [2, 2, "这一页分两步讲"], [3, 0, "谢谢大家"]]);
    expect(r.deck.pages[1]!.text).toContain("第二页");
    expect(r.deck.pages[1]!.stepTexts).toEqual(["第一步出现", "第二步出现"]);
    expect(r.deck.pages[1]!.text).not.toContain("这一页分两步讲");
  });

  let first: RecordResult;
  it("帧数对，停着的定格，一直在动的那页逐帧，翻页时放的声音混进去了", { timeout: 300_000 }, async () => {
    first = await record(1);
    expect(first.frames).toBe(SECONDS * FPS);
    expect(first.rendered + first.held).toBe(first.frames);
    expect(first.held).toBeGreaterThan(0);
    expect(first.failedActions).toEqual([]);
    // 第二页（1.5–4.2 秒）角标一直在转：这一段里没有定格
    const p2 = { from: 1.5 * FPS, to: 4.2 * FPS };
    expect(first.spans.filter((s) => s.kind === "hold" && s.from < p2.to && s.to > p2.from + 1)).toEqual([]);
    // 第三页停着：最后有定格
    expect(first.spans.at(-1)!.kind).toBe("hold");
    expect(first.mixed).toBe(1);
    const st = await streams(first.file);
    const v = st.find((s) => s.codec_type === "video")!;
    expect([v.width, v.height, Number(v.nb_read_frames)]).toEqual([SIZE.width, SIZE.height, SECONDS * FPS]);
    expect(st.some((s) => s.codec_type === "audio")).toBe(true);
  });

  it("同一个脚本录两遍，逐帧一样", { timeout: 300_000 }, async () => {
    const second = await record(2);
    expect(second.spans).toEqual(first.spans);
    const diff = second.hashes.filter(([k, h], i) => first.hashes[i]?.[0] !== k || first.hashes[i]?.[1] !== h).map(([k]) => k);
    expect(diff).toEqual([]);
  });
});
