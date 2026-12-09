import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildMotionPage } from "../src/core/motion/page.ts";
import { REPO_ROOT } from "../src/server/config.ts";
import { checkReproducible } from "../src/server/motion/check.ts";
import { measureShot, probeFrames, renderChunks, renderFrames, renderShotVideo, stopMotionRenderers, type Thumb } from "../src/server/motion/renderer.ts";

/**
 * 直接跳到某一帧时画面还没画好：安装版里机器忙的时候，小样（新开窗口、直接跳到这一帧）截出来除了最上面几行整帧纯黑，
 * 小样复查对着黑屏改页面，最后把画面改空了。原因是截图只核对了底下的帧号色条，大画布的图块还没画好也照截。
 * 这里用一个「跳到这一帧以后过 300 毫秒才画出来」的页面模拟这种情况（一整块纯黑盖着，过一会儿才拿掉）：
 * 新开窗口的第一次截图要认出大片纯黑、等重绘再截；底色本来就是黑的页面、真画了大片黑的页面，不能卡住也不能出错。
 */

const ELECTRON = join(REPO_ROOT, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
const run = existsSync(ELECTRON) && process.env.AICUT_SKIP_ELECTRON !== "1" ? describe : describe.skip;
const SIZE = { width: 540, height: 960 };
const FPS = 30;

let dir = "";
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), "aicut-unpainted-")); });
afterAll(async () => { await stopMotionRenderers(); await rm(dir, { recursive: true, force: true }); });

/** 小图（BGRA）里纯黑像素占多少 */
async function blackShare(t: Thumb): Promise<number> {
  const px = await readFile(t.file);
  let black = 0;
  for (let i = 0; i < px.length; i += 4) if (px[i]! <= 2 && px[i + 1]! <= 2 && px[i + 2]! <= 2) black++;
  return black / (px.length / 4);
}

/** 渲染器这一趟：等过以后画出来了几次（waited）、等满了还是黑几次（kept）、等满的帧被跑热的窗口重截换掉了几次（redone）（result.json 的 unpainted） */
async function unpainted(outDir: string): Promise<{ waited: number; kept: number; redone?: number }> {
  const r = JSON.parse(await readFile(join(outDir, "result.json"), "utf8")) as { unpainted?: { waited: number; kept: number; redone?: number } };
  return r.unpainted ?? { waited: 0, kept: 0 };
}

/**
 * 这一段里把渲染器的等待上限写成 ms 毫秒（真实时间）。AICUT_UNPAINTED_MS 只给测试用：产品里不设，渲染器用自己的默认上限。
 * 测试都把上限写明，结果才不看机器忙不忙（机器负载 15–30 时默认上限被用完，测试失败过一次）
 */
async function withCap<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  const before = process.env.AICUT_UNPAINTED_MS;
  process.env.AICUT_UNPAINTED_MS = String(ms);
  try {
    return await fn();
  } finally {
    if (before === undefined) delete process.env.AICUT_UNPAINTED_MS;
    else process.env.AICUT_UNPAINTED_MS = before;
  }
}

/** 灰底上一个白方块，位置跟着 t 走 */
const BOX = `<div id="box" style="position:absolute;top:400px;left:0;width:200px;height:200px;background:#e8e8e8"></div>`;
const MOVE = `document.getElementById("box").style.left = (40 + t * 100).toFixed(1) + "px";`;

let n = 0;
async function shot(source: string, background: string, frames: number[]) {
  const page = buildMotionPage(source, { ...SIZE, background });
  const d = join(dir, `p${n++}`);
  const started = Date.now();
  const probe = await probeFrames(d, { page, ...SIZE, fps: FPS }, frames);
  const probeMs = Date.now() - started;
  const seq = await renderFrames(join(d, "seq"), { page, ...SIZE, fps: FPS }, frames, { thumbs: frames });
  return { probe, seq, probeMs, probeRetries: await unpainted(join(d, "probe")), seqRetries: await unpainted(join(d, "seq", "frames")) };
}

/**
 * 一整块纯黑盖住画面，第一次调用 render 之后 300 毫秒（真实时间）才拿掉：就像图块还没画好。
 * 页面里的 setTimeout 已经换成虚拟时钟（runtime.ts），这里用运行时留下的真实定时器。
 */
const LATE = `<div id="cover" style="position:absolute;inset:0;background:#000;z-index:10"></div>${BOX}<script>
window.render = (t) => { ${MOVE} if (!window.__late) window.__late = window.__motionNativeSetTimeout(() => document.getElementById("cover").remove(), 300); };
</script>`;

run("直接跳到某一帧时画面还没画好（真实离屏渲染）", () => {
  it("复现：关掉「大片纯黑就重截」，这个页面的小样截出来就是纯黑（修之前安装版的样子）", { timeout: 60_000 }, async () => {
    const r = await withCap(0, () => shot(LATE, "#505050", [15]));
    expect(r.probe.errors).toEqual([]);
    expect(await blackShare(r.probe.probes[0]!.thumb)).toBeGreaterThan(0.95);
  });

  it("跳到这一帧以后过一会儿才画出来：小样和成片第一帧都等画好再截，不交纯黑的图（上限 20 秒，机器再忙也等得到）", { timeout: 120_000 }, async () => {
    const r = await withCap(20_000, () => shot(LATE, "#505050", [15, 45]));
    expect(r.probe.errors).toEqual([]);
    expect(r.probe.probes).toHaveLength(2);
    for (const p of r.probe.probes) expect(await blackShare(p.thumb)).toBeLessThan(0.05);
    // 两个探针各新开两次窗口，每次都等到画出来
    expect(r.probeRetries).toMatchObject({ waited: 4, kept: 0 });
    // 成片：同一个窗口，只有第一帧要等，第二帧已经画好
    const seqBlack = await Promise.all(r.seq.frames.map((f) => blackShare(f.thumb!)));
    expect(seqBlack.every((b) => b < 0.05)).toBe(true);
    expect(r.seqRetries).toMatchObject({ waited: 1, kept: 0 });
    // 两边截到的是同一张画
    expect(r.seq.frames.map((f) => f.hash)).toEqual(r.probe.probes.map((p) => p.hash));
  });

  it("每个新窗口自己等：前一个窗口等满了，后面的窗口照样等到画好（不再「一趟只等一次」）", { timeout: 120_000 }, async () => {
    // 第 15 帧一直盖着（等满上限照用）；别的帧 300 毫秒后拿掉。小样按 15、45、75 的顺序开窗口
    const source = `<div id="cover" style="position:absolute;inset:0;background:#000;z-index:10"></div>${BOX}<script>
window.render = (t) => { ${MOVE} if (Math.round(t * 30) !== 15 && !window.__late) window.__late = window.__motionNativeSetTimeout(() => document.getElementById("cover").remove(), 300); };
</script>`;
    const r = await withCap(5_000, () => shot(source, "#505050", [15, 45, 75]));
    expect(r.probe.errors).toEqual([]);
    const black = await Promise.all(r.probe.probes.map((p) => blackShare(p.thumb)));
    expect(black[0]).toBeGreaterThan(0.95);
    expect(black[1]).toBeLessThan(0.05);
    expect(black[2]).toBeLessThan(0.05);
    // 第 15 帧开了两次窗口，两次都等满；45、75 各两次都等到了
    expect(r.probeRetries).toMatchObject({ waited: 4, kept: 2 });
  });

  it("底色本来就是纯黑的页面：大片黑是画出来的，一次也不等", { timeout: 60_000 }, async () => {
    const r = await shot(`${BOX}<script>window.render = (t) => { ${MOVE} };</script>`, "#000", [15, 45]);
    expect(r.probe.errors).toEqual([]);
    expect(r.probeRetries).toMatchObject({ waited: 0, kept: 0 });
    expect(r.seqRetries).toMatchObject({ waited: 0, kept: 0 });
    for (const p of r.probe.probes) expect(await blackShare(p.thumb)).toBeGreaterThan(0.5);
  });

  it("等满照用：灰底上一直是一大片黑（永远不会「画好」），等满上限（200 毫秒）就照用，不报错、不卡住", { timeout: 60_000 }, async () => {
    const source = `<div style="position:absolute;left:0;top:0;width:540px;height:700px;background:#000"></div>${BOX}<script>window.render = (t) => { ${MOVE} };</script>`;
    const r = await withCap(200, () => shot(source, "#505050", [15, 45]));
    expect(r.probe.errors).toEqual([]);
    for (const p of r.probe.probes) expect(await blackShare(p.thumb)).toBeGreaterThan(0.5);
    expect(r.probeRetries.waited).toBe(0);
    expect(r.probeRetries.kept).toBeGreaterThanOrEqual(1);
    expect(r.probeMs).toBeLessThan(10_000);
  });
});

/**
 * 比等待上限还晚才画出来（把不压机器的复现做成正式测试）：新开的窗口跳到某一帧，一整块纯黑盖着，
 * 2.5 秒以后、或者这个窗口再渲一次时才拿掉。后一半模拟真实情况：窗口多干一会儿活，图块就赶上了；
 * 只靠定时器的话，同一个窗口接着渲的帧也全黑，真实情况不会这样。默认上限，机器再忙也只会更晚，结果不变。
 */
const SLOW = `<div id="cover" style="position:absolute;inset:0;background:#000;z-index:10"></div>${BOX}<script>
let calls = 0;
const uncover = () => { const c = document.getElementById("cover"); if (c) c.remove(); };
window.render = (t) => { ${MOVE} calls += 1; if (calls > 1) uncover(); else window.__motionNativeSetTimeout(uncover, 2500); };
</script>`;
/** 灰底上真画了一大片纯黑（three.js 不设底色时就是黑的）：画面本来就这样，不是没画好 */
const REAL_BLACK = `<canvas id="c" width="540" height="960" style="position:absolute;left:0;top:0"></canvas>${BOX}<script>
const g = document.getElementById("c").getContext("2d");
window.render = (t) => { ${MOVE} g.clearRect(0, 0, 540, 960); g.fillStyle = "#000"; g.fillRect(0, 0, 540, 700); };
</script>`;

run("等满还是黑：用跑热的窗口重截确认（真实离屏渲染）", () => {
  it("比上限晚才画出来：6 张小样都不黑，成片第一帧不黑（改之前 6 张全黑、第一帧黑）", { timeout: 120_000 }, async () => {
    const r = await shot(SLOW, "#505050", [15, 45, 75]);
    expect(r.probe.errors).toEqual([]);
    expect(r.probe.probes).toHaveLength(3);
    for (const p of r.probe.probes) {
      expect(p.same).toBe(true); // 两次都换成了确认时截的
      expect(await blackShare(p.thumb)).toBeLessThan(0.05);
    }
    const seqBlack = await Promise.all(r.seq.frames.map((f) => blackShare(f.thumb!)));
    expect(seqBlack.every((b) => b < 0.05)).toBe(true);
    expect(r.probeRetries.redone).toBe(6);
    expect(r.seqRetries.redone).toBe(1);
    // 小样和从头渲的同一帧一样：确认换上的就是这一帧该有的样子
    expect((await checkReproducible(r.probe.probes, r.seq.frames, FPS)).findings).toEqual([]);
  });

  it("分段并行渲成片（3 秒以上分 4 段）：每段的第一帧都不黑，以前第 2–4 段的第一帧没人比对", { timeout: 180_000 }, async () => {
    const seconds = 3.5;
    const total = Math.round(seconds * FPS);
    const starts = renderChunks(total, false).map((c) => c[0]!);
    expect(starts.length).toBeGreaterThan(1);
    const page = buildMotionPage(SLOW, { ...SIZE, background: "#505050" });
    const v = await renderShotVideo(join(dir, `p${n++}`), { page, ...SIZE, fps: FPS }, seconds, { thumbs: starts });
    expect(v.errors).toEqual([]);
    expect(v.frames).toHaveLength(total);
    const black = await Promise.all(starts.map(async (i) => [i, await blackShare(v.frames[i]!.thumb!)] as const));
    expect(black.filter(([, b]) => b > 0.05)).toEqual([]);
    expect(v.unpainted?.redone).toBe(starts.length);
  });

  it("等待上限按页面自己跑了多少帧算：页面每一帧都很慢（像机器忙），2.5 秒后才画出来，新开的窗口里就等得到，不用等满", { timeout: 120_000 }, async () => {
    // 页面每一帧都空转一阵（真实的帧回调里），一秒只跑几十帧；纯黑 2.5 秒（真实时间）后拿掉
    const source = `<div id="cover" style="position:absolute;inset:0;background:#000;z-index:10"></div>${BOX}<script>
window.__spin = 0;
const busy = () => { let x = 0; for (let k = 0; k < 2e7; k++) x = (x + k * 7) % 1000003; window.__spin += x; window.__motionNativeRAF(busy); };
window.render = (t) => { ${MOVE} if (!window.__late) { window.__late = window.__motionNativeSetTimeout(() => document.getElementById("cover").remove(), 2500); window.__motionNativeRAF(busy); } };
</script>`;
    const r = await shot(source, "#505050", [15]);
    expect(r.probe.errors).toEqual([]);
    expect(await blackShare(r.probe.probes[0]!.thumb)).toBeLessThan(0.05);
    // 两个窗口都在等的时候就画出来了（按真实时间 1.5 秒算会等满）
    expect(r.probeRetries).toMatchObject({ waited: 2, kept: 0 });
  });

  it("真画了大片黑的页面：确认后照旧是黑的，不换、不报错，小样和从头渲的一样", { timeout: 120_000 }, async () => {
    const r = await withCap(300, () => shot(REAL_BLACK, "#505050", [15, 45]));
    expect(r.probe.errors).toEqual([]);
    for (const p of r.probe.probes) expect(await blackShare(p.thumb)).toBeGreaterThan(0.5);
    expect(r.probeRetries.redone ?? 0).toBe(0);
    expect(r.seqRetries.redone ?? 0).toBe(0);
    expect((await checkReproducible(r.probe.probes, r.seq.frames, FPS)).findings).toEqual([]);
  });

  it("确认时也等满、两次截的不一样、还是大片黑（像一直没画完）：这一段重渲一次，还这样就报出是哪几帧", { timeout: 180_000 }, async () => {
    // 每个窗口第一次 render 整屏纯黑；之后黑底上一条灰带，位置跟着这个窗口 render 的次数走：每次截的都不一样，又总是大片黑
    const source = `<div id="cover" style="position:absolute;inset:0;background:#000;z-index:10"><div id="band" style="position:absolute;left:0;width:540px;height:80px;background:#808080;display:none"></div></div><script>
let calls = 0;
window.render = (t) => { calls += 1; const b = document.getElementById("band"); if (calls > 1) { b.style.display = "block"; b.style.top = ((calls * 53) % 800) + "px"; } };
</script>`;
    const seconds = 3.5;
    const starts = renderChunks(Math.round(seconds * FPS), false).map((c) => c[0]!);
    const page = buildMotionPage(source, { ...SIZE, background: "#505050" });
    const v = await withCap(300, () => renderShotVideo(join(dir, `p${n++}`), { page, ...SIZE, fps: FPS }, seconds));
    expect(v.errors).toEqual([]);
    expect(v.unpainted?.left).toEqual(starts);
    expect(v.unpainted?.retried).toBe(starts.length);
  });
});

/**
 * 机器很忙时，新开窗口第一次截到的可能还是打开页面时的那一帧（还没跳到这一帧）。别的帧靠底下的帧号条认得出来；
 * 第 0 帧的帧号是「全黑」，深色底的页面在帧号条还没画上时那一条就是页面底色，也读成 0，旧的那一帧就被当成第 0 帧截走了
 * （全量测试负载 30–47，第 0 帧两张小样一张没有颗粒层，整帧差 15 级，当成「不可复现」交回 AI 多改了一版）。
 * 这里在每个窗口第一次跳帧时用页面底色盖住帧号条、画布上先什么都不画，页面自己再跑 8 帧（真实的帧回调）才画上、拿掉，
 * 模拟截到的是旧的那一帧：渲染器跳完帧要等 3 帧才截图，第一次截图时还盖着；按帧数算，机器忙不忙都是这个先后。
 */
const STALE_BG = "#0E1117";
const STALE = `<canvas id="c" width="540" height="960" style="position:absolute;left:0;top:0"></canvas><script>
const g = document.getElementById("c").getContext("2d");
const draw = () => { g.clearRect(0, 0, 540, 960); g.fillStyle = "#f0c040"; g.fillRect(40, 400, 200, 200); };
const after = (n, fn) => window.__motionNativeRAF(() => (n > 1 ? after(n - 1, fn) : fn()));
window.render = (t) => {
  if (window.__stale) return draw();
  window.__stale = true;
  const cover = document.createElement("div");
  cover.style.cssText = "position:fixed;left:0;top:960px;width:540px;height:8px;background:${STALE_BG};z-index:2147483647";
  document.documentElement.appendChild(cover);
  after(8, () => { draw(); cover.remove(); });
};
</script>`;

/** 小图（BGRA）里那块黄色方块的像素占多少（方块 200×200，整帧的 7.7%） */
async function yellowShare(t: Thumb): Promise<number> {
  const px = await readFile(t.file);
  let y = 0;
  for (let i = 0; i < px.length; i += 4) if (px[i + 2]! > 200 && px[i + 1]! > 150 && px[i]! < 120) y++;
  return y / (px.length / 4);
}

run("第 0 帧截到的是旧的那一帧（真实离屏渲染）", () => {
  it("深色底页面：小样、从头渲、量画面、成片的第 0 帧都等到真画好再截，和第 3 帧一样有方块；小样和成片对得上", { timeout: 120_000 }, async () => {
    const files = { page: buildMotionPage(STALE, { ...SIZE, background: STALE_BG }), ...SIZE, fps: FPS };
    const d = join(dir, `p${n++}`);
    const probe = await probeFrames(d, files, [0, 3]);
    const seq = await renderFrames(join(d, "seq"), files, [0, 1, 2, 3], { thumbs: [0, 3] });
    expect(probe.errors).toEqual([]);
    for (const p of probe.probes) expect({ index: p.index, yellow: await yellowShare(p.thumb) > 0.05 }).toEqual({ index: p.index, yellow: true });
    for (const f of seq.frames.filter((x) => x.thumb)) expect({ index: f.index, yellow: await yellowShare(f.thumb!) > 0.05 }).toEqual({ index: f.index, yellow: true });
    expect((await checkReproducible(probe.probes, seq.frames, FPS)).findings).toEqual([]);
    // 量画面：第一刻（新窗口）量到的画面里有方块
    const m = await measureShot(join(d, "m"), files, [0, 0.1]);
    expect(m.measure.map((x) => (x.content ?? 0) > 0.05)).toEqual([true, true]);
    // 成片：第 0 帧（第一段的开头）和小样一样
    const v = await renderShotVideo(join(d, "v"), files, 0.5);
    expect((await checkReproducible(probe.probes, v.frames, FPS)).findings).toEqual([]);
  });
});
