import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { DATE_ORIGIN, PERF_ORIGIN, RECORDING_CLOCK_JS } from "../src/core/recording/clock.ts";

/** 一个假的 Web 动画：只记暂停、定位和结束 */
class FakeAnimation {
  currentTime: number | null = 0;
  paused = false;
  finished = false;
  playbackRate = 1;
  constructor(public readonly name: string, private readonly end: number, private readonly delay = 0) {}
  effect = { getComputedTiming: () => ({ endTime: this.end }), getTiming: () => ({ delay: this.delay }) };
  pause() { this.paused = true; }
  finish() { this.finished = true; this.currentTime = this.end; }
}

interface Page {
  run: (js: string) => unknown;
  transitions: Array<() => void>;
  anims: FakeAnimation[];
  realTimers: Array<() => void>;
  realFrames: Array<(t: number) => void>;
  advance: (ms: number) => Promise<unknown>;
}

function makePage(): Page {
  const anims: FakeAnimation[] = [];
  const realTimers: Array<() => void> = [];
  const realFrames: Array<(t: number) => void> = [];
  const transitions: Array<() => void> = [];
  let real = 5000;
  const ctx: Record<string, unknown> = {
    Math: Object.create(Math),
    Date,
    Uint8Array,
    Promise,
    Map,
    WeakSet,
    Array,
    Function,
    performance: { now: () => (real += 7) },
    setTimeout: (fn: () => void) => { realTimers.push(fn); return realTimers.length; },
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: (fn: (t: number) => void) => { realFrames.push(fn); return realFrames.length; },
    cancelAnimationFrame: () => {},
    crypto: { getRandomValues: (a: Uint8Array) => a },
    document: {
      getAnimations: () => anims,
      querySelectorAll: () => [],
      // a view transition is ready only after a real repaint: here when the test says so
      startViewTransition: (update: () => void) => {
        let ready!: () => void;
        const vt = { ready: new Promise<void>((r) => { ready = r; }) };
        transitions.push(() => { update(); ready(); });
        return vt;
      },
    },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(RECORDING_CLOCK_JS, ctx);
  return {
    run: (js) => vm.runInContext(js, ctx),
    anims,
    transitions,
    realTimers,
    realFrames,
    advance: (ms) => vm.runInContext(`window.__rec.advanceTo(${ms})`, ctx) as Promise<unknown>,
  };
}

describe("录网页的虚拟时钟", () => {
  it("随机数从装上起就是固定种子：两个页面取到的一样", () => {
    const a = makePage().run("[Math.random(), Math.random()]");
    const b = makePage().run("[Math.random(), Math.random()]");
    expect(a).toEqual(b);
  });

  it("start 之前按真实时间，之后时钟从固定起点走、只在推进时走", async () => {
    const p = makePage();
    expect(p.run("performance.now()")).not.toBe(PERF_ORIGIN);
    p.run("window.__rec.start()");
    expect(p.run("performance.now()")).toBe(PERF_ORIGIN);
    expect(p.run("Date.now()")).toBe(DATE_ORIGIN);
    expect(p.run("new Date().getTime()")).toBe(DATE_ORIGIN);
    await p.advance(250);
    expect(p.run("performance.now()")).toBe(PERF_ORIGIN + 250);
    expect(p.run("new Date(2020, 0, 1).getFullYear()")).toBe(2020);
  });

  it("start 之前的定时器交给真实时间；之后的进虚拟队列，按到期先后执行", async () => {
    const p = makePage();
    p.run("window.log = []; setTimeout(() => log.push('real'), 10)");
    expect(p.realTimers).toHaveLength(1);
    p.realTimers[0]!();
    expect(p.run("log")).toEqual(["real"]);
    p.run("log.length = 0; window.__rec.start(); setTimeout(() => log.push('b@' + performance.now()), 200); setTimeout(() => log.push('a@' + performance.now()), 100)");
    expect(p.realTimers).toHaveLength(1);
    await p.advance(150);
    expect(p.run("log")).toEqual([`a@${PERF_ORIGIN + 100}`]);
    await p.advance(300);
    expect(p.run("log")).toEqual([`a@${PERF_ORIGIN + 100}`, `b@${PERF_ORIGIN + 200}`]);
  });

  it("start 时还没触发的真实定时器和帧回调转进虚拟队列：一次性的在 0 秒按先后触发，之后不再按真实时间冒出来", async () => {
    const p = makePage();
    p.run("window.log = []; setTimeout(() => log.push('hide@' + performance.now()), 2500); requestAnimationFrame((t) => log.push('raf@' + t)); setInterval(() => log.push('tick@' + performance.now()), 400)");
    p.run("window.__rec.start()");
    for (const fn of p.realTimers) fn();
    for (const fn of p.realFrames) fn(99999);
    expect(p.run("log")).toEqual([]);
    await p.advance(0);
    expect(p.run("log")).toEqual([`hide@${PERF_ORIGIN}`, `raf@${PERF_ORIGIN}`]);
    await p.advance(800);
    expect(p.run("log")).toEqual([`hide@${PERF_ORIGIN}`, `raf@${PERF_ORIGIN}`, `tick@${PERF_ORIGIN + 400}`, `tick@${PERF_ORIGIN + 800}`]);
  });

  it("帧回调每次推进只给一次，拿到的是虚拟时间", async () => {
    const p = makePage();
    p.run("window.__rec.start(); window.ts = []; const tick = (t) => { ts.push(t); requestAnimationFrame(tick); }; requestAnimationFrame(tick)");
    await p.advance(16);
    await p.advance(33);
    expect(p.run("ts")).toEqual([PERF_ORIGIN + 16, PERF_ORIGIN + 33]);
    expect(p.realFrames).toHaveLength(0);
  });

  it("新动画从第一次被看到的虚拟时刻起算，不看它自己报的进度", async () => {
    const p = makePage();
    p.run("window.__rec.start()");
    await p.advance(1000);
    const a = new FakeAnimation("rise", 600);
    a.currentTime = 437; // 真实时间里已经跑了一段：不能用
    p.anims.push(a);
    await (p.run("window.__rec.act(() => {})") as Promise<unknown>);
    expect(a.currentTime).toBe(0);
    expect(a.paused).toBe(true);
    await p.advance(1300);
    expect(a.currentTime).toBe(300);
  });

  it("播完的动画结束掉，之后不再当成新的重放", async () => {
    const p = makePage();
    p.run("window.__rec.start()");
    const a = new FakeAnimation("fade", 400);
    p.anims.push(a);
    await p.advance(0);
    await p.advance(500);
    expect(a.finished).toBe(true);
    a.currentTime = 400;
    await p.advance(600);
    expect(a.currentTime).toBe(400);
  });

  it("加载时已经在跑的动画，start 时一律从 0 重新起", async () => {
    const p = makePage();
    const loop = new FakeAnimation("loop", Infinity);
    loop.currentTime = 1234;
    p.anims.push(loop);
    p.run("window.__rec.start()");
    expect(loop.currentTime).toBe(0);
    await p.advance(250);
    expect(loop.currentTime).toBe(250);
  });

  it("翻页起了视图过渡：等它准备好才登记动画，登记在翻页那一刻（不管浏览器晚了几帧）", async () => {
    const p = makePage();
    p.run("window.__rec.start()");
    await p.advance(2000);
    const vtAnim = new FakeAnimation("::view-transition", 500);
    (p.run("window") as Record<string, unknown>).addAnim = () => p.anims.push(vtAnim);
    const acted = p.run("window.__rec.act(() => document.startViewTransition(() => addAnim()))") as Promise<unknown>;
    let settled = false;
    void acted.then(() => { settled = true; });
    await new Promise((r) => setTimeout(r, 5));
    expect(settled).toBe(false);
    expect(p.anims).toHaveLength(0);
    p.transitions.shift()!();
    await acted;
    expect(vtAnim.currentTime).toBe(0);
    await p.advance(2250);
    expect(vtAnim.currentTime).toBe(250);
  });

  it("接下来什么时候会变：定时器、延迟中的动画开动时、正在动的动画结束时；空转的帧回调不算", async () => {
    const p = makePage();
    p.run("window.__rec.start(); const loop = () => requestAnimationFrame(loop); loop()");
    await p.advance(100);
    expect(p.run("window.__rec.pending()")).toBe(null);
    p.anims.push(new FakeAnimation("late", 2000, 1500));
    await p.advance(200);
    expect(p.run("window.__rec.pending()")).toBe(1700);
    p.run("setTimeout(() => {}, 300)");
    expect(p.run("window.__rec.pending()")).toBe(500);
    await p.advance(600);
    await p.advance(1800);
    expect(p.run("window.__rec.pending()")).toBe(2200);
  });

  it("页面脚本的报错收进 errors，不打断推进", async () => {
    const p = makePage();
    p.run("window.__rec.start(); setTimeout(() => { throw new Error('boom'); }, 10)");
    await p.advance(20);
    expect(String(p.run("window.__rec.errors[0]"))).toContain("boom");
  });
});
