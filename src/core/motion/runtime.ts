/**
 * 代码动画的「可复现运行时」：注入到页面最前面（在页面和库的脚本之前），让页面里的一切时间都来自帧时间。
 *
 * - Math.random、crypto.getRandomValues 用固定种子。
 * - Date、performance.now 读虚拟时钟；requestAnimationFrame、setTimeout、setInterval 进虚拟队列，
 *   只在定位到某一帧时按到期顺序执行。页面加载阶段（第一次定位之前）的定时器仍按真实时间跑，好让库完成加载；
 *   第一次定位时还没到期的，转进虚拟队列。
 * - 各动效库由 window.motion 的适配器钉住（lottie / anime / vivus / mojs / matter / globe），CSS 与 Web 动画
 *   暂停后定到 t，最后调用页面自己的 window.render(t)。
 *
 * 渲染器调用 window.__motionSeek(t)；等页面准备好用 window.aicutReady。渲染器自己等画面时用
 * window.__motionNativeRAF（真实的 requestAnimationFrame），因为页面里的那个已经换成了虚拟的。
 *
 * 这是一段在浏览器里跑的源码，测试在 Node 的 vm 里给它一个假 window 跑（tests/motion-runtime.test.ts）。
 */

export interface MotionConfig {
  /** 随机数种子（同一个种子，同样的随机数） */
  seed?: number;
  /** 虚拟时钟 0 秒时 Date.now() 的值（毫秒） */
  epoch?: number;
}

export const DEFAULT_SEED = 20261110;
/** 2026-01-01T00:00:00Z */
export const DEFAULT_EPOCH = 1767225600000;

const RUNTIME_JS = String.raw`(function () {
  "use strict";
  var g = typeof window !== "undefined" ? window : globalThis;
  if (g.motion && g.motion.__runtime) return;
  var cfg = g.__motionConfig || {};
  var nativeRAF = g.requestAnimationFrame ? g.requestAnimationFrame.bind(g) : null;
  var nativeSetTimeout = g.setTimeout.bind(g);
  var nativeClearTimeout = g.clearTimeout.bind(g);
  g.__motionNativeRAF = nativeRAF;
  g.__motionNativeSetTimeout = nativeSetTimeout;
  var errors = [];
  function report(e) {
    var msg = String((e && (e.stack || e.message)) || e);
    if (errors.length < 20) errors.push(msg);
    try { console.error("[motion] " + msg); } catch (_) {}
  }

  // ---- 随机数：mulberry32，固定种子
  function mulberry32(a) {
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  var seed = (cfg.seed >>> 0) || ${DEFAULT_SEED};
  var random = mulberry32(seed);
  Math.random = random;
  if (g.crypto) {
    var fill = function (arr) {
      var bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
      for (var i = 0; i < bytes.length; i++) bytes[i] = Math.floor(random() * 256);
      return arr;
    };
    try { Object.defineProperty(g.crypto, "getRandomValues", { value: fill, configurable: true, writable: true }); } catch (_) {}
    try {
      Object.defineProperty(g.crypto, "randomUUID", { configurable: true, writable: true, value: function () {
        var b = fill(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
        var h = []; for (var i = 0; i < 16; i++) h.push((b[i] + 256).toString(16).slice(1));
        return h.slice(0, 4).join("") + "-" + h.slice(4, 6).join("") + "-" + h.slice(6, 8).join("") + "-" + h.slice(8, 10).join("") + "-" + h.slice(10).join("");
      } });
    } catch (_) {}
  }

  // ---- 虚拟时钟（毫秒）
  var EPOCH = typeof cfg.epoch === "number" ? cfg.epoch : ${DEFAULT_EPOCH};
  var now = 0;
  var NativeDate = g.Date;
  class VDate extends NativeDate {
    constructor() {
      if (arguments.length === 0) super(EPOCH + now);
      else super(...arguments);
    }
    static now() { return EPOCH + now; }
  }
  g.Date = new Proxy(VDate, { apply: function () { return new VDate().toString(); } });
  if (g.performance) {
    try { Object.defineProperty(g.performance, "now", { value: function () { return now; }, configurable: true, writable: true }); } catch (_) {}
  }

  // ---- 定时器
  var started = false;
  var timers = new Map();
  var nextTimer = 1;
  function call(fn, args) {
    try {
      if (typeof fn === "function") fn.apply(g, args || []);
      else if (fn != null) new Function(String(fn))();
    } catch (e) { report(e); }
  }
  function setupFire(t) {
    // 加载阶段：真实时间，虚拟时钟仍在 0
    if (started || !timers.has(t.id)) return;
    t.native = null;
    if (t.every) t.native = nativeSetTimeout(function () { setupFire(t); }, t.every);
    else timers.delete(t.id);
    call(t.fn, t.args);
  }
  function addTimer(fn, ms, args, repeat) {
    var id = nextTimer++;
    var delay = Math.max(0, Number(ms) || 0);
    var t = { id: id, fn: fn, args: args, delay: delay, every: repeat ? Math.max(1, delay) : 0, due: now + delay, native: null };
    timers.set(id, t);
    if (!started) t.native = nativeSetTimeout(function () { setupFire(t); }, delay);
    return id;
  }
  function clearTimer(id) {
    var t = timers.get(id);
    if (!t) return;
    if (t.native != null) nativeClearTimeout(t.native);
    timers.delete(id);
  }
  g.setTimeout = function (fn, ms) { return addTimer(fn, ms, Array.prototype.slice.call(arguments, 2), false); };
  g.setInterval = function (fn, ms) { return addTimer(fn, ms, Array.prototype.slice.call(arguments, 2), true); };
  g.clearTimeout = clearTimer;
  g.clearInterval = clearTimer;
  if (g.requestIdleCallback) {
    g.requestIdleCallback = function (fn) { return addTimer(function () { fn({ didTimeout: false, timeRemaining: function () { return 50; } }); }, 0, [], false); };
    g.cancelIdleCallback = clearTimer;
  }

  // ---- requestAnimationFrame：每次定位执行一轮
  var frames = [];
  var nextFrame = 1;
  g.requestAnimationFrame = function (cb) { var id = nextFrame++; frames.push({ id: id, cb: cb }); return id; };
  var cancelled = new Set();
  g.cancelAnimationFrame = function (id) { cancelled.add(id); frames = frames.filter(function (f) { return f.id !== id; }); };

  function start() {
    started = true;
    // 加载阶段还没到期的定时器：从虚拟的 0 秒算起
    timers.forEach(function (t) {
      if (t.native != null) { nativeClearTimeout(t.native); t.native = null; }
      t.due = t.delay;
    });
  }

  function advance(ms) {
    if (!started) start();
    var guard = 0;
    for (;;) {
      var next = null;
      timers.forEach(function (t) {
        if (t.due <= ms && (!next || t.due < next.due || (t.due === next.due && t.id < next.id))) next = t;
      });
      if (!next) break;
      if (++guard > 100000) { report(new Error("定时器在同一帧里触发了太多次")); break; }
      if (next.due > now) now = next.due;
      if (next.every) next.due += next.every;
      else timers.delete(next.id);
      call(next.fn, next.args);
    }
    now = ms;
    var list = frames;
    frames = [];
    cancelled.clear();
    // 同一轮里前面的回调取消了后面的，后面的就不跑
    for (var i = 0; i < list.length; i++) if (!cancelled.has(list[i].id)) call(list[i].cb, [now]);
  }

  // ---- 适配器
  var seekers = [];
  var waits = [];
  var clamp01 = function (x) { return x < 0 ? 0 : x > 1 ? 1 : x; };
  var ease = {
    linear: function (p) { return p; },
    quadIn: function (p) { return p * p; },
    quadOut: function (p) { return p * (2 - p); },
    quadInOut: function (p) { return p < 0.5 ? 2 * p * p : -1 + (4 - 2 * p) * p; },
    cubicIn: function (p) { return p * p * p; },
    cubicOut: function (p) { var q = p - 1; return q * q * q + 1; },
    cubicInOut: function (p) { return p < 0.5 ? 4 * p * p * p : (p - 1) * (2 * p - 2) * (2 * p - 2) + 1; },
    expoOut: function (p) { return p >= 1 ? 1 : 1 - Math.pow(2, -10 * p); },
    backOut: function (p) { var c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2); },
    elasticOut: function (p) { if (p <= 0 || p >= 1) return clamp01(p); return Math.pow(2, -10 * p) * Math.sin((p * 10 - 0.75) * (2 * Math.PI / 3)) + 1; },
  };
  // cubic-bezier(x1, y1, x2, y2)：和 CSS 一样的曲线（风格里的缓动数字直接用）
  function bezier(x1, y1, x2, y2) {
    var cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
    var cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    var X = function (u) { return ((ax * u + bx) * u + cx) * u; };
    var Y = function (u) { return ((ay * u + by) * u + cy) * u; };
    var dX = function (u) { return (3 * ax * u + 2 * bx) * u + cx; };
    return function (p) {
      if (p <= 0) return 0;
      if (p >= 1) return 1;
      var u = p;
      for (var i = 0; i < 8; i++) { var e = X(u) - p; var d = dX(u); if (Math.abs(e) < 1e-6 || Math.abs(d) < 1e-6) break; u -= e / d; }
      var lo = 0, hi = 1;
      for (var k = 0; k < 30 && Math.abs(X(u) - p) > 1e-6; k++) { u = (lo + hi) / 2; if (X(u) < p) lo = u; else hi = u; }
      return Y(u);
    };
  }
  /** "cubic-bezier(0.16, 1, 0.3, 1)" 这样的写法也能直接用 */
  function easeOf(e) {
    if (typeof e === "function") return e;
    var m = /^cubic-bezier\(([^)]+)\)$/.exec(String(e || "").trim());
    if (m) { var v = m[1].split(",").map(Number); return bezier(v[0], v[1], v[2], v[3]); }
    return ease[e || "linear"] || ease.linear;
  }
  function progress(t, start, dur, e) {
    var p = dur > 0 ? clamp01((t - start) / dur) : (t >= start ? 1 : 0);
    return easeOf(e)(p);
  }
  function add(seeker) { seekers.push(seeker); return seeker; }
  // 合成层（translateZ、will-change、backface-visibility）的光栅缩放会沿用前几帧的：同一帧随渲染历史差几级。
  // mo.js 给每个图形都加了 translateZ(0)，定位后去掉；will-change 和 backface-visibility 由下面的全局样式压掉
  function flatten() {
    if (!g.document) return;
    var els = g.document.querySelectorAll('[data-name="mojs-shape"]');
    for (var i = 0; i < els.length; i++) {
      var st = els[i].style;
      if (st.transform && st.transform.indexOf("translateZ") >= 0) st.transform = st.transform.replace(/\s*translateZ\(0(?:px)?\)/g, "");
    }
  }
  var flatStyle = false;
  function flatLayers() {
    if (flatStyle || !g.document || !g.document.head) return;
    flatStyle = true;
    var el = g.document.createElement("style");
    el.textContent = "*,*::before,*::after{will-change:auto!important;backface-visibility:visible!important}";
    g.document.head.appendChild(el);
  }
  function ready(p) { var w = Promise.resolve(p); waits.push(w); return w; }

  var motion = {
    __runtime: 1,
    seed: seed,
    errors: errors,
    random: random,
    rng: function (s) { return mulberry32((s >>> 0) || 1); },
    ease: ease,
    bezier: bezier,
    easeOf: easeOf,
    clamp01: clamp01,
    progress: progress,
    lerp: function (a, b, p) { return a + (b - a) * p; },
    add: add,
    ready: ready,
    now: function () { return now / 1000; },

    /** Lottie：goToAndStop 到 (t - at) 对应的帧 */
    lottie: function (anim, o) {
      o = o || {};
      var at = o.at || 0, speed = o.speed || 1;
      try { anim.autoplay = false; anim.pause(); } catch (_) {}
      if (!anim.isLoaded) ready(new Promise(function (r) { anim.addEventListener("DOMLoaded", r); }));
      return add({ kind: "lottie", seek: function (t) {
        if (!anim.isLoaded) return;
        var total = Math.max(1, anim.totalFrames);
        var f = (t - at) * anim.frameRate * speed;
        f = o.loop ? ((f % total) + total) % total : Math.min(Math.max(f, 0), total - 1);
        anim.goToAndStop(f, true);
      } });
    },

    /** anime.js（animate / createTimeline）：seek 到毫秒 */
    anime: function (anim, o) {
      o = o || {};
      var at = o.at || 0;
      try { anim.pause(); } catch (_) {}
      return add({ kind: "anime", seek: function (t) {
        var ms = Math.max(0, Math.round((t - at) * 1e6) / 1e3);
        var d = anim.duration;
        anim.seek(isFinite(d) ? Math.min(ms, d) : ms, true);
      } });
    },

    /** Vivus：setFrameProgress(0..1)，duration 秒 */
    vivus: function (v, o) {
      o = o || {};
      var at = o.at || 0, dur = o.duration || 1;
      try { v.stop(); } catch (_) {}
      return add({ kind: "vivus", seek: function (t) { v.setFrameProgress(progress(t, at, dur, o.ease)); } });
    },

    /** mo.js（Shape / Burst / Timeline / Tween）：setProgress(0..1)；时长按它自己的（含重复），也可传 duration 秒 */
    mojs: function (obj, o) {
      o = o || {};
      var at = o.at || 0;
      var props = (obj.timeline && obj.timeline._props) || obj._props || {};
      var total = o.duration ? o.duration * 1000 : props.repeatTime || props.duration || 1000;
      var shown = false;
      return add({ kind: "mojs", seek: function (t) {
        var p = (t - at) * 1000 / total;
        // 开始之前不显示（mo.js 在 setProgress(0) 时也会把图形放出来）
        if (p <= 0) { if (shown) { obj.setProgress(0); try { obj._hide && obj._hide(); } catch (_) {} shown = false; } return; }
        shown = true;
        // 先回到 0 再定到 p：mo.js 的子图形会沿用上一次的进度，每一帧都从同一个起点出发才和直接跳过来一样
        obj.setProgress(0);
        obj.setProgress(clamp01(p));
        flatten();
      } });
    },

    /** Matter.js：从 0 按固定步长算到 t，按步缓存每个刚体的位置；不改刚体，页面按 sim.at(t) 来画 */
    matter: function (engine, o) {
      o = o || {};
      var M = g.Matter;
      var step = o.step || 1000 / 60;
      var states = [];
      var done = 0;
      function snap() {
        return M.Composite.allBodies(engine.world).map(function (b) {
          return { id: b.id, label: b.label, x: b.position.x, y: b.position.y, angle: b.angle, body: b };
        });
      }
      states[0] = snap();
      // 碰撞的时刻（音效跟着动作响用）：每一步里新开始的接触，带两边的名字和相对速度
      var hits = [];
      M.Events.on(engine, "collisionStart", function (e) {
        e.pairs.forEach(function (pair) {
          var a = pair.bodyA, b = pair.bodyB;
          var speed = Math.hypot(a.velocity.x - b.velocity.x, a.velocity.y - b.velocity.y);
          hits.push({ t: Math.round(((done + 1) * step) / 1000 * 1e4) / 1e4, a: a.label, b: b.label, speed: Math.round(speed * 100) / 100 });
        });
      });
      function run(k) {
        while (done < k) {
          if (o.before) o.before(done + 1, (done + 1) * step, engine);
          M.Engine.update(engine, step);
          done++;
          states[done] = snap();
        }
      }
      function stepOf(t) {
        var k = Math.max(0, Math.floor((t * 1000) / step + 1e-6));
        return o.until ? Math.min(k, Math.floor((o.until * 1000) / step)) : k;
      }
      return {
        step: step,
        at: function (t) {
          var k = stepOf(t);
          run(k);
          return states[k];
        },
        /** 到 t 秒为止的碰撞：[{ t, a, b, speed }]，minSpeed 以下的轻碰不算 */
        hits: function (t, minSpeed) {
          run(stepOf(t));
          var end = stepOf(t) * step / 1000;
          return hits.filter(function (h) { return h.t <= end + 1e-6 && h.speed >= (minSpeed || 0); });
        },
      };
    },

    /** three-globe：读应用带的 UMD（它要全局 THREE）。在模块脚本里 await */
    globe: function () {
      if (g.ThreeGlobe) return Promise.resolve(g.ThreeGlobe);
      var THREE = g.THREE;
      if (!THREE) return Promise.reject(new Error("先 import * as THREE from \"three\" 并赋给 window.THREE"));
      return ready(import(g.__motionVendor + "/globe.js").then(function () { return g.ThreeGlobe; }));
    },
  };
  g.motion = motion;
  g.__motionVendor = cfg.vendor || "aicut://motion/vendor";

  // ---- 每一帧
  var userRender = null;
  function pauseCss(t) {
    if (!g.document || !g.document.getAnimations) return;
    var list = g.document.getAnimations();
    for (var i = 0; i < list.length; i++) { list[i].pause(); list[i].currentTime = t * 1000; }
  }
  function pageRender() {
    if (userRender) return userRender;
    var own = Object.getOwnPropertyDescriptor(g, "render");
    return own && typeof own.value === "function" && own.value !== seek ? own.value : null;
  }
  async function seek(t) {
    t = Math.max(0, Number(t) || 0);
    flatLayers();
    advance(t * 1000);
    for (var i = 0; i < seekers.length; i++) {
      try { seekers[i].seek(t); } catch (e) { report(e); }
    }
    pauseCss(t);
    var r = pageRender();
    if (r) {
      try { await r(t); } catch (e) { report(e); }
    }
    pauseCss(t);
    return true;
  }
  g.__motionSeek = seek;
  g.__motionPauseCss = pauseCss;
  /** 页面自己有没有 render（渲染器用它判断 3D 页面是否没加载成功） */
  motion.hasRender = function () { return Boolean(pageRender()); };
  // 页面写 window.render = (t) => {...} 时存起来；渲染器和预览调用 window.render(t) 时走 seek
  try {
    Object.defineProperty(g, "render", { configurable: true, enumerable: true, get: function () { return seek; }, set: function (fn) { userRender = typeof fn === "function" ? fn : null; } });
  } catch (_) {}
  var pageReady = null;
  try {
    Object.defineProperty(g, "aicutReady", { configurable: true, enumerable: true,
      get: function () {
        var fonts = g.document && g.document.fonts ? g.document.fonts.ready : null;
        return Promise.all(waits.concat(pageReady ? [pageReady] : [], fonts ? [fonts] : []));
      },
      set: function (p) { pageReady = Promise.resolve(p); } });
  } catch (_) {}
})();`;

/** 运行时源码（给测试和渲染器用） */
export const MOTION_RUNTIME_JS = RUNTIME_JS;

/** 放在页面 <head> 最前面的两个脚本：配置和运行时 */
export function runtimeTags(cfg: MotionConfig & { vendor?: string } = {}): string {
  return `<script>window.__motionConfig=${JSON.stringify(cfg)};</script><script>${RUNTIME_JS}</script>`;
}
