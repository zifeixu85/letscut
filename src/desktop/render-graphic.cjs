// Offscreen renderer → transparent PNG frames. Two kinds of job:
// - motion graphics: { html, width, height, fps, duration, outDir, three?, gpu? }. Animations are made
//   deterministic: every frame pauses all CSS/Web Animations at time t and calls window.render?.(t) for
//   JS-driven graphics. `three` (a folder with the three.js package) loads the page and the library from the
//   private aicut:// scheme, read from disk (same origin, still no network); `gpu` turns WebGL on.
// - captions: { url, allow, width, height, fps, duration, outDir, mode }. The page (?surface=captions)
//   exposes window.__aicutCaptions { sigs, band, view, seek }. mode "plan" writes plan.json (distinct states
//   per layer); mode "capture" captures a slice of them. The server runs the capture processes in parallel.
// - layout: { mode: "layout", out, outDir, width, height, url?, allow?, captions?, pages? }. Measures where text
//   ends up instead of drawing it, for the 出片体检 and the parity report (see measureLayout).
// Usage: Electron render-graphic.cjs <job.json>
const { app, BrowserWindow, protocol } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

// Background process: an uncaught error only goes to stderr with a non-zero exit code. It must never show
// Electron's "A JavaScript error occurred in the main process" dialog on the user's screen.
const fail = (e) => {
  try { process.stderr.write(`render-graphic: ${String((e && e.stack) || e)}\n`); } catch (_) { /* stderr gone */ }
  app.exit(1);
};
process.on("uncaughtException", fail);
process.on("unhandledRejection", fail);

/** The job's temp folder may already be gone (the caller cancelled, a test cleaned up): exit 2 */
function readJob(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    process.stderr.write(`render-graphic: cannot read job file ${file}: ${(e && e.message) || e}\n`);
    process.exit(2);
  }
}
const job = readJob(process.argv[process.argv.length - 1]);
app.dock?.hide();
if (!job.gpu) app.disableHardwareAcceleration();
protocol.registerSchemesAsPrivileged([{ scheme: "aicut", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
// seeking paused CSS animations must change the captured pixels exactly: compositor-thread (threaded)
// animations of opacity / transform could still show a slightly different time than the page asked for
app.commandLine.appendSwitch("disable-threaded-animation");

// Graphics pages get a strip of MARK_H px below the canvas that shows the frame number in 16 black/white
// cells. Offscreen capturePage returns the last frame the compositor painted, which can lag behind the DOM
// when many renderers run at once; a frame is only accepted once the strip shows its own number.
const MARK_H = 4;
const MARK_BITS = 16;
const SEEK = `
(() => {
  const strip = document.createElement("div");
  // all:initial: the page's own rules (e.g. for div or i) must not move or hide the strip
  strip.style.cssText = "all:initial;position:fixed;left:0;top:${job.height}px;width:${job.width}px;height:${MARK_H}px;display:flex;z-index:2147483647;pointer-events:none;opacity:1";
  for (let k = 0; k < ${MARK_BITS}; k++) { const c = document.createElement("div"); c.style.cssText = "all:initial;display:block;flex:1;background:#fff;opacity:1"; strip.appendChild(c); }
  document.documentElement.appendChild(strip);
  const pauseAll = (t) => { for (const a of document.getAnimations()) { a.pause(); a.currentTime = t * 1000; } };
  // pages with the reproducible runtime (src/core/motion/runtime.ts) replace requestAnimationFrame with a virtual one:
  // wait for paints with the real one, and seek through __motionSeek (clocks, timers, library adapters, render)
  const raf = window.__motionNativeRAF || requestAnimationFrame;
  window.__aicutSeek = async (t, frame) => {
    pauseAll(t);
    if (typeof window.__motionSeek === "function") await window.__motionSeek(t);
    else if (typeof window.render === "function") await window.render(t);
    strip.childNodes.forEach((c, k) => { c.style.background = (frame >> k) & 1 ? "#fff" : "#000"; });
    await new Promise((r) => raf(r));
    pauseAll(t); // animations created by the first style pass after a change
    await new Promise((r) => raf(() => raf(r)));
    return true;
  };
})();
true;`;

function wrap(html, width = job.width, height = job.height) {
  const base = `<style>html,body{margin:0;padding:0;width:${width}px;height:${height}px;overflow:hidden;background:transparent!important;}</style>`;
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => `${m}${base}`) : `<!doctype html><html><head><meta charset="utf-8">${base}</head><body>${html}</body></html>`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Longest one caption frame may take to seek and capture: a page that stops answering ends the process. */
const FRAME_LIMIT_MS = 30_000;

/** Reject when `promise` has not settled after `ms` (a hung page never answers executeJavaScript). */
function within(promise, ms, what) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}：${ms / 1000} 秒没有完成`)), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** Frame number shown in the marker strip of a captured image (-1 if unreadable). Reads only the strip. */
function markerOf(img, scale) {
  const strip = img.crop({ x: 0, y: Math.round(job.height * scale), width: img.getSize().width, height: Math.max(1, Math.round(MARK_H * scale)) });
  const { width, height } = strip.getSize();
  const bmp = strip.toBitmap();
  const y = Math.floor(height / 2);
  let n = 0;
  for (let k = 0; k < MARK_BITS; k++) {
    const x = Math.min(width - 1, Math.round(((k + 0.5) / MARK_BITS) * width));
    const i = (y * width + x) * 4;
    if (bmp[i + 3] < 128) return -1;
    if ((bmp[i] + bmp[i + 1] + bmp[i + 2]) / 3 > 128) n |= 1 << k;
  }
  return n;
}

/** Capture frame `frame` of a graphics page, waiting until the compositor has actually painted it. */
async function captureVerified(win, frame) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const img = await win.webContents.capturePage();
    const scale = img.getSize().height / (job.height + MARK_H);
    if (markerOf(img, scale) === frame) {
      const area = { x: 0, y: 0, width: Math.round(job.width * scale), height: Math.round(job.height * scale) };
      const canvas = img.crop(area);
      const size = canvas.getSize();
      return (size.width === job.width && size.height === job.height ? canvas : canvas.resize({ width: job.width, height: job.height, quality: "best" })).toPNG();
    }
    await nextPaint(win, attempt < 10 ? 120 : 500);
  }
  throw new Error(`第 ${frame} 帧一直没有画出来，请稍后重试`);
}

/**
 * Resolve on the next frame the offscreen compositor paints (after forcing a repaint). When many renderers
 * start at once the compositor can take a while to come up, and capturePage would return unpainted
 * (blank) frames until it does.
 */
function nextPaint(win, timeout = 5000) {
  return new Promise((resolve) => {
    const done = (ok) => { clearTimeout(timer); win.webContents.off("paint", onPaint); resolve(ok); };
    const onPaint = () => done(true);
    const timer = setTimeout(() => done(false), timeout);
    win.webContents.on("paint", onPaint);
    win.webContents.invalidate();
  });
}

async function capture(win, rect = { x: 0, y: 0, width: job.width, height: job.height }) {
  const img = await win.webContents.capturePage(rect);
  const size = img.getSize();
  return (size.width === rect.width && size.height === rect.height ? img : img.resize({ width: rect.width, height: rect.height, quality: "best" })).toPNG();
}

function offscreenWindow(width = job.width, height = job.height) {
  const win = new BrowserWindow({
    width, height, show: false, frame: false, transparent: true, backgroundColor: "#00000000", useContentSize: true,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, javascript: true, backgroundThrottling: false },
  });
  // self-contained: block any network request except local files, data URLs and the app's own server
  win.webContents.session.webRequest.onBeforeRequest((d, cb) => {
    // exports of derived projects (size versions, samples): the page's project request reads a snapshot
    if (job.redirect && d.url.split("?")[0] === job.redirect.from) return cb({ redirectURL: job.redirect.to });
    cb({ cancel: !(/^(file|data|blob|aicut):/.test(d.url) || (job.allow && d.url.startsWith(job.allow))) });
  });
  return win;
}

/** aicut://graphic/index.html is the page; aicut://graphic/vendor/three/… the library's module files. */
function serveGraphic(page) {
  const root = path.resolve(job.three);
  protocol.handle("aicut", (req) => {
    const u = new URL(req.url);
    if (u.pathname === "/index.html") return new Response(fs.readFileSync(page), { headers: { "content-type": "text/html; charset=utf-8" } });
    const rel = decodeURIComponent(u.pathname.replace(/^\/vendor\/three\//, ""));
    const file = path.resolve(root, rel);
    if (u.pathname.startsWith("/vendor/three/") && /^(build|examples\/jsm)\//.test(rel) && file.startsWith(root + path.sep) && fs.existsSync(file)) {
      return new Response(fs.readFileSync(file), { headers: { "content-type": "text/javascript; charset=utf-8" } });
    }
    return new Response("not found", { status: 404 });
  });
}

/** Wait for window.aicutReady (a graphic's async setup) when the page defines it. */
function pageReady(win) {
  const js = "Promise.resolve(window.aicutReady).then(() => 'ok', (e) => 'error: ' + (e && e.message || e))";
  return Promise.race([win.webContents.executeJavaScript(js), sleep(30_000).then(() => "error: window.aicutReady did not resolve in 30 s")])
    .then((r) => { if (r !== "ok") throw new Error(`motion graphic setup failed (${r})`); });
}

/** Open the caption page in a fresh offscreen window and wait for its hook. */
async function captionPage(rect) {
  const win = offscreenWindow(rect?.width, rect?.height);
  win.webContents.setFrameRate(240); // paints (and requestAnimationFrame) arrive every ~4 ms instead of 16
  await win.loadURL(job.url);
  const run = (js) => win.webContents.executeJavaScript(js);
  for (let i = 0; i < 300; i++) {
    if (await run("Boolean(window.__aicutCaptions)")) {
      const error = await run("window.__aicutCaptions.error || ''");
      if (error) throw new Error(error);
      if (rect) await run(`window.__aicutCaptions.view(${JSON.stringify(rect)})`);
      return { win, run };
    }
    await sleep(50);
  }
  throw new Error("caption page did not load");
}

/**
 * Plan captions and text clips: for each layer (bottom first) the frame signatures, the area to capture
 * (captions: the strip they occupy) and the distinct states. Writes plan.json:
 * [{ kind, rect, runs: [{ file, frames }], todo: [{ file, frame }] }].
 */
async function planCaptions() {
  const total = Math.max(1, Math.ceil(job.duration * job.fps));
  const main = await captionPage();
  const plan = [];
  const kinds = job.kinds || ["text", "caption"];
  for (const [k, kind] of kinds.entries()) {
    const sigs = [];
    for (let from = 0; from < total; from += 900) {
      sigs.push(...(await main.run(`window.__aicutCaptions.sigs(${JSON.stringify(kind)}, ${from}, ${Math.min(900, total - from)}, ${job.fps})`)));
      process.stdout.write(`plan=${k * total + Math.min(total, from + 900)}/${kinds.length * total}\n`);
    }
    if (!sigs.some(Boolean)) continue;
    const band = kind === "caption" ? await main.run("window.__aicutCaptions.band()") : null;
    const rect = band || { x: 0, y: 0, width: job.width, height: job.height };
    const runs = [];
    const files = new Map();
    const todo = [];
    sigs.forEach((sig, i) => {
      const last = runs[runs.length - 1];
      if (last && last.sig === sig) { last.frames += 1; return; }
      if (!files.has(sig)) { files.set(sig, `${kind[0]}${String(files.size).padStart(5, "0")}.png`); todo.push({ file: files.get(sig), frame: i }); }
      runs.push({ sig, frames: 1 });
    });
    plan.push({ kind, rect, runs: runs.map((r) => ({ file: files.get(r.sig), frames: r.frames })), todo });
  }
  fs.writeFileSync(path.join(job.outDir, "plan.json"), JSON.stringify(plan));
}

/**
 * Capture states of one layer: { kind, rect, items: [{ file, frame }] }. The window is the size of the area
 * and shows just that part of the canvas. Several of these processes run side by side (windows inside one
 * process share its compositor, separate processes scale with the cores).
 */
async function captureCaptions() {
  const page = await captionPage(job.rect);
  // a crashed page would leave the next frame waiting forever: end the process so the server starts another
  page.win.webContents.on("render-process-gone", (_e, d) => {
    process.stderr.write(`caption page ended (${d.reason})`);
    app.exit(1);
  });
  const area = { x: 0, y: 0, width: job.rect.width, height: job.rect.height };
  let done = 0;
  let reported = 0;
  for (const item of job.items) {
    const what = `字幕第 ${item.frame} 帧`;
    await within(page.run(`window.__aicutCaptions.seek(${JSON.stringify(job.kind)}, ${Math.round((item.frame / job.fps) * 1e6)})`), FRAME_LIMIT_MS, what);
    fs.writeFileSync(path.join(job.outDir, item.file), await within(capture(page.win, area), FRAME_LIMIT_MS, what));
    done += 1;
    // every frame when frames are slow, at most 4 times a second when they are fast
    if (done === job.items.length || Date.now() - reported >= 250) {
      reported = Date.now();
      process.stdout.write(`done=${done}\n`);
    }
  }
}

// Every piece of visible text on the page: the box of its letters (not of its element, which can be far wider),
// whether its own box cuts it off, and whether a box around it hides part of it. Text hidden whole by such a box,
// or too faint to read (a watermark word), does not count.
const MEASURE = `(() => {
  const found = [];
  const range = document.createRange();
  for (const el of document.querySelectorAll("body *")) {
    if (!(el instanceof HTMLElement)) continue;
    const nodes = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim());
    if (!nodes.length) continue;
    let opacity = 1, shown = true;
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === "none" || cs.visibility === "hidden") { shown = false; break; }
      opacity *= Number(cs.opacity);
    }
    if (!shown || opacity < 0.3) continue;
    let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
    for (const n of nodes) {
      range.selectNodeContents(n);
      for (const q of range.getClientRects()) {
        if (q.width < 1 || q.height < 1) continue;
        l = Math.min(l, q.left); t = Math.min(t, q.top); r = Math.max(r, q.right); b = Math.max(b, q.bottom);
      }
    }
    if (l === Infinity) continue;
    let cut = false, hidden = false;
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      if (getComputedStyle(n).overflow === "visible") continue;
      const c = n.getBoundingClientRect();
      if (r <= c.left || l >= c.right || b <= c.top || t >= c.bottom) { hidden = true; break; }
      if (l < c.left - 2 || t < c.top - 2 || r > c.right + 2 || b > c.bottom + 2) cut = true;
    }
    if (hidden) continue;
    const clipped = getComputedStyle(el).overflow !== "visible" && (el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2);
    const clip = el.closest("[data-clip]")?.dataset.clip;
    found.push({ text: el.textContent.trim().replace(/\\s+/g, " ").slice(0, 40), rect: [l, t, r, b].map(Math.round), clipped, cut, clip });
  }
  return found;
})()`;

const LAYOUT_SEEK = `window.__layoutSeek = async (t) => {
  const pause = () => { for (const a of document.getAnimations()) { a.pause(); a.currentTime = t * 1000; } };
  const raf = window.__motionNativeRAF || requestAnimationFrame;
  pause();
  if (typeof window.__motionSeek === "function") await window.__motionSeek(t);
  else if (typeof window.render === "function") await window.render(t);
  await new Promise((r) => raf(r));
  pause();
  await new Promise((r) => raf(() => raf(r)));
  return true;
};
true;`;

/** One graphic page at its times, seeked the way the export does. A page that does not open only loses itself. */
async function measurePage(page) {
  const file = path.join(job.outDir, "layout-page.html");
  fs.writeFileSync(file, wrap(page.html, page.width, page.height));
  const win = offscreenWindow(page.width, page.height);
  win.webContents.setFrameRate(240);
  const exec = (js) => within(win.webContents.executeJavaScript(js), FRAME_LIMIT_MS, page.name);
  try {
    await within(win.loadFile(file), FRAME_LIMIT_MS, page.name); // a page can hang in its own script while loading
    await pageReady(win);
    await exec(LAYOUT_SEEK);
    await exec("document.fonts ? document.fonts.ready.then(() => true) : true");
    const seen = [];
    for (const t of page.times) {
      await exec(`window.__layoutSeek(${Number(t).toFixed(4)})`);
      seen.push({ t, texts: await exec(MEASURE) });
    }
    return { name: page.name, seen };
  } catch (e) {
    return { name: page.name, error: String((e && e.message) || e).slice(0, 300) };
  } finally {
    win.destroy();
  }
}

/**
 * Where text ends up, without drawing a frame. captions: [{ id, kind, us }] on the caption page (needs `url`);
 * pages: [{ name, html, width, height, times }]. Writes { captions: [{ id, texts }], pages: [{ name, seen | error }] }.
 */
async function measureLayout() {
  // pages open one at a time: closing the last window must not end the app before the next one opens
  app.on("window-all-closed", () => {});
  const result = { captions: [], pages: [] };
  const total = (job.captions?.length ?? 0) + (job.pages?.length ?? 0);
  let done = 0;
  const tick = () => { done += 1; process.stdout.write(`layout=${done}/${total}\n`); };
  if (job.captions?.length) {
    let page;
    try {
      page = await captionPage();
      for (const item of job.captions) {
        await within(page.run(`window.__aicutCaptions.seek(${JSON.stringify(item.kind)}, ${Math.round(item.us)})`), FRAME_LIMIT_MS, `字幕 ${item.id}`);
        result.captions.push({ id: item.id, texts: await within(page.run(MEASURE), FRAME_LIMIT_MS, `字幕 ${item.id}`) });
        tick();
      }
    } catch (e) {
      // the graphics can still be measured
      result.captionError = String((e && e.message) || e).slice(0, 300);
    } finally {
      page?.win.destroy();
    }
  }
  // graphic pages are the user's and the AI's HTML: they get no way to the local server
  delete job.allow;
  delete job.redirect;
  for (const page of job.pages ?? []) {
    result.pages.push(await measurePage(page));
    tick();
  }
  fs.writeFileSync(job.out, JSON.stringify(result));
}

/**
 * AI audio: { url (?surface=audio), allow, code, duration, outDir }. Renders the Tone.js program offline and
 * writes audio.wav, or error.txt with the program's error for the agent to fix.
 */
async function renderAudio() {
  const win = offscreenWindow(320, 200);
  await win.loadURL(job.url);
  const run = (js) => win.webContents.executeJavaScript(js);
  let ready = false;
  for (let i = 0; i < 300 && !ready; i++) {
    ready = await run("Boolean(window.__aicutAudio)");
    if (!ready) await sleep(50);
  }
  if (!ready) throw new Error("audio page did not load");
  const r = await run(`window.__aicutAudio.render(${JSON.stringify(job.code)}, ${Number(job.duration)})`);
  if (!r.ok) {
    fs.writeFileSync(path.join(job.outDir, "error.txt"), r.error);
    return;
  }
  const out = fs.openSync(path.join(job.outDir, "audio.wav"), "w");
  const size = 4 << 20;
  for (let from = 0; from < r.bytes; from += size) fs.writeSync(out, Buffer.from(await run(`window.__aicutAudio.chunk(${from}, ${size})`), "base64"));
  fs.closeSync(out);
  process.stdout.write(`audio bytes=${r.bytes} peak=${r.peak.toFixed(3)}\n`);
}

app.whenReady().then(async () => {
  try {
    fs.mkdirSync(job.outDir, { recursive: true });
    if (job.mode === "audio") {
      await renderAudio();
      app.exit(0);
      return;
    }
    if (job.mode === "layout") {
      await measureLayout();
      app.exit(0);
      return;
    }
    if (job.url) {
      await (job.mode === "capture" ? captureCaptions() : planCaptions());
      app.exit(0);
      return;
    }
    const page = path.join(job.outDir, "graphic.html");
    fs.writeFileSync(page, wrap(job.html));
    const win = offscreenWindow(job.width, job.height + MARK_H);
    win.webContents.setFrameRate(240);
    // page errors (a three.js import that does not resolve, a typo) end the render with the message
    const errors = [];
    win.webContents.on("console-message", (e) => {
      if (e.level === "error") errors.push(e.message);
      if (process.env.AICUT_RENDER_DEBUG) process.stderr.write(`[page ${e.level}] ${e.message}\n`);
    });
    if (job.three) {
      serveGraphic(page);
      await win.loadURL("aicut://graphic/index.html");
    } else {
      await win.loadFile(page);
    }
    await pageReady(win);
    // a three.js scene is drawn by window.render(t): without it the module did not load or threw
    if (job.three && !(await win.webContents.executeJavaScript("window.motion && window.motion.hasRender ? window.motion.hasRender() : typeof window.render === 'function'"))) {
      throw new Error(`3D graphic did not start (window.render is not defined)${errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ": check the imports (\"three\", \"three/addons/…\")"}`);
    }
    await win.webContents.executeJavaScript(SEEK);
    await win.webContents.executeJavaScript("document.fonts ? document.fonts.ready.then(() => true) : true");
    const frames = Math.max(1, Math.round(job.duration * job.fps));
    // warm-up: every animation exists and is paused before the first frame
    await win.webContents.executeJavaScript("window.__aicutSeek(0, 65535)");
    await nextPaint(win, 1000);
    for (let i = 0; i < frames; i++) {
      await win.webContents.executeJavaScript(`window.__aicutSeek(${(i / job.fps).toFixed(5)}, ${i})`);
      fs.writeFileSync(path.join(job.outDir, `f${String(i).padStart(5, "0")}.png`), await captureVerified(win, i));
    }
    process.stdout.write(`frames=${frames}\n`);
    app.exit(0);
  } catch (e) {
    process.stderr.write(String(e && e.stack || e));
    app.exit(1);
  }
});
