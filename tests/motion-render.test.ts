import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { lottieIcon } from "../src/core/motion/lottie.ts";
import { buildMotionPage } from "../src/core/motion/page.ts";
import { buildTemplateShot, MOTION_TEMPLATES } from "../src/core/motion/templates/index.ts";
import { REPO_ROOT } from "../src/server/config.ts";
import { checkReproducible } from "../src/server/motion/check.ts";
import { measureShot, probeFrames, renderFrames, stopMotionRenderers, type PageFiles } from "../src/server/motion/renderer.ts";

/**
 * 真实的离屏渲染：同一帧在新页面里渲两次必须一样，按顺序渲和直接跳到这一帧也必须一样。
 * 也确认这个检查真的会失败：读真实时间的页面、按调用次数累加的页面都要被抓出来。
 */

const ELECTRON = join(REPO_ROOT, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
const run = existsSync(ELECTRON) && process.env.AICUT_SKIP_ELECTRON !== "1" ? describe : describe.skip;
const SIZE = { width: 540, height: 960 };
const FPS = 30;

let dir = "";
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), "aicut-motion-")); });
// 先等渲染进程都退出再删临时目录（测试超时时它们可能还在跑）
afterAll(async () => { await stopMotionRenderers(); await rm(dir, { recursive: true, force: true }); });

let n = 0;
/** 探针帧在新页面里渲两次；再按顺序渲 sequence（默认就是探针帧本身）比较 */
async function check(source: string, frames: number[], assets: Record<string, string> = {}, fps = FPS, sequence?: number[]) {
  const page = buildMotionPage(source, { ...SIZE, background: "#101010" });
  const files: PageFiles = { page, ...SIZE, fps, assets };
  const d = join(dir, `p${n++}`);
  const probe = await probeFrames(join(d, "probe"), files, frames);
  const seq = await renderFrames(join(d, "seq"), files, sequence ?? [...frames].sort((a, b) => a - b));
  return { ...(await checkReproducible(probe.probes, seq.frames, fps)), errors: [...probe.errors, ...seq.errors] };
}

run("渲两次一致（真实离屏渲染）", () => {
  it("用上全部动效库的页面：新页面渲两次一样，顺序渲也一样", { timeout: 120_000 }, async () => {
    const icon = JSON.stringify(lottieIcon("check", "#4FB3E8", "#FFFFFF"));
    const source = `
<div id="box" style="position:absolute;left:20px;top:20px;width:80px;height:80px;background:#4FB3E8"></div>
<div id="lt" style="position:absolute;left:300px;top:20px;width:160px;height:160px"></div>
<svg id="vv" width="540" height="960" style="position:absolute;left:0;top:0"><path d="M40,300 C200,200 340,420 500,300" stroke="#fff" stroke-width="8" fill="none"/></svg>
<svg id="d3" width="540" height="300" style="position:absolute;left:0;top:600px"></svg>
<canvas id="cv" width="540" height="300" style="position:absolute;left:0;top:330px"></canvas>
<div id="txt" style="position:absolute;left:20px;top:200px;color:#fff;font:28px PingFang SC"></div>
<script>
const { animate } = anime;
motion.anime(animate("#box", { x: 300, rotate: 90, duration: 1200, ease: "outElastic(1, .6)", autoplay: false }), { at: 0.1 });
motion.lottie(lottie.loadAnimation({ container: document.getElementById("lt"), renderer: "svg", autoplay: false, loop: false, animationData: ${icon} }), { at: 0.2 });
motion.vivus(new Vivus("vv", { start: "manual", type: "oneByOne", duration: 60 }), { at: 0.3, duration: 1 });
motion.mojs(new mojs.Burst({ parent: document.body, left: 270, top: 480, radius: { 10: 120 }, count: 8, isShowStart: false, isShowEnd: false, children: { shape: "circle", fill: "#FFC94A", radius: { 10: 0 }, duration: 800 } }), { at: 0.5 });
const { Engine, Bodies, Composite } = Matter;
const engine = Engine.create();
Composite.add(engine.world, [Bodies.rectangle(270, 290, 540, 20, { isStatic: true }), ...Array.from({ length: 12 }, (_, i) => Bodies.circle(60 + i * 36, 20 + (i % 3) * 30, 12, { restitution: 0.5 }))]);
const sim = motion.matter(engine);
const g = document.getElementById("cv").getContext("2d");
const x = d3.scaleBand().domain(d3.range(6)).range([20, 520]).padding(0.2);
const bars = d3.select("#d3").selectAll("rect").data([3, 7, 4, 9, 6, 2]).join("rect").attr("x", (d, i) => x(i)).attr("width", x.bandwidth()).attr("fill", "#2FD483");
const dots = Array.from({ length: 30 }, () => [Math.random() * 540, Math.random() * 960]);
window.render = (t) => {
  bars.attr("y", (d) => 280 - d3.interpolateNumber(0, d * 28)(motion.progress(t, 0.2, 1, "cubicOut"))).attr("height", (d) => d3.interpolateNumber(0, d * 28)(motion.progress(t, 0.2, 1, "cubicOut")));
  g.clearRect(0, 0, 540, 300);
  g.fillStyle = "#fff";
  for (const b of sim.at(t)) { g.beginPath(); g.arc(b.x, b.y, 12, 0, 7); g.fill(); }
  for (const [a, b] of dots) g.fillRect(a % 540, b % 300, 3, 3);
  document.getElementById("txt").textContent = "t=" + t.toFixed(2) + " " + new Date().toISOString() + " " + performance.now().toFixed(1);
};
</script>`;
    const r = await check(source, [45, 3, 30, 12, 0]);
    expect(r.errors).toEqual([]);
    expect(r.findings).toEqual([]);
    expect(r.twice && r.sequential).toBe(true);
  });

  it("读真实时间的页面：新页面渲两次就不一样，检查会报出来", { timeout: 60_000 }, async () => {
    const r = await check(`<div id="t" style="position:absolute;left:10px;top:10px;color:#fff;font:40px sans-serif"></div><script>window.render = () => { document.getElementById("t").textContent = String(performance.timeOrigin); };</script>`, [5]);
    expect(r.twice).toBe(false);
    expect(r.findings.map((f) => f.what).join()).toMatch(/新页面里渲两次不一样/);
  });

  it("按调用次数累加的页面：顺序渲和直接跳到这一帧不一样，检查会报出来", { timeout: 60_000 }, async () => {
    const r = await check(`<div id="b" style="position:absolute;left:0;top:100px;width:60px;height:60px;background:#fff"></div><script>let x = 0; window.render = () => { x += 12; document.getElementById("b").style.left = x + "px"; };</script>`, [20, 10]);
    expect(r.twice).toBe(true);
    expect(r.sequential).toBe(false);
    expect(r.findings.map((f) => f.what).join()).toMatch(/直接跳到这一帧不一样/);
  });

  it("音效跟着动作：页面用同一套公式报出事件时间，Matter.js 的碰撞时刻也能拿到", { timeout: 60_000 }, async () => {
    // 摆：周期 1.2 秒，每过一次最低点（半个周期）一声嘀嗒；小球落到地面，碰撞时刻由模拟给出
    const source = `<canvas id="c" width="540" height="960"></canvas><script>
const T = 1.2, ctx = document.getElementById("c").getContext("2d");
const E = Matter.Engine.create(); const ball = Matter.Bodies.circle(270, 100, 30, { label: "ball", restitution: 0.4 }); const ground = Matter.Bodies.rectangle(270, 900, 540, 40, { isStatic: true, label: "ground" });
Matter.Composite.add(E.world, [ball, ground]); const sim = motion.matter(E);
window.render = (t) => { const a = 0.6 * Math.cos((2 * Math.PI * t) / T); ctx.fillStyle = "#101010"; ctx.fillRect(0, 0, 540, 960); ctx.fillStyle = "#fff"; ctx.fillRect(270 + 200 * Math.sin(a) - 10, 300 + 200 * Math.cos(a) - 10, 20, 20); const b = sim.at(t).find((x) => x.label === "ball"); ctx.beginPath(); ctx.arc(b.x, b.y, 30, 0, 7); ctx.fill(); };
window.soundEvents = (seconds) => [...Array.from({ length: Math.floor(seconds / (T / 2) - 0.5) + 1 }, (_, k) => ({ at: T / 4 + (k * T) / 2, sound: "tick", event: "摆过最低点" })).filter((e) => e.at <= seconds), ...sim.hits(seconds, 1).map((h) => ({ at: h.t, sound: "thud", event: h.a + " 碰到 " + h.b }))];
</script>`;
    const page = buildMotionPage(source, { ...SIZE, background: "#101010" });
    const m = await measureShot(join(dir, `p${n++}`), { page, ...SIZE, fps: FPS }, [0, 0.5, 1, 1.5, 2]);
    expect(m.errors).toEqual([]);
    const ticks = m.events!.filter((e) => e.sound === "tick").map((e) => e.at);
    expect(ticks).toEqual([0.3, 0.9, 1.5].map((x) => expect.closeTo(x, 6)));
    const hits = m.events!.filter((e) => e.sound === "thud");
    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits[0]!.at).toBeGreaterThan(0.3);
    expect(hits[0]!.at).toBeLessThan(2);
    expect(hits[0]!.event).toMatch(/ball 碰到 ground|ground 碰到 ball/);
  });

  it("量画面时标出新东西：换了构图算，同一张图上加一行小字不算", { timeout: 60_000 }, async () => {
    // 0–1 秒一个大圆；1 秒起换成一个大方块（新构图）；2 秒起在方块旁边加一行小字（不算新画面）
    const source = `<canvas id="c" width="540" height="960"></canvas><div id="t" style="position:absolute;left:40px;top:860px;color:#fff;font:20px sans-serif"></div><script>
const ctx = document.getElementById("c").getContext("2d");
window.render = (t) => { ctx.fillStyle = "#101010"; ctx.fillRect(0, 0, 540, 960); ctx.fillStyle = "#e8e8e8"; if (t < 1) { ctx.beginPath(); ctx.arc(150, 300, 120, 0, 7); ctx.fill(); } else { ctx.fillRect(250, 450, 240, 240); } document.getElementById("t").textContent = t >= 2 ? "一行小字" : ""; };
</script>`;
    const page = buildMotionPage(source, { ...SIZE, background: "#101010" });
    const m = await measureShot(join(dir, `p${n++}`), { page, ...SIZE, fps: FPS }, [0, 0.5, 1, 1.5, 2, 2.5]);
    expect(m.measure.map((f) => f.novel)).toEqual([true, false, true, false, false, false]);
  });

  it("每个知识讲解模板：从头连着渲到尾，和新页面直接跳到封面、中间、最后一帧一样", { timeout: 300_000 }, async () => {
    const image = join(dir, "example.png");
    const { run: exec } = await import("../src/server/process.ts");
    const { FFMPEG } = await import("../src/server/media.ts");
    await exec(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=600x400:d=1", "-frames:v", "1", image]);
    const results = [];
    for (let k = 0; k < MOTION_TEMPLATES.length; k += 4) {
      results.push(...(await Promise.all(MOTION_TEMPLATES.slice(k, k + 4).map(async (t) => {
        // 每秒 10 帧连着渲完整一镜：浏览器一帧接一帧沿用的东西（模糊阴影、合成层）会在这里露出来
        const fps = 10;
        const built = buildTemplateShot(t.id, t.example, { size: SIZE, seconds: t.seconds, fps });
        const last = Math.round(t.seconds * fps) - 1;
        const all = Array.from({ length: last + 1 }, (_, k) => k);
        const r = await check(built.html, [0, Math.round(last * 0.6), last], { "example.png": image }, fps, all);
        return { id: t.id, ok: r.twice && r.sequential, findings: r.findings.map((f) => f.what), errors: r.errors };
      }))));
    }
    expect(results.filter((r) => !r.ok || r.errors.length)).toEqual([]);
  });
});
