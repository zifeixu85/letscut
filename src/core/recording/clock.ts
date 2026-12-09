/**
 * 录现成网页用的虚拟时钟。在页面所有脚本之前装进页面的主世界（render-page.cjs 的 preload），
 * 之后页面里的一切时间都只在录制器推进时才走，录出来的每一帧和机器忙不忙无关。
 *
 * 和代码动画的运行时（src/core/motion/runtime.ts）不同：那边的页面从 0 秒画起，所有动画定到同一时刻；
 * 这边是别人做好的页面（网页 PPT），翻一页新起一批动画，每个动画要从它自己出现的那一刻算起。
 *
 * 守住的规矩（每一条都在试验里踩过，见 docs/research/2026-11-23-recording-workbench.md）：
 * - 随机数从装上起就用固定种子（页面加载时取的随机数也一样），crypto.getRandomValues 同理。
 * - start() 之前页面按真实时间跑（好让它加载完）；start() 之后定时器、帧回调进虚拟队列，
 *   performance.now / Date / document.timeline.currentTime 从固定起点读虚拟时间。
 * - 新动画按「第一次被看到的虚拟时刻」起算，不用它真实跑了多久。
 * - 播完、停在终态的动画（fill: forwards 仍留在 getAnimations 里）不再当成新的。
 * - <video>/<audio> 的播放改成按虚拟时间定位，并记下什么时候从哪一秒开始放（录完按这张表混声音）。
 *
 * 页面上的接口：window.__rec.start()、window.__rec.advanceTo(毫秒)、window.__rec.errors、window.__rec.media()。
 * 这是一段在浏览器里跑的源码；测试在 Node 的 vm 里给它一个假 window 跑（tests/recording-clock.test.ts）。
 */

/** 虚拟时钟 0 秒时 performance.now() 的值（毫秒）：固定，页面里按它算的东西两次一样 */
export const PERF_ORIGIN = 1000;
/** 虚拟时钟 0 秒时 Date.now() 的值：2026-01-01T00:00:00Z */
export const DATE_ORIGIN = 1767225600000;
export const DEFAULT_SEED = 20261123;

/** 页面里一次媒体播放：at 是虚拟时间（秒）开始放，from 是从素材的第几秒放起，until 是虚拟时间停下（没停就没有） */
export interface MediaPlay {
  src: string;
  at: number;
  from: number;
  until?: number;
  volume: number;
  muted: boolean;
  loop: boolean;
}

const CLOCK_JS = String.raw`(function () {
  "use strict";
  var g = typeof window !== "undefined" ? window : globalThis;
  if (g.__rec) return;
  var PERF0 = ${PERF_ORIGIN}, DATE0 = ${DATE_ORIGIN};
  var cfg = g.__recConfig || {};
  var errors = [];
  function report(e) { if (errors.length < 30) errors.push(String((e && (e.stack || e.message)) || e)); }

  // ---- 随机数：从装上起固定种子（mulberry32）
  var seed = (cfg.seed >>> 0) || ${DEFAULT_SEED};
  function random() {
    seed = (seed + 0x6d2b79f5) | 0;
    var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  Math.random = random;
  if (g.crypto && g.crypto.getRandomValues) {
    g.crypto.getRandomValues = function (arr) {
      var bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
      for (var i = 0; i < bytes.length; i++) bytes[i] = Math.floor(random() * 256);
      return arr;
    };
  }

  // ---- 时钟
  var on = false, vnow = 0, seq = 1e6;
  var realNow = g.performance.now.bind(g.performance);
  var RealDate = g.Date;
  var realST = g.setTimeout.bind(g), realCT = g.clearTimeout.bind(g);
  var realSI = g.setInterval ? g.setInterval.bind(g) : null, realCI = g.clearInterval ? g.clearInterval.bind(g) : null;
  var realRAF = g.requestAnimationFrame ? g.requestAnimationFrame.bind(g) : null;
  var realCAF = g.cancelAnimationFrame ? g.cancelAnimationFrame.bind(g) : null;
  g.__recNativeRAF = realRAF;
  g.__recNativeSetTimeout = realST;
  g.performance.now = function () { return on ? PERF0 + vnow : realNow(); };
  function VDate() {
    var a = Array.prototype.slice.call(arguments);
    if (!(this instanceof VDate)) return new RealDate(on ? DATE0 + vnow : RealDate.now()).toString();
    if (a.length) return new (Function.prototype.bind.apply(RealDate, [null].concat(a)))();
    return new RealDate(on ? DATE0 + vnow : RealDate.now());
  }
  VDate.prototype = RealDate.prototype;
  VDate.now = function () { return on ? DATE0 + vnow : RealDate.now(); };
  VDate.parse = RealDate.parse;
  VDate.UTC = RealDate.UTC;
  g.Date = VDate;
  if (g.AnimationTimeline && g.AnimationTimeline.prototype) {
    var tl = Object.getOwnPropertyDescriptor(g.AnimationTimeline.prototype, "currentTime");
    if (tl && tl.get) Object.defineProperty(g.AnimationTimeline.prototype, "currentTime", { configurable: true, get: function () { return on ? PERF0 + vnow : tl.get.call(this); } });
  }

  // 定时器和帧回调的编号都由这里发。start() 之前交给真实时间，但记在 early / earlyRafs 里：
  // start() 时还没触发的一律撤下来转进虚拟队列（比如放映工具条「几秒后自动藏起」），不让它们在录制中途按真实时间冒出来
  var timers = new Map();
  var rafs = new Map();
  var early = new Map();
  var earlyRafs = new Map();
  function later(fn, ms, a, every) {
    var id = ++seq;
    var wait = Math.max(every ? 1 : 0, +ms || 0);
    if (on) { timers.set(id, { due: vnow + wait, fn: fn, a: a, every: every ? wait : 0, n: id }); return id; }
    var rec = { fn: fn, a: a, every: every ? wait : 0, dueReal: realNow() + wait, real: 0 };
    var fire = function () {
      if (!early.has(id)) return;
      if (rec.every) { rec.dueReal = realNow() + rec.every; rec.real = realST(fire, rec.every); } else early.delete(id);
      call(fn, a);
    };
    rec.real = realST(fire, wait);
    early.set(id, rec);
    return id;
  }
  g.setTimeout = function (fn, ms) { return later(fn, ms, Array.prototype.slice.call(arguments, 2), false); };
  g.setInterval = function (fn, ms) { return later(fn, ms, Array.prototype.slice.call(arguments, 2), true); };
  function clear(id) {
    if (timers.has(id)) { timers.delete(id); return; }
    var rec = early.get(id);
    if (rec) { realCT(rec.real); early.delete(id); return; }
    realCT(id);
  }
  g.clearTimeout = clear;
  g.clearInterval = clear;
  g.requestAnimationFrame = function (fn) {
    var id = ++seq;
    if (on) { rafs.set(id, fn); return id; }
    var real = realRAF(function (t) { if (earlyRafs.delete(id)) call(fn, [t]); });
    earlyRafs.set(id, { fn: fn, real: real });
    return id;
  };
  g.cancelAnimationFrame = function (id) {
    if (rafs.delete(id)) return;
    var rec = earlyRafs.get(id);
    if (rec) { if (realCAF) realCAF(rec.real); earlyRafs.delete(id); }
  };
  /**
   * start() 时：还没触发的真实定时器和帧回调转进虚拟队列。一次性的在 0 秒按设下的先后触发，循环的从 0 秒起按原间隔：
   * 剩下多少时间取决于页面加载花了多久，每次不一样，按它排两遍就录得不一样
   */
  function adoptEarly() {
    early.forEach(function (rec, id) {
      realCT(rec.real);
      timers.set(id, { due: rec.every, fn: rec.fn, a: rec.a, every: rec.every, n: id });
    });
    early.clear();
    earlyRafs.forEach(function (rec, id) { if (realCAF) realCAF(rec.real); rafs.set(id, rec.fn); });
    earlyRafs.clear();
  }
  function call(fn, a) {
    try { if (typeof fn === "function") fn.apply(g, a); else (0, eval)(String(fn)); } catch (e) { report(e); }
  }

  // ---- Web 动画和 CSS 动画、过渡
  var starts = new Map();
  var done = new WeakSet();
  function syncAnimations() {
    if (!g.document || !g.document.getAnimations) return;
    var list = g.document.getAnimations();
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      if (done.has(a)) continue;
      if (!starts.has(a)) starts.set(a, vnow);
      var local = vnow - starts.get(a);
      var timing = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : null;
      var end = timing ? timing.endTime : Infinity;
      if (isFinite(end) && local >= end && !(a.playbackRate < 0)) {
        try { a.finish(); } catch (e) { report(e); }
        starts.delete(a);
        done.add(a);
        continue;
      }
      try { a.pause(); a.currentTime = Math.max(0, local); } catch (e) { report(e); }
    }
  }

  // ---- 视图过渡（document.startViewTransition）：浏览器在下一次真实重绘时才拍旧画面、调更新、建过渡动画，
  // 早一帧晚一帧全看机器忙不忙。所以起了过渡之后先等它 ready（真实时间，虚拟时间不动），再登记动画。
  var pendingVT = [];
  if (g.document && typeof g.document.startViewTransition === "function") {
    var realSVT = g.document.startViewTransition.bind(g.document);
    g.document.startViewTransition = function (arg) {
      var vt = realSVT(arg);
      if (on && vt && vt.ready) pendingVT.push(vt);
      return vt;
    };
  }
  function transitionsReady() {
    if (!pendingVT.length) return Promise.resolve();
    var list = pendingVT;
    pendingVT = [];
    return Promise.all(list.map(function (vt) {
      return new Promise(function (r) {
        var t = realST(r, 5000);
        vt.ready.then(function () { realCT(t); r(); }, function () { realCT(t); r(); });
      });
    }));
  }

  // ---- 媒体：按虚拟时间定位，记下播放表
  var playing = new Map();
  var plays = [];
  var M = g.HTMLMediaElement && g.HTMLMediaElement.prototype;
  var realPlay = M ? M.play : null, realPause = M ? M.pause : null;
  function begin(el) {
    var entry = { src: String(el.currentSrc || el.src || ""), at: vnow / 1000, from: +el.currentTime || 0, volume: +el.volume || 0, muted: !!el.muted, loop: !!el.loop };
    plays.push(entry);
    playing.set(el, { t0: vnow - (+el.currentTime || 0) * 1000, entry: entry });
  }
  if (M) {
    M.play = function () {
      if (!on) return realPlay.call(this);
      if (!playing.has(this)) begin(this);
      try { realPause.call(this); } catch (e) { report(e); }
      return Promise.resolve();
    };
    M.pause = function () {
      var p = playing.get(this);
      if (p) { p.entry.until = vnow / 1000; playing.delete(this); }
      return realPause.call(this);
    };
  }
  function syncMedia() {
    var waits = [];
    if (!g.document || !g.document.querySelectorAll) return Promise.resolve();
    var els = g.document.querySelectorAll("video,audio");
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      // 自己开始放的（autoplay、上一页留下的）：从现在接管
      if (!playing.has(el) && !el.paused) { begin(el); try { realPause.call(el); } catch (e) { report(e); } }
    }
    playing.forEach(function (p, el) {
      if (!el.isConnected) { p.entry.until = vnow / 1000; playing.delete(el); return; }
      var want = Math.max(0, (vnow - p.t0) / 1000);
      var d = +el.duration;
      var target = d > 0 && isFinite(d) ? (el.loop ? want % d : Math.min(want, d)) : want;
      if (Math.abs((+el.currentTime || 0) - target) > 0.0005) {
        waits.push(new Promise(function (r) {
          var t = realST(r, 2000);
          el.addEventListener("seeked", function () { realCT(t); r(); }, { once: true });
          try { el.currentTime = target; } catch (e) { report(e); realCT(t); r(); }
        }));
      }
    });
    return Promise.all(waits);
  }

  g.__rec = {
    errors: errors,
    now: function () { return vnow; },
    start: function () {
      on = true;
      vnow = 0;
      adoptEarly();
      // 加载时已经在跑的（循环动画等）一律从 0 重新起
      if (g.document && g.document.getAnimations) {
        var list = g.document.getAnimations();
        for (var i = 0; i < list.length; i++) { try { list[i].pause(); list[i].currentTime = 0; } catch (e) { report(e); } starts.set(list[i], 0); }
      }
      return true;
    },
    /** 在当前虚拟时刻做一件事（翻页、点击），等它起的视图过渡准备好，再把新出现的动画登记在这一刻 */
    act: function (fn) {
      call(fn, []);
      return transitionsReady().then(function () { syncAnimations(); return true; });
    },
    advanceTo: function (ms) {
      ms = Math.max(vnow, +ms || 0);
      for (;;) {
        var best = null;
        timers.forEach(function (t, id) { if (t.due <= ms && (!best || t.due < best.t.due || (t.due === best.t.due && t.n < best.t.n))) best = { id: id, t: t }; });
        if (!best) break;
        vnow = Math.max(vnow, best.t.due);
        if (best.t.every) best.t.due += best.t.every; else timers.delete(best.id);
        call(best.t.fn, best.t.a);
      }
      vnow = ms;
      var due = rafs;
      rafs = new Map();
      due.forEach(function (fn) { call(fn, [PERF0 + vnow]); });
      return transitionsReady()
        .then(function () { syncAnimations(); return syncMedia(); })
        .then(function () { syncAnimations(); return true; });
    },
    /**
     * 页面接下来什么时候可能变（虚拟毫秒），录制器定格到这里为止；没有已知的变化是 null。
     * 算进来的：最早到期的定时器；还在延迟里的动画从它开始动的那一刻；正在动、画面却没变的动画到它结束。
     * 帧回调循环不算：很多页面一直在跑空循环，画面变没变交给录制器比对画面
     */
    pending: function () {
      var at = null;
      function take(t) { if (t > vnow && (at === null || t < at)) at = t; }
      timers.forEach(function (t) { take(t.due); });
      starts.forEach(function (s, a) {
        var timing = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : null;
        if (!timing || !isFinite(timing.endTime)) return;
        var delay = a.effect.getTiming ? +a.effect.getTiming().delay || 0 : 0;
        take(s + delay > vnow ? s + delay : s + timing.endTime);
      });
      return at;
    },
    media: function () {
      return plays.map(function (p) { return { src: p.src, at: p.at, from: p.from, until: p.until, volume: p.volume, muted: p.muted, loop: p.loop }; });
    },
  };
})();`;

/** 时钟源码（给录制器和测试用） */
export const RECORDING_CLOCK_JS = CLOCK_JS;
