// 照脚本录网页的离屏录制器（Electron）。页面里的时间由虚拟时钟（src/core/recording/clock.ts）推进，
// 每一帧：做到期的脚本动作 → 时钟走到这一帧 → 等画面真的画到这一帧（底下帧号色条）→ 截下来交给 FFmpeg。
// 画面连续一段不变、下一个动作或页面定时器还没到，就把这段改成定格（一张图拉长），省掉逐帧；
// 一直在动的页面（动态背景）不会停下来，自然整段逐帧。
//
// 任务（job.json）：
//   { mode: "inspect", url, width, height, root?, clockJs, deckJs, outDir }
//       打开页面，读出结构（window.__recDeck.inspect()），写 outDir/result.json：{ deck, errors }
//   { mode: "record", …同上, fps, frames, actions: [{ at, kind, … }], settleFrames, ffmpeg, videoArgs: [...], gpu? }
//       录 frames 帧，写 outDir/seg-0001.mp4…；result.json：{ deck, spans: [{ kind, from, to, file }], media, errors, stats }
// 进度：stdout 一行一个 progress=0.42
// 用法：Electron render-page.cjs <job.json>
const { app, BrowserWindow, session } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");

// 后台进程：没接住的错误只写 stderr、非零退出，不能在用户屏幕上弹「主进程出错」的对话框
process.on("uncaughtException", (e) => { try { process.stderr.write(`render-page: ${String((e && e.stack) || e)}\n`); } catch (_) { /* stderr 已关 */ } app.exit(1); });
process.on("unhandledRejection", (e) => { try { process.stderr.write(`render-page: ${String((e && e.stack) || e)}\n`); } catch (_) { /* 同上 */ } app.exit(1); });

function readJob(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { process.stderr.write(`render-page: 读不到任务文件 ${file}：${(e && e.message) || e}\n`); process.exit(2); }
}
const job = readJob(process.argv[process.argv.length - 1]);
app.dock?.hide();
// 页面自己的 WebGL 动态背景要 GPU；关掉以后软件渲染更慢、两遍更不一致（试验实测）
if (job.gpu === false) app.disableHardwareAcceleration();
const own = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "aicut-page-"));
app.setPath("userData", own);
app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");
app.commandLine.appendSwitch("force-color-profile", "srgb");
app.commandLine.appendSwitch("disable-lcd-text");
app.commandLine.appendSwitch("dns-prefetch-disable");
app.commandLine.appendSwitch("force-webrtc-ip-handling-policy", "disable_non_proxied_udp");
// 页面在后台也不降帧、不节流定时器
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
process.on("exit", () => { try { fs.rmSync(own, { recursive: true, force: true }); } catch (_) { /* 系统临时目录 */ } });
app.on("window-all-closed", () => {});

/** 帧号色条：窗口比画面高 MARK_H 像素，色条在画面下方，截完裁掉 */
const MARK_H = 2;
const MARK_BITS = 16;
/** 末尾两格固定一白一黑：和页面底色区分开（底色凑不出一白一黑） */
const MARK_CELLS = MARK_BITS + 2;
const LIMIT_MS = 60_000;
const READY_MS = 30_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function within(promise, ms, what) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}：${ms / 1000} 秒没有完成`)), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}
const progress = (v) => process.stdout.write(`progress=${Math.max(0, Math.min(1, v)).toFixed(4)}\n`);

/**
 * 页面只读得到它自己的东西：本机文件页只许读 root 目录下的文件（和 data: / blob:），网址页只许它自己的源。
 * 其余请求一律拦下，页面里的脚本连不出去。
 */
function allowed(url, page) {
  if (/^(data|blob|devtools):/.test(url)) return true;
  try {
    const u = new URL(url);
    if (page.protocol === "file:") {
      if (u.protocol !== "file:") return false;
      // 按文件夹比（同 src/server/base/paths.ts 的 inside），链接按真实位置算：文件夹里的链接指到外面也不行
      const real = (p) => { try { return fs.realpathSync(p); } catch (_) { return path.resolve(p); } };
      const file = real(decodeURIComponent(u.pathname));
      const root = real(job.root || path.dirname(decodeURIComponent(page.pathname)));
      const rel = path.relative(root, file);
      return rel !== "" && rel.split(path.sep)[0] !== ".." && !path.isAbsolute(rel);
    }
    return u.origin === page.origin;
  } catch (_) {
    return false;
  }
}

function preloadFile() {
  // 沙箱里的 preload：在页面任何脚本之前，把时钟装进页面的主世界
  const file = path.join(job.outDir, "preload.js");
  const src = `const { contextBridge } = require("electron");
contextBridge.executeInMainWorld({ func: (code) => { (0, eval)(code); }, args: [${JSON.stringify(job.clockJs)}] });`;
  fs.writeFileSync(file, src);
  return file;
}

async function openPage(errors) {
  const page = new URL(job.url);
  const ses = session.fromPartition(`record-${process.pid}`);
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !allowed(d.url, page) }));
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  const win = new BrowserWindow({
    width: job.width, height: job.height + MARK_H, show: false, frame: false, useContentSize: true, backgroundColor: "#000000",
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, session: ses, preload: preloadFile(), spellcheck: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e, url) => { if (url.split("#")[0] !== job.url.split("#")[0]) e.preventDefault(); });
  win.webContents.on("console-message", (e) => { if (e.level === "error" && errors.length < 30) errors.push(String(e.message).slice(0, 500)); });
  win.webContents.on("render-process-gone", (_e, d) => { process.stderr.write(`页面进程退出了（${d.reason}）\n`); app.exit(1); });
  win.webContents.setFrameRate(240);
  const exec = (js, what) => within(win.webContents.executeJavaScript(js), LIMIT_MS, what);
  await within(win.loadURL(job.url), LIMIT_MS, "打开页面");
  if (!(await exec("Boolean(window.__rec)", "检查时钟"))) throw new Error("虚拟时钟没有装进页面");
  // 等页面自己准备好：网页 PPT 会标 data-deck-ready；别的页面等字体
  const t0 = Date.now();
  while (Date.now() - t0 < READY_MS) {
    const ok = await exec("document.readyState === 'complete' && (!window.Deck || document.documentElement.hasAttribute('data-deck-ready'))", "等页面");
    if (ok) break;
    await sleep(100);
  }
  await exec("document.fonts ? document.fonts.ready.then(() => true) : true", "等字体");
  await exec(job.deckJs, "装读取器");
  return { win, exec };
}

function nextPaint(win, timeout) {
  return new Promise((resolve) => {
    const done = (ok) => { clearTimeout(timer); win.webContents.off("paint", onPaint); resolve(ok); };
    const onPaint = () => done(true);
    const timer = setTimeout(() => done(false), timeout);
    win.webContents.on("paint", onPaint);
    win.webContents.invalidate();
  });
}

const STRIP = `(() => {
  const strip = document.createElement("div");
  strip.style.cssText = "all:initial;position:fixed;left:0;top:${job.height}px;width:${job.width}px;height:${MARK_H}px;display:flex;z-index:2147483647;pointer-events:none";
  const cells = [];
  for (let k = 0; k < ${MARK_CELLS}; k++) {
    const c = document.createElement("div");
    c.style.cssText = "all:initial;display:block;flex:1;background:" + (k === ${MARK_CELLS - 1} ? "#000" : "#fff");
    strip.appendChild(c);
    if (k < ${MARK_BITS}) cells.push(c);
  }
  document.documentElement.appendChild(strip);
  // 视图过渡期间页面显示的是快照：色条有自己的过渡名字、不要旧快照、不做动画，它就一直是实时的
  strip.style.viewTransitionName = "aicut-rec-strip";
  const css = document.createElement("style");
  css.textContent = "::view-transition-old(aicut-rec-strip){display:none}::view-transition-group(aicut-rec-strip),::view-transition-new(aicut-rec-strip){animation:none}";
  document.documentElement.appendChild(css);
  const raf = window.__recNativeRAF;
  window.__recFrame = async (ms, frame) => {
    await window.__rec.advanceTo(ms);
    cells.forEach((c, k) => { c.style.background = (frame >> k) & 1 ? "#fff" : "#000"; });
    await new Promise((r) => raf(() => raf(r)));
    return true;
  };
  return true;
})()`;

function markerOf(img, scale) {
  const strip = img.crop({ x: 0, y: Math.round(job.height * scale), width: img.getSize().width, height: Math.max(1, Math.round(MARK_H * scale)) });
  const { width, height } = strip.getSize();
  const bmp = strip.toBitmap();
  const y = Math.floor(height / 2);
  const cell = (k) => {
    const x = Math.min(width - 1, Math.round(((k + 0.5) / MARK_CELLS) * width));
    const i = (y * width + x) * 4;
    return (bmp[i] + bmp[i + 1] + bmp[i + 2]) / 3 > 128;
  };
  if (cell(MARK_CELLS - 2) !== true || cell(MARK_CELLS - 1) !== false) return -1;
  let n = 0;
  for (let k = 0; k < MARK_BITS; k++) if (cell(k)) n |= 1 << k;
  return n;
}

/** 截一帧，确认截到的就是这一帧（帧号色条对得上），裁掉色条 */
async function capture(win, frame, stats) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const img = await win.webContents.capturePage();
    const scale = img.getSize().height / (job.height + MARK_H);
    if (markerOf(img, scale) === frame) {
      const pic = img.crop({ x: 0, y: 0, width: Math.round(job.width * scale), height: Math.round(job.height * scale) });
      const s = pic.getSize();
      return s.width === job.width && s.height === job.height ? pic : pic.resize({ width: job.width, height: job.height, quality: "best" });
    }
    stats.retries++;
    await nextPaint(win, attempt < 10 ? 120 : 500);
  }
  throw new Error(`第 ${frame} 帧一直没有画出来`);
}

/** 一段逐帧：原始帧从管道送进 FFmpeg */
function framesWriter(file) {
  const p = spawn(job.ffmpeg, ["-y", "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgra", "-s", `${job.width}x${job.height}`, "-r", String(job.fps), "-i", "-", ...job.videoArgs, "-r", String(job.fps), "-an", file], { stdio: ["pipe", "ignore", "pipe"] });
  let err = "";
  p.stderr.on("data", (d) => { err += d; });
  const closed = new Promise((resolve, reject) => p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`编码失败（${code}）：${err.slice(-400)}`)))));
  return {
    write: (buf) => new Promise((r) => (p.stdin.write(buf) ? r() : p.stdin.once("drain", r))),
    end: () => { p.stdin.end(); return closed; },
  };
}

/** 一段定格：一张图拉成 n 帧 */
function holdWriter(file, png, n) {
  const still = file.replace(/\.mp4$/, ".png");
  fs.writeFileSync(still, png);
  const p = spawn(job.ffmpeg, ["-y", "-hide_banner", "-loglevel", "error", "-loop", "1", "-framerate", String(job.fps), "-i", still, "-frames:v", String(n), ...job.videoArgs, "-r", String(job.fps), "-an", file], { stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  p.stderr.on("data", (d) => { err += d; });
  return new Promise((resolve, reject) => p.on("close", (code) => { fs.rmSync(still, { force: true }); code === 0 ? resolve() : reject(new Error(`定格编码失败（${code}）：${err.slice(-400)}`)); }));
}

const frameOf = (at) => Math.ceil(at * job.fps - 1e-6);
const msOf = (frame) => (frame * 1000) / job.fps;

async function record() {
  const errors = [];
  const { win, exec } = await openPage(errors);
  const deck = await exec("window.__recDeck.inspect()", "读结构");
  await exec(STRIP, "装帧号条");
  await exec("window.__rec.start()", "开时钟");
  const actions = job.actions.map((a) => ({ ...a, frame: frameOf(a.at) }));
  const spans = [];
  const encodes = [];
  const stats = { rendered: 0, held: 0, retries: 0, maxFrameMs: 0, failedActions: [] };
  // 逐帧算的每一帧的位图哈希（前 12 位）：[帧号, 哈希]，用来比两遍录得是否一样
  const hashes = [];
  const started = Date.now();
  let ai = 0;
  let seg = 0;
  let writer = null;
  let spanFrom = 0;
  let lastHash = "";
  let same = 0;
  const segFile = () => path.join(job.outDir, `seg-${String(++seg).padStart(4, "0")}.mp4`);
  const closeFrames = async (to) => {
    if (!writer) return;
    const w = writer;
    writer = null;
    encodes.push(w.end());
    spans.push({ kind: "frames", from: spanFrom, to, file: w.file });
  };
  for (let k = 0; k < job.frames; k++) {
    const t0 = Date.now();
    while (ai < actions.length && actions[ai].frame <= k) {
      const a = actions[ai++];
      const { at: _at, frame: _f, ...act } = a;
      // 动作出错由时钟接住记进 errors（页面照常往下走）；多出来的那条就是这个动作的
      const before = await exec("window.__rec.errors.length", "读报错");
      await exec(`window.__rec.act(() => { if (!window.__recDeck.act(${JSON.stringify(act)})) throw new Error("这个页面做不了 ${a.kind}"); })`, `第 ${k} 帧的动作`);
      const why = await exec(`window.__rec.errors.slice(${before})[0] || ""`, "读报错");
      if (why) stats.failedActions.push({ at: a.at, kind: a.kind, why: String(why).split("\n")[0].slice(0, 200) });
    }
    await exec(`window.__recFrame(${msOf(k).toFixed(4)}, ${k & 0xffff})`, `第 ${k} 帧`);
    const img = await capture(win, k & 0xffff, stats);
    const bmp = img.toBitmap();
    const hash = crypto.createHash("sha1").update(bmp).digest("hex");
    hashes.push([k, hash.slice(0, 12)]);
    same = hash === lastHash ? same + 1 : 0;
    lastHash = hash;
    if (!writer) { const file = segFile(); writer = framesWriter(file); writer.file = file; spanFrom = k; }
    await writer.write(bmp);
    stats.rendered++;
    stats.maxFrameMs = Math.max(stats.maxFrameMs, Date.now() - t0);
    // 画面连着 settleFrames 帧没变：到下一个动作或页面下一件事之前都定格
    if (same >= job.settleFrames) {
      const nextAction = ai < actions.length ? actions[ai].frame : job.frames;
      const pending = await exec("window.__rec.pending()", "看页面接下来做什么");
      const nextPage = pending === null ? job.frames : Math.max(k + 1, frameOf(pending / 1000));
      const until = Math.min(nextAction, nextPage, job.frames);
      if (until - (k + 1) >= 2) {
        await closeFrames(k + 1);
        const file = segFile();
        encodes.push(holdWriter(file, img.toPNG(), until - (k + 1)));
        spans.push({ kind: "hold", from: k + 1, to: until, file });
        stats.held += until - (k + 1);
        k = until - 1;
        same = 0;
      }
    }
    if (k % 15 === 0) progress(k / job.frames);
  }
  await closeFrames(job.frames);
  await Promise.all(encodes);
  const media = await exec("window.__rec.media()", "读播放表");
  const pageErrors = await exec("window.__rec.errors", "读报错");
  progress(1);
  return { deck, spans, media, hashes, errors: [...errors, ...pageErrors].slice(0, 40), stats: { ...stats, ms: Date.now() - started } };
}

async function inspect() {
  const errors = [];
  const { exec } = await openPage(errors);
  const deck = await exec("window.__recDeck.inspect()", "读结构");
  const pageErrors = await exec("window.__rec.errors", "读报错");
  return { deck, errors: [...errors, ...pageErrors].slice(0, 40) };
}

app.whenReady().then(async () => {
  fs.mkdirSync(job.outDir, { recursive: true });
  const result = job.mode === "inspect" ? await inspect() : await record();
  fs.writeFileSync(path.join(job.outDir, "result.json"), JSON.stringify(result));
  app.exit(0);
});
