import { createRequire } from "node:module";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { DEFAULT_EPOCH, MOTION_RUNTIME_JS } from "../src/core/motion/runtime.ts";

/** 在 Node 的 vm 里给运行时一个假 window（真实浏览器里的检查在 motion-render.test.ts） */
interface Page {
  [k: string]: unknown;
  run: (js: string) => unknown;
  seek: (t: number) => Promise<unknown>;
}

function makePage(cfg: Record<string, unknown> = {}, before = ""): Page {
  const nativeRafs: Array<() => void> = [];
  const ctx: Record<string, unknown> = {
    console,
    setTimeout,
    clearTimeout,
    performance: { now: () => 987654 },
    crypto: { getRandomValues: (a: Uint8Array) => a },
    requestAnimationFrame: (cb: () => void) => nativeRafs.push(cb),
    cancelAnimationFrame: () => {},
    document: { getAnimations: () => [] },
    Matter: createRequire(import.meta.url)("matter-js"),
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(`window.__motionConfig = ${JSON.stringify(cfg)};`, ctx);
  if (before) vm.runInContext(before, ctx);
  vm.runInContext(MOTION_RUNTIME_JS, ctx);
  const page = ctx as Page;
  page.run = (js) => vm.runInContext(js, ctx);
  page.seek = (t) => vm.runInContext(`window.__motionSeek(${t})`, ctx) as Promise<unknown>;
  return page;
}

describe("可复现运行时", () => {
  it("随机数用固定种子：两个页面一样，换种子不一样", () => {
    const a = makePage().run("[Math.random(), Math.random(), Math.random()]") as number[];
    const b = makePage().run("[Math.random(), Math.random(), Math.random()]") as number[];
    const c = makePage({ seed: 7 }).run("[Math.random(), Math.random(), Math.random()]") as number[];
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    expect(a.every((x) => x >= 0 && x < 1)).toBe(true);
    expect(makePage().run("Array.from(crypto.getRandomValues(new Uint8Array(4)))")).toEqual(makePage().run("Array.from(crypto.getRandomValues(new Uint8Array(4)))"));
  });

  it("Date 和 performance.now 读帧时间", async () => {
    const p = makePage();
    expect(p.run("Date.now()")).toBe(DEFAULT_EPOCH);
    expect(p.run("performance.now()")).toBe(0);
    await p.seek(1.5);
    expect(p.run("Date.now()")).toBe(DEFAULT_EPOCH + 1500);
    expect(p.run("new Date().getTime()")).toBe(DEFAULT_EPOCH + 1500);
    expect(p.run("performance.now()")).toBe(1500);
    expect(p.run("typeof Date()")).toBe("string");
    expect(p.run("new Date(2020, 0, 1).getFullYear()")).toBe(2020);
    expect(p.run("new Date() instanceof Date")).toBe(true);
  });

  it("定时器只在定位时按到期顺序执行", async () => {
    const p = makePage();
    await p.seek(0);
    p.run(`window.log = []; setTimeout(() => log.push("b@" + performance.now()), 500); setTimeout(() => log.push("a@" + performance.now()), 200);
      const id = setTimeout(() => log.push("never"), 300); clearTimeout(id);
      let n = 0; const iv = setInterval(() => { n++; if (n === 4) clearInterval(iv); log.push("i" + n); }, 100);`);
    await p.seek(0.15);
    expect(p.run("log.slice()")).toEqual(["i1"]);
    await p.seek(1);
    expect(p.run("log.slice()")).toEqual(["i1", "a@200", "i2", "i3", "i4", "b@500"]);
  });

  it("加载阶段的定时器在第一次定位时转进虚拟时间", async () => {
    const p = makePage({}, "");
    p.run("window.fired = 0; setTimeout(() => fired++, 5000);");
    await new Promise((r) => setTimeout(r, 30));
    expect(p.run("fired")).toBe(0);
    await p.seek(4.9);
    expect(p.run("fired")).toBe(0);
    await p.seek(5);
    expect(p.run("fired")).toBe(1);
  });

  it("requestAnimationFrame 每次定位执行一轮，时间戳是帧时间", async () => {
    const p = makePage();
    p.run("window.stamps = []; const loop = (ts) => { stamps.push(ts); requestAnimationFrame(loop); }; requestAnimationFrame(loop);");
    expect(p.run("stamps.length")).toBe(0);
    await p.seek(0.5);
    await p.seek(1);
    expect(p.run("stamps.slice()")).toEqual([500, 1000]);
  });

  it("window.render 写法都能被调用，CSS 动画按 t 暂停定位", async () => {
    const p = makePage();
    p.run("window.seen = []; window.render = (t) => seen.push(t);");
    await p.seek(2);
    expect(p.run("seen.slice()")).toEqual([2]);
    // 用 function render 声明（会顶掉存取器）也照样被调用
    const q = makePage();
    q.run("var calls = []; function render(t) { calls.push(t); }");
    await q.seek(3);
    expect(q.run("calls.slice()")).toEqual([3]);
    const r = makePage();
    r.run("window.anims = [{ pause() { this.paused = true; }, currentTime: 0 }]; document.getAnimations = () => anims;");
    await r.seek(1.25);
    expect(r.run("[anims[0].paused, anims[0].currentTime]")).toEqual([true, 1250]);
  });

  it("aicutReady 等 motion.ready 的准备", async () => {
    const p = makePage();
    p.run("window.done = false; motion.ready(new Promise((r) => setTimeout(() => { done = true; r(); }, 20)));");
    await (p.run("window.aicutReady") as Promise<unknown>);
    expect(p.run("done")).toBe(true);
  });
});

describe("各库的定位适配", () => {
  it("Lottie：goToAndStop 到 (t - at) 对应的帧，到头停住", async () => {
    const p = makePage();
    p.run(`window.calls = []; const anim = { isLoaded: true, totalFrames: 60, frameRate: 30, pause() {}, addEventListener() {}, goToAndStop(f, isFrame) { calls.push([f, isFrame]); } };
      motion.lottie(anim, { at: 0.5 });`);
    await p.seek(0);
    await p.seek(1);
    await p.seek(9);
    expect(p.run("calls.slice()")).toEqual([[0, true], [15, true], [59, true]]);
  });

  it("anime.js：seek 到毫秒，不超过时长", async () => {
    const p = makePage();
    p.run(`window.calls = []; const a = { duration: 800, pause() {}, seek(ms) { calls.push(ms); } }; motion.anime(a, { at: 0.2 });`);
    await p.seek(0);
    await p.seek(0.7);
    await p.seek(3);
    expect(p.run("calls.slice()")).toEqual([0, 500, 800]);
  });

  it("Vivus：setFrameProgress 按进度画；mo.js：先回到 0 再定位，开始前不显示", async () => {
    const p = makePage();
    p.run(`window.v = []; window.m = []; motion.vivus({ stop() {}, setFrameProgress(x) { v.push(x); } }, { at: 1, duration: 2 });
      motion.mojs({ _props: { repeatTime: 1000 }, setProgress(x) { m.push(x); }, _hide() { m.push("hide"); } }, { at: 1 });`);
    await p.seek(0.5);
    await p.seek(2);
    await p.seek(5);
    await p.seek(0);
    expect(p.run("v.slice()")).toEqual([0, 0.5, 1, 0]);
    // 每次都先回到 0 再定到 p（和新页面直接跳过来是同一个起点）
    expect(p.run("m.slice()")).toEqual([0, 1, 0, 1, 0, "hide"]);
  });

  it("Matter.js：从 0 按固定步长算到 t 并缓存；跳着看和顺着看一样，两个新页面一样", async () => {
    const world = `
      const { Engine, Bodies, Composite } = Matter;
      const engine = Engine.create();
      Composite.add(engine.world, [Bodies.rectangle(200, 400, 400, 20, { isStatic: true }), ...Array.from({ length: 6 }, (_, i) => Bodies.circle(120 + i * 30 + Math.random() * 5, 50 + i * 20, 10, { restitution: 0.4 }))]);
      window.sim = motion.matter(engine, { step: 1000 / 60 });
      window.pos = (t) => sim.at(t).map((b) => [b.x, b.y, b.angle]);`;
    const a = makePage();
    a.run(world);
    const steps = [0.25, 0.5, 0.75, 1, 1.25, 1.5].map((t) => a.run(`JSON.stringify(pos(${t}))`));
    const jump = makePage();
    jump.run(world);
    expect(jump.run("JSON.stringify(pos(1.5))")).toBe(steps[5]);
    // 往回看读缓存，不再改刚体
    expect(a.run("JSON.stringify(pos(0.5))")).toBe(steps[1]);
    expect(steps[0]).not.toBe(steps[5]);
  });

  it("工具函数：progress 和缓动", () => {
    const p = makePage();
    expect(p.run("motion.progress(0.5, 0, 1)")).toBe(0.5);
    expect(p.run("motion.progress(-1, 0, 1)")).toBe(0);
    expect(p.run("motion.progress(2, 0, 1, 'cubicOut')")).toBe(1);
    expect(p.run("motion.ease.cubicInOut(0.5)")).toBeCloseTo(0.5);
    expect(p.run("[motion.rng(3)(), motion.rng(3)()]")).toEqual(expect.arrayContaining([expect.any(Number)]));
    expect(p.run("motion.rng(3)() === motion.rng(3)()")).toBe(true);
  });
});
