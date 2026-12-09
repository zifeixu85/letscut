// 代码动画的离屏渲染器（Electron）。和 src/desktop/render-graphic.cjs 同样的截帧办法（帧号色条确认画面真的画到了这一帧），
// 不同的是：页面带可复现运行时（src/core/motion/runtime.ts），由 window.__motionSeek(t) 定位；可以只渲指定的几帧；
// 每帧算出位图的哈希，用来检查「同一帧渲两次一样」。
//
// 任务（job.json）：
//   { mode: "frames", page, width, height, fps, frames: [帧号…], outDir, vendor, three?, gpu?, assets?, thumbs?: [帧号…] }
//       一个页面按顺序渲这些帧，写 f00012.png，thumbs 里的帧另写小图 t00012.bgra（量颜色、看封面用）
//   { mode: "probe", …同上, frames: [帧号…], repeat: 2 }
//       每一帧都在新开的页面里直接定位、渲 repeat 次，比较像素
//   { mode: "sheet", width, height, items: [{ file, label, note? }], title, out }
//       把截图拼成一张小样（带标签）
//   { mode: "audio", program, seconds, out, vendor: { tone } }
//       离线渲染一段 Tone.js 程序（背景音乐、合成音效），写成 48 kHz 立体声 WAV
//   { mode: "measure", …同 frames, times: [秒…], phone?: { at: [秒…], width }, legible?: [秒…] }
//       按时间走一遍：每个时刻屏幕上看得见的字（位置、字号、有没有被切掉）和画面比上一个时刻变了多少；
//       phone 里的时刻另存一张手机宽度的截图（看手机上字够不够大）；
//       legible 里的时刻再截一张把字形藏起来的，每段字附近那一块（照常的 + 藏了字的，RGBA）存成文件，
//       交回去算字和背后画面拉不拉得开（src/core/motion/legibility.ts）
// 结果写到 outDir/result.json：{ frames: [{ index, file, hash, thumb? }], probes: [...], errors: [...] }
// 用法：Electron render-motion.cjs <job.json>
const { app, BrowserWindow, protocol, session } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

// 这是后台进程：任何没接住的错误都只写 stderr、以非零码退出，不能让 Electron 在用户屏幕上弹「主进程出错」的对话框。
// 调用方（renderer.ts）看退出码和 result.json，退出码非零就当这次渲染失败。
process.on("uncaughtException", (e) => {
  try { process.stderr.write(`render-motion: ${String((e && e.stack) || e)}\n`); } catch (_) { /* stderr 已关，也只能退出 */ }
  app.exit(1);
});
process.on("unhandledRejection", (e) => {
  try { process.stderr.write(`render-motion: ${String((e && e.stack) || e)}\n`); } catch (_) { /* 同上 */ }
  app.exit(1);
});

/** 读任务文件。临时目录可能已经被删了（调用方中途取消、测试收尾），读不到就退出码 2 */
function readJob(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    process.stderr.write(`render-motion: 读不到任务文件 ${file}：${(e && e.message) || e}\n`);
    process.exit(2);
  }
}
const job = readJob(process.argv[process.argv.length - 1]);
app.dock?.hide();
if (!job.gpu) app.disableHardwareAcceleration();
// 几个渲染进程同时跑时不共用一份用户目录和 GPU 缓存（共用时 GPU 持久缓存会报错，截图跟着失败）
const own = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "aicut-motion-"));
app.setPath("userData", own);
app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");
process.on("exit", () => { try { fs.rmSync(own, { recursive: true, force: true }); } catch (_) { /* 系统临时目录，清不掉也无妨 */ } });
protocol.registerSchemesAsPrivileged([{ scheme: "aicut", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
app.commandLine.appendSwitch("disable-threaded-animation");
// 颜色按 sRGB 截（量品牌色要准），不随显示器
app.commandLine.appendSwitch("force-color-profile", "srgb");
// 只重画变了的那一小块时，边缘的抗锯齿会和整块重画差一两级：每次都整块重画，文字也不用 LCD 次像素
app.commandLine.appendSwitch("disable-partial-raster");
app.commandLine.appendSwitch("disable-lcd-text");
// 每一帧等所有图块都栅格化完再出图（Puppeteer 截确定性截图用的同一个开关）。安装版里机器忙时，
// 新开窗口跳到某一帧，大画布的图块还没画好就被截了下来：除了最上面几行，整帧纯黑，小样复查对着黑屏改页面，把画面改空了
app.commandLine.appendSwitch("run-all-compositor-stages-before-draw");
// 页面可能是 AI 写的：除了下面的私有地址，什么都出不去（DNS 预取、WebRTC 也不行）
app.commandLine.appendSwitch("dns-prefetch-disable");
app.commandLine.appendSwitch("force-webrtc-ip-handling-policy", "disable_non_proxied_udp");
app.on("window-all-closed", () => {});

const MARK_H = 4;
const MARK_BITS = 16;
/**
 * 帧号条末尾两格固定一白一黑。没有它，第 0 帧的帧号「全黑」和帧号条还没画上时深色底页面的那一条（页面底色）分不开：
 * 机器很忙时新开窗口第一次截到的还是打开页面时的那一帧，也当成第 0 帧截走了（小样少了颗粒层，交回 AI 多改了一版）。
 * 页面底色是一整片同一个颜色，凑不出一白一黑。
 */
const MARK_CELLS = MARK_BITS + 2;
const THUMB_W = 160;
const FRAME_LIMIT_MS = 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function within(promise, ms, what) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}：${ms / 1000} 秒没有完成`)), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

const TYPES = { js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8", html: "text/html; charset=utf-8", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", svg: "image/svg+xml", json: "application/json", woff2: "font/woff2" };
const typeOf = (file) => TYPES[path.extname(file).slice(1).toLowerCase()] || "application/octet-stream";
const send = (file) => new Response(fs.readFileSync(file), { headers: { "content-type": typeOf(file), "access-control-allow-origin": "*" } });

/** aicut://motion/page.html 是页面；/vendor/<库>.js、/vendor/three/…、/assets/<名字>、/sheet/<序号> 是它能读的本机文件 */
let ses = null;
async function serve() {
  // 单独的会话：代理指向一个不存在的地址，就算有绕过 webRequest 的请求也连不出去
  ses = session.fromPartition("motion-render");
  await ses.setProxy({ proxyRules: "socks5://127.0.0.1:9", proxyBypassRules: "<-loopback>" });
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(data|blob|aicut):/.test(d.url) }));
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  const threeRoot = job.three ? path.resolve(job.three) : null;
  ses.protocol.handle("aicut", (req) => {
    const u = new URL(req.url);
    const p = decodeURIComponent(u.pathname);
    if (p === "/page.html" && job.page) return send(job.page);
    let m = /^\/vendor\/([a-z0-9-]+)\.js$/.exec(p);
    if (m && job.vendor && job.vendor[m[1]]) return send(job.vendor[m[1]]);
    m = /^\/vendor\/three\/((?:build|examples\/jsm)\/[\w./-]+\.m?js)$/.exec(p);
    if (m && threeRoot && !m[1].includes("..")) {
      const file = path.resolve(threeRoot, m[1]);
      if (file.startsWith(threeRoot + path.sep) && fs.existsSync(file)) return send(file);
    }
    m = /^\/assets\/([\w.-]+)$/.exec(p);
    if (m && job.assets && job.assets[m[1]]) return send(job.assets[m[1]]);
    m = /^\/sheet\/(\d+)$/.exec(p);
    if (m && job.items && job.items[Number(m[1])]) return send(job.items[Number(m[1])].file);
    return new Response("not found", { status: 404 });
  });
}

function offscreenWindow(width, height) {
  const win = new BrowserWindow({
    width, height, show: false, frame: false, transparent: false, backgroundColor: "#000000", useContentSize: true,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, javascript: true, backgroundThrottling: false, session: ses, webgl: Boolean(job.gpu), spellcheck: false },
  });
  // 只读本应用给的文件：不联网、不读本机其他文件、不开新窗口、不跳走
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.on("will-redirect", (e) => e.preventDefault());
  win.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  win.webContents.setFrameRate(240);
  return win;
}

function nextPaint(win, timeout = 5000) {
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
  strip.style.cssText = "all:initial;position:fixed;left:0;top:${job.height}px;width:${job.width}px;height:${MARK_H}px;display:flex;z-index:2147483647;pointer-events:none;opacity:1";
  const cells = [];
  for (let k = 0; k < ${MARK_CELLS}; k++) {
    const c = document.createElement("div");
    // 数据格先全白（还没跳过帧时读出来是 0xFFFF，不会当成哪一帧）；最后两格一白一黑，一直不变
    c.style.cssText = "all:initial;display:block;flex:1;opacity:1;background:" + (k === ${MARK_CELLS - 1} ? "#000" : "#fff");
    strip.appendChild(c);
    if (k < ${MARK_BITS}) cells.push(c);
  }
  document.documentElement.appendChild(strip);
  const raf = window.__motionNativeRAF || requestAnimationFrame;
  window.__motionFrame = async (t, frame) => {
    await window.__motionSeek(t);
    cells.forEach((c, k) => { c.style.background = (frame >> k) & 1 ? "#fff" : "#000"; });
    await new Promise((r) => raf(r));
    // 改了样式之后第一轮样式计算才生成的动画（CSS transition 等）
    window.__motionPauseCss(t);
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
    return bmp[i + 3] < 128 ? null : (bmp[i] + bmp[i + 1] + bmp[i + 2]) / 3 > 128;
  };
  // 帧号条还没画上（这一条是页面底色或窗口底色）：认不出是哪一帧
  if (cell(MARK_CELLS - 2) !== true || cell(MARK_CELLS - 1) !== false) return -1;
  let n = 0;
  for (let k = 0; k < MARK_BITS; k++) {
    const on = cell(k);
    if (on === null) return -1;
    if (on) n |= 1 << k;
  }
  return n;
}

/** 一张位图里纯黑（三个通道都不超过 2）的像素占多少 */
function blackShare(bitmap) {
  let black = 0;
  const n = bitmap.length / 4;
  for (let i = 0; i < bitmap.length; i += 4) if (bitmap[i] <= 2 && bitmap[i + 1] <= 2 && bitmap[i + 2] <= 2) black++;
  return n ? black / n : 0;
}
/** 这么多纯黑、页面底色又不是黑的：多半是图块还没画好 */
const UNPAINTED = 0.3;
/**
 * 新开窗口的第一次截图大片纯黑时，等它画出来的上限：按页面自己跑了多少帧算（页面里真实的帧回调，空闲时一秒约 240 帧），
 * 不按真实时间：机器忙时页面的帧也慢，等的真实时间跟着拉长；再加一个真实时间兜底，免得页面卡死时一直等。
 * 空闲时 360 帧约 1.5 秒，和以前一样。
 */
const UNPAINTED_FRAMES = 360;
const UNPAINTED_WALL_MS = 10_000;
/** 等满还是黑的那一帧，用跑热的窗口重截确认时的上限（加倍） */
const CONFIRM_FRAMES = 2 * UNPAINTED_FRAMES;
const CONFIRM_WALL_MS = 2 * UNPAINTED_WALL_MS;
/**
 * AICUT_UNPAINTED_MS 只给测试用（tests/motion-unpainted.test.ts 把上限写明，结果不看机器忙不忙；设成 0 是不等）：
 * 设了就只按这个真实时间（毫秒）等，不看页面帧数，重截确认也用它。产品里不设这个变量，读不到就用上面的默认值。
 */
const TEST_CAP_MS = /^\d+$/.test(process.env.AICUT_UNPAINTED_MS || "") ? Number(process.env.AICUT_UNPAINTED_MS) : null;
const FRESH_CAP = TEST_CAP_MS === null ? { frames: UNPAINTED_FRAMES, ms: UNPAINTED_WALL_MS } : { frames: Infinity, ms: TEST_CAP_MS };
const CONFIRM_CAP = TEST_CAP_MS === null ? { frames: CONFIRM_FRAMES, ms: CONFIRM_WALL_MS } : { frames: Infinity, ms: TEST_CAP_MS };
/** 等的时候每次让页面跑这么多帧再截一次 */
const WAIT_STEP_FRAMES = 12;
/** 让页面跑 n 帧（真实的帧回调），返回实际跑了几帧；页面卡住时最多等 limit 毫秒 */
async function pageFrames(win, n, limit) {
  const js = `new Promise((r) => { const raf = window.__motionNativeRAF || requestAnimationFrame; let k = 0; const tick = () => (++k >= ${n} ? r(k) : raf(tick)); raf(tick); })`;
  try {
    return Number(await within(win.webContents.executeJavaScript(js), limit, "等页面跑帧")) || 0;
  } catch (_) {
    return 0;
  }
}
/**
 * 这一趟里：新开窗口的第一次截图等过以后画出来了几次（waited）、等满了还是黑（kept）几次、
 * 等满的帧用跑热的窗口重截后不一样、换掉了几次（redone）；重截时也等满、和第一次不一样、还是大片黑的帧（left，帧号：
 * 两次截到的都不像画完了，调用的地方重渲这一段）。写进 result.json，事后查得到
 */
const unpaintedStats = { waited: 0, kept: 0, redone: 0, left: [] };

/**
 * 截一帧，并确认截到的就是这一帧（底下帧号色条）。fresh：新开的窗口刚跳到这一帧（小样每一帧、每段的第一帧）。
 * 帧号色条小、先画好，大画布的图块可能还没栅格化，截出来除了上面几行整帧纯黑（安装版机器忙时）：
 * 页面底色不是黑的、却有三成以上纯黑，就等重绘再截，最多等页面跑 UNPAINTED_FRAMES 帧（真实时间兜底）；等满了还是黑，照用。
 * 每个新窗口自己判断：以前一个窗口等满后这一趟就不再等，机器忙时正好在最该等的时候放弃，小样一连几张全黑。
 */
async function captureVerified(win, frame, o = {}) {
  const cap = o.cap ?? FRESH_CAP;
  let waitedSince = 0;
  let framesWaited = 0;
  for (let attempt = 0; attempt < 40; ) {
    const img = await win.webContents.capturePage();
    const scale = img.getSize().height / (job.height + MARK_H);
    if (markerOf(img, scale) !== frame) {
      attempt++;
      await nextPaint(win, attempt < 10 ? 120 : 500);
      continue;
    }
    const canvas = img.crop({ x: 0, y: 0, width: Math.round(job.width * scale), height: Math.round(job.height * scale) });
    if (o.fresh && !o.darkBg && cap.ms > 0 && blackShare(canvas.toBitmap()) > UNPAINTED) {
      waitedSince ||= Date.now();
      const elapsed = Date.now() - waitedSince;
      if (framesWaited < cap.frames && elapsed < cap.ms) {
        framesWaited += await pageFrames(win, WAIT_STEP_FRAMES, Math.min(1000, Math.max(50, cap.ms - elapsed)));
        await nextPaint(win, 120);
        continue;
      }
      // 等满还是黑：照用，交给调用的地方用跑热的窗口重截确认
      if (o.report) o.report.kept = true;
      if (!o.confirming) unpaintedStats.kept++;
    } else if (waitedSince && !o.confirming) unpaintedStats.waited++;
    const size = canvas.getSize();
    return size.width === job.width && size.height === job.height ? canvas : canvas.resize({ width: job.width, height: job.height, quality: "best" });
  }
  throw new Error(`第 ${frame} 帧一直没有画出来`);
}

/** 打开页面、等它准备好、装上帧号色条。页面的报错收进 errors */
async function openPage(errors) {
  const win = offscreenWindow(job.width, job.height + MARK_H);
  win.webContents.on("console-message", (e) => {
    if (e.level === "error" && errors.length < 30) errors.push(String(e.message).slice(0, 500));
    if (process.env.AICUT_RENDER_DEBUG) process.stderr.write(`[page ${e.level}] ${e.message}\n`);
  });
  win.webContents.on("render-process-gone", (_e, d) => { process.stderr.write(`page ended (${d.reason})`); app.exit(1); });
  const exec = (js, what) => within(win.webContents.executeJavaScript(js), FRAME_LIMIT_MS, what);
  await within(win.loadURL("aicut://motion/page.html"), FRAME_LIMIT_MS, "打开页面");
  if (!(await exec("Boolean(window.motion && window.__motionSeek)", "检查运行时"))) throw new Error("页面里没有可复现运行时（window.motion）");
  const ready = await exec("Promise.resolve(window.aicutReady).then(() => 'ok', (e) => 'error: ' + (e && e.message || e))", "等页面准备好");
  if (ready !== "ok") throw new Error(`页面准备失败（${ready}）`);
  await exec(STRIP, "装帧号条");
  // 页面底色本来就接近纯黑：大片纯黑是画出来的，不当成图块没画好
  const bg = String(await exec("getComputedStyle(document.body).backgroundColor", "读底色"));
  const rgb = (bg.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number);
  const darkBg = rgb.length === 3 && Math.max(...rgb) <= 8;
  return { win, exec, darkBg };
}

const pad = (i) => String(i).padStart(5, "0");
const hashOf = (img) => crypto.createHash("sha1").update(img.toBitmap()).digest("hex");

async function renderFrame(page, index, fresh = false, o = {}) {
  await seekFrame(page, index);
  return captureVerified(page.win, index & 0xffff, { ...o, fresh, darkBg: page.darkBg });
}
function seekFrame(page, index) {
  return page.exec(`window.__motionFrame(${(index / job.fps).toFixed(6)}, ${index & 0xffff})`, `第 ${index} 帧`);
}

/**
 * 等满还是黑的那一帧，在跑热了的窗口里再渲一次、截图确认：不靠时间猜，看同一帧在多干过活的窗口里是什么样。
 * 返回确认时截到的图；这个窗口里也一直是黑的，返回的就和原来一样（真画了黑）。
 */
async function confirmFrame(page, index, report) {
  return renderFrame(page, index, true, { cap: CONFIRM_CAP, confirming: true, report });
}

function writeThumb(img, index) {
  const h = Math.round((THUMB_W * job.height) / job.width);
  const small = img.resize({ width: THUMB_W, height: h, quality: "best" });
  const file = path.join(job.outDir, `t${pad(index)}.bgra`);
  fs.writeFileSync(file, small.toBitmap());
  return { file, width: THUMB_W, height: h };
}

async function renderFrames(result) {
  const page = await openPage(result.errors);
  const thumbs = new Set(job.thumbs || []);
  let done = 0;
  const first = {};
  const write = (index, img) => {
    const file = path.join(job.outDir, `f${pad(index)}.png`);
    fs.writeFileSync(file, img.toPNG());
    return { index, file, hash: hashOf(img), ...(thumbs.has(index) ? { thumb: writeThumb(img, index) } : {}) };
  };
  for (const [k, index] of job.frames.entries()) {
    const img = await renderFrame(page, index, k === 0, k === 0 ? { report: first } : {});
    result.frames.push(write(index, img));
    done += 1;
    process.stdout.write(`done=${done}/${job.frames.length}\n`);
  }
  // 这一段的第一帧等满还是黑：这个窗口已经渲完整段、跑热了，跳回第一帧再截一次，不一样就换上（成片里不留没画好的帧）
  if (first.kept && result.frames.length) {
    const index = job.frames[0];
    const report = {};
    const img = await confirmFrame(page, index, report);
    if (hashOf(img) !== result.frames[0].hash) {
      result.frames[0] = write(index, img);
      unpaintedStats.redone++;
      // 重截时也等满、还是大片黑，又和第一次截的不一样：两次都不像画完了，记下来（renderer.ts 重渲这一段）
      if (report.kept) unpaintedStats.left.push(index);
    }
  }
  page.win.destroy();
}

/** 两张位图差多少：不一样的像素数、最大的通道差 */
function diff(a, b) {
  const x = a.toBitmap();
  const y = b.toBitmap();
  let pixels = 0;
  let max = 0;
  for (let i = 0; i < x.length; i += 4) {
    const d = Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2]), Math.abs(x[i + 3] - y[i + 3]));
    if (d) { pixels += 1; if (d > max) max = d; }
  }
  return { pixels, max };
}

async function probe(result) {
  const repeat = Math.max(2, job.repeat || 2);
  const all = [];
  for (const index of job.frames) {
    const shots = [];
    for (let r = 0; r < repeat; r++) {
      const page = await openPage(result.errors);
      try {
        const report = {};
        shots.push({ img: await renderFrame(page, index, true, { report }), kept: Boolean(report.kept) });
      } finally {
        page.win.destroy();
      }
    }
    all.push({ index, shots });
    process.stdout.write(`probe=${all.length}/${job.frames.length}\n`);
  }
  // 等满还是黑的小样：新开一个窗口，先渲一遍这一帧让窗口干点活，再渲一遍截图确认；不一样就换上
  for (const { index, shots } of all) {
    if (!shots.some((x) => x.kept)) continue;
    const page = await openPage(result.errors);
    try {
      await seekFrame(page, index);
      await nextPaint(page.win, 500);
      const img = await confirmFrame(page, index);
      const hash = hashOf(img);
      for (const x of shots) {
        if (!x.kept || hashOf(x.img) === hash) continue;
        x.img = img;
        unpaintedStats.redone++;
      }
    } finally {
      page.win.destroy();
    }
  }
  for (const { index, shots: taken } of all) {
    const shots = taken.map((x) => x.img);
    const hashes = shots.map(hashOf);
    const file = path.join(job.outDir, `f${pad(index)}.png`);
    fs.writeFileSync(file, shots[0].toPNG());
    const same = hashes.every((h) => h === hashes[0]);
    const d = same ? { pixels: 0, max: 0 } : diff(shots[0], shots.find((_, k) => hashes[k] !== hashes[0]));
    result.probes.push({ index, file, hash: hashes[0], hashes, same, diffPixels: d.pixels, maxDiff: d.max, thumb: writeThumb(shots[0], index) });
  }
}

// 看得见的字：字的框（不是元素的框）、字号、是否被外框切掉、是否在画布外；透明度太低的不算
const MEASURE = `(() => {
  const found = [];
  const range = document.createRange();
  for (const el of document.querySelectorAll("body *")) {
    if (!(el instanceof HTMLElement) && !(el instanceof SVGElement)) continue;
    const nodes = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim());
    if (!nodes.length) continue;
    let opacity = 1, shown = true;
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === "none" || cs.visibility === "hidden") { shown = false; break; }
      opacity *= Number(cs.opacity);
    }
    if (!shown || opacity < 0.5) continue;
    let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
    for (const n of nodes) {
      range.selectNodeContents(n);
      for (const q of range.getClientRects()) {
        if (q.width < 1 || q.height < 1) continue;
        l = Math.min(l, q.left); t = Math.min(t, q.top); r = Math.max(r, q.right); b = Math.max(b, q.bottom);
      }
    }
    if (l === Infinity) continue;
    let cut = false;
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      if (getComputedStyle(n).overflow === "visible") continue;
      const c = n.getBoundingClientRect();
      if (l < c.left - 2 || t < c.top - 2 || r > c.right + 2 || b > c.bottom + 2) cut = true;
    }
    const cs = getComputedStyle(el);
    // 缩放过的字按实际显示的大小算；SVG 里的字按字的高度估
    const scale = el instanceof HTMLElement && el.offsetHeight ? el.getBoundingClientRect().height / el.offsetHeight : 1;
    const size = el instanceof SVGElement ? (b - t) * 0.82 : parseFloat(cs.fontSize) * scale;
    found.push({ text: el.textContent.trim().replace(/\\s+/g, " ").slice(0, 60), rect: [l, t, r, b].map(Math.round), size: Math.round(size * 10) / 10, cut, caption: Boolean(el.closest("[data-motion-caption]")) });
  }
  return found;
})()`;

/** 两张小图平均差多少（0–1）、明显变了的像素占多少 */
function change(a, b) {
  if (!a || !b || a.length !== b.length) return { mean: 1, share: 1 };
  let sum = 0, moved = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d = (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / 3;
    sum += d;
    if (d > 10) moved += 1;
  }
  const n = a.length / 4;
  return { mean: sum / n / 255, share: moved / n };
}

/**
 * 字以外画了多少东西：缩小的画面上，边缘（相邻像素灰度差右 + 下超过 16）和面积（和底色差 24 级以上）取大的，字的方框不算。
 * 和 src/core/motion/picture.ts 的 contentShare 同一套算法，改这里要一起改。
 */
function contentShare(bitmap, w, h, rects, scale) {
  const g = new Float32Array(w * h);
  for (let i = 0; i < g.length; i++) g[i] = (bitmap[i * 4] + bitmap[i * 4 + 1] + bitmap[i * 4 + 2]) / 3;
  const skip = new Uint8Array(w * h);
  for (const [l, t, r, b] of rects) {
    const x0 = Math.max(0, Math.floor(l * scale) - 1), x1 = Math.min(w - 1, Math.ceil(r * scale) + 1);
    const y0 = Math.max(0, Math.floor(t * scale) - 1), y1 = Math.min(h - 1, Math.ceil(b * scale) + 1);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) skip[y * w + x] = 1;
  }
  let edges = 0, counted = 0;
  const rest = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (skip[i]) continue;
    rest.push(g[i]);
    if (x === w - 1 || y === h - 1) continue;
    counted++;
    if (Math.abs(g[i] - g[i + 1]) + Math.abs(g[i] - g[i + w]) > 16) edges++;
  }
  if (!counted || !rest.length) return 0;
  const bg = Float32Array.from(rest).sort()[rest.length >> 1];
  let area = 0;
  for (const v of rest) if (Math.abs(v - bg) > 24) area++;
  return Math.max(edges / counted, area / rest.length);
}

/** 画面里「有东西」的像素：和这一帧的底色（灰度中位数）差 12 级以上 */
function contentMask(gray) {
  const sorted = Float32Array.from(gray).sort();
  const med = sorted[sorted.length >> 1];
  return gray.map((v) => (Math.abs(v - med) > 12 ? 1 : 0));
}

function grayOf(bitmap) {
  const g = new Float32Array(bitmap.length / 4);
  for (let i = 0; i < g.length; i++) g[i] = (bitmap[i * 4] + bitmap[i * 4 + 1] + bitmap[i * 4 + 2]) / 3;
  return g;
}

/** 和上一个新画面比：两帧有东西的地方合起来，一半以上变了（差 10 级以上）就算新画面；画面几乎是空的不算 */
function isNovel(a, b) {
  const ga = grayOf(a), gb = grayOf(b);
  const ma = contentMask(ga), mb = contentMask(gb);
  let union = 0, moved = 0;
  for (let i = 0; i < ga.length; i++) {
    if (!(ma[i] || mb[i])) continue;
    union += 1;
    if (Math.abs(ga[i] - gb[i]) > 10) moved += 1;
  }
  return union >= 0.01 * ga.length && moved / union >= 0.5;
}

/** 藏起所有字形（填色、描边、投影、SVG 字），底板、色块照旧：和照常的那张一比，不一样的像素就是字 */
const HIDE_GLYPHS = `(() => { const s = document.createElement("style"); s.id = "__motion_hide_glyphs"; s.textContent = "*, *::before, *::after { color: transparent !important; -webkit-text-fill-color: transparent !important; -webkit-text-stroke-color: transparent !important; text-shadow: none !important; text-decoration-color: transparent !important; caret-color: transparent !important } svg text, svg tspan, svg textPath { fill: transparent !important; stroke: transparent !important }"; document.head.appendChild(s); return true; })()`;
const SHOW_GLYPHS = `(() => { const s = document.getElementById("__motion_hide_glyphs"); if (s) s.remove(); return true; })()`;

/** RGBA（nativeImage 给的是 BGRA） */
function rgba(bitmap) {
  const out = Buffer.from(bitmap);
  for (let i = 0; i < out.length; i += 4) { const b = out[i]; out[i] = out[i + 2]; out[i + 2] = b; }
  return out;
}

/** 每段字附近那一块（四周多 8 像素），照常的和藏了字的连在一起存成一个文件 */
async function legibleCrops(page, t, k, index, img, texts) {
  const own = texts.map((x, i) => [x, i]).filter(([x]) => !x.caption);
  if (!own.length) return;
  await page.exec(HIDE_GLYPHS, "藏起字形");
  await page.exec(`window.__motionFrame(${t.toFixed(6)}, ${(k ^ 0x8000) & 0xffff})`, `藏字后 ${t}s`);
  const hidden = await captureVerified(page.win, (k ^ 0x8000) & 0xffff);
  await page.exec(SHOW_GLYPHS, "放回字形");
  for (const [x, i] of own) {
    const [l, top, r, b] = x.rect;
    const x0 = Math.max(0, Math.floor(l) - 8), y0 = Math.max(0, Math.floor(top) - 8);
    const x1 = Math.min(job.width, Math.ceil(r) + 8), y1 = Math.min(job.height, Math.ceil(b) + 8);
    if (x1 - x0 < 2 || y1 - y0 < 2) continue;
    const box = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    const file = path.join(job.outDir, `legible${pad(index)}-${i}.rgba`);
    fs.writeFileSync(file, Buffer.concat([rgba(img.crop(box).toBitmap()), rgba(hidden.crop(box).toBitmap())]));
    x.legible = { file, width: box.width, height: box.height };
  }
}

async function measure(result) {
  const page = await openPage(result.errors);
  // 字幕层不算画面：只有字幕在变、画面停住，也是空转
  if (job.hideCaptions) await page.exec(`document.head.insertAdjacentHTML("beforeend", "<style>[data-motion-caption]{display:none!important}</style>"); true`, "隐藏字幕");
  result.measure = [];
  let prev = null;
  // 和 2 秒前比：构图有没有换（只在同一张图上加东西时，这个数一直很小）
  const history = [];
  const back = Math.max(1, Math.round(2 / Math.max(0.05, (job.times[1] ?? 0.25) - (job.times[0] ?? 0))));
  const phone = new Set((job.phone && job.phone.at || []).map((t) => Math.round(t * job.fps)));
  const legible = new Set((job.legible || []).map((t) => Math.round(t * job.fps)));
  // 信息增量（画面那一半）：从上一次「新画面」起算，画面里有东西的地方一半以上变了，就是又给了一个新东西
  let lastNew = null;
  for (const [k, t] of job.times.entries()) {
    const index = Math.round(t * job.fps);
    await page.exec(`window.__motionFrame(${t.toFixed(6)}, ${k & 0xffff})`, `测量 ${t}s`);
    const texts = await page.exec(MEASURE, `测量 ${t}s`);
    const img = await captureVerified(page.win, k & 0xffff, { fresh: k === 0, darkBg: page.darkBg });
    const smallH = Math.round((96 * job.height) / job.width);
    const small = img.resize({ width: 96, height: smallH, quality: "good" }).toBitmap();
    const content = Math.round(contentShare(small, 96, smallH, texts.map((x) => x.rect), 96 / job.width) * 10000) / 10000;
    const c = change(prev, small);
    prev = small;
    history.push(small);
    const c2 = history.length > back ? change(history[history.length - 1 - back], small) : null;
    const novel = lastNew === null || isNovel(lastNew, small);
    if (novel) lastNew = small;
    const entry = { t, texts, content, change: k === 0 ? 0 : Math.round(c.mean * 10000) / 10000, moved: k === 0 ? 0 : Math.round(c.share * 10000) / 10000, ...(c2 ? { moved2: Math.round(c2.share * 10000) / 10000 } : {}), novel };
    if (legible.has(index)) await legibleCrops(page, t, k, index, img, texts);
    if (phone.has(index)) {
      const w = job.phone.width || 360;
      const file = path.join(job.outDir, `phone${pad(index)}.png`);
      fs.writeFileSync(file, img.resize({ width: w, height: Math.round((w * job.height) / job.width), quality: "best" }).toPNG());
      entry.phone = file;
    }
    result.measure.push(entry);
    process.stdout.write(`measure=${k + 1}/${job.times.length}\n`);
  }
  // 页面自己报的音效事件（window.soundEvents：数组，或 (秒数) => 数组），和画面用同一套公式算出来
  const end = job.times.length ? job.times[job.times.length - 1] : 0;
  result.events = await page.exec(`(() => { try { let e = window.soundEvents; if (typeof e === "function") e = e(${end.toFixed(6)}); if (!Array.isArray(e)) return null; return e.slice(0, 600).map((x) => ({ at: Number(x && x.at), sound: String((x && x.sound) || ""), event: String((x && x.event) || "").slice(0, 80) })).filter((x) => Number.isFinite(x.at)); } catch (err) { return { error: String(err && err.message || err) }; } })()`, "读音效事件");
  page.win.destroy();
}

/** 离线渲染 Tone.js 程序 → WAV（48 kHz，立体声，16 位） */
async function audio() {
  const page = path.join(path.dirname(job.out), `audio-${process.pid}.html`);
  fs.writeFileSync(page, `<!doctype html><html><head><meta charset="utf-8"><script>(() => { let a = 20261110; Math.random = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();</script><script src="aicut://motion/vendor/tone.js"></script></head><body><script>
window.__render = async (code, seconds) => {
  try {
    const program = new Function("Tone", \`"use strict"; return (async () => {\\n\${code}\\n})();\`);
    const buf = await Tone.Offline(async () => { await program(Tone); }, seconds, 2, 48000);
    const b = buf.get();
    const ch = [b.getChannelData(0), b.getChannelData(1)];
    const frames = ch[0].length;
    const out = new DataView(new ArrayBuffer(44 + frames * 4));
    const text = (at, s) => { for (let i = 0; i < s.length; i++) out.setUint8(at + i, s.charCodeAt(i)); };
    text(0, "RIFF"); out.setUint32(4, 36 + frames * 4, true); text(8, "WAVE"); text(12, "fmt "); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 2, true);
    out.setUint32(24, 48000, true); out.setUint32(28, 48000 * 4, true); out.setUint16(32, 4, true); out.setUint16(34, 16, true); text(36, "data"); out.setUint32(40, frames * 4, true);
    let at = 44, peak = 0;
    for (let i = 0; i < frames; i++) for (let c = 0; c < 2; c++) { const v = Math.max(-1, Math.min(1, ch[c][i])); peak = Math.max(peak, Math.abs(v)); out.setInt16(at, v < 0 ? v * 0x8000 : v * 0x7fff, true); at += 2; }
    window.__wav = new Uint8Array(out.buffer);
    return { ok: true, bytes: window.__wav.length, peak };
  } catch (e) { return { ok: false, error: String(e && (e.stack || e.message) || e) }; }
};
window.__chunk = (from, size) => { const p = window.__wav.subarray(from, from + size); let s = ""; for (let i = 0; i < p.length; i += 0x8000) s += String.fromCharCode(...p.subarray(i, i + 0x8000)); return btoa(s); };
</script></body></html>`);
  job.page = page;
  const win = offscreenWindow(320, 200);
  try {
    await within(win.loadURL("aicut://motion/page.html"), FRAME_LIMIT_MS, "打开声音页面");
    const r = await within(win.webContents.executeJavaScript(`window.__render(${JSON.stringify(job.program)}, ${Number(job.seconds)})`), 10 * 60_000, "渲染声音");
    if (!r.ok) throw new Error(`声音程序出错：${r.error}`);
    const fd = fs.openSync(job.out, "w");
    const size = 4 << 20;
    for (let from = 0; from < r.bytes; from += size) fs.writeSync(fd, Buffer.from(await win.webContents.executeJavaScript(`window.__chunk(${from}, ${size})`), "base64"));
    fs.closeSync(fd);
    process.stdout.write(`audio bytes=${r.bytes} peak=${r.peak.toFixed(3)}\n`);
  } finally {
    win.destroy();
    fs.rmSync(page, { force: true });
  }
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** 小样：每格一张截图，下面写「编号 · 秒数 · 是什么时刻」 */
async function sheet() {
  const n = job.items.length;
  const tall = job.height > job.width;
  const cols = job.cols || (tall ? Math.min(6, n) : Math.min(4, n));
  const thumbW = job.thumbW || (tall ? 300 : 420);
  const thumbH = Math.round((thumbW * job.height) / job.width);
  const gap = 16;
  const labelH = 64;
  const rows = Math.ceil(n / cols);
  const W = cols * thumbW + (cols + 1) * gap;
  const H = 70 + rows * (thumbH + labelH + gap) + gap;
  const cells = job.items.map((it, i) => `<figure><img src="aicut://motion/sheet/${i}" width="${thumbW}" height="${thumbH}"><figcaption><b>${esc(it.label)}</b>${it.note ? `<span>${esc(it.note)}</span>` : ""}</figcaption></figure>`).join("");
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;background:#16171a;color:#f2f2f2;font-family:"PingFang SC",sans-serif}
    h1{margin:0;padding:20px ${gap}px 10px;font-size:26px;font-weight:600}
    main{display:grid;grid-template-columns:repeat(${cols},${thumbW}px);gap:${gap}px;padding:0 ${gap}px ${gap}px}
    figure{margin:0}img{display:block;border-radius:6px;background:#000;outline:1px solid #333}
    figcaption{height:${labelH}px;padding-top:6px;font-size:19px;line-height:1.35;overflow:hidden}
    figcaption b{display:block;color:#ffd24a;font-weight:600}figcaption span{color:#c8c8c8}
  </style></head><body><h1>${esc(job.title || "小样")}</h1><main>${cells}</main></body></html>`;
  const page = path.join(path.dirname(job.out), "sheet.html");
  fs.writeFileSync(page, html);
  job.page = page;
  const win = offscreenWindow(W, H);
  await within(win.loadURL("aicut://motion/page.html"), FRAME_LIMIT_MS, "打开小样");
  await win.webContents.executeJavaScript("Promise.all([...document.images].map((i) => i.complete ? 1 : new Promise((r) => { i.onload = i.onerror = r; })))");
  await nextPaint(win, 1000);
  await sleep(50);
  await nextPaint(win, 1000);
  const img = await win.webContents.capturePage();
  const size = img.getSize();
  const out = size.width === W ? img : img.resize({ width: W, height: H, quality: "best" });
  fs.writeFileSync(job.out, out.toJPEG(86));
  win.destroy();
}

app.whenReady().then(async () => {
  const result = { frames: [], probes: [], errors: [] };
  try {
    await serve();
    if (job.mode === "sheet") {
      await sheet();
      app.exit(0);
      return;
    }
    if (job.mode === "audio") {
      await audio();
      app.exit(0);
      return;
    }
    fs.mkdirSync(job.outDir, { recursive: true });
    if (job.mode === "probe") await probe(result);
    else if (job.mode === "measure") await measure(result);
    else await renderFrames(result);
    if (unpaintedStats.waited || unpaintedStats.kept || unpaintedStats.redone) {
      const { left, ...rest } = unpaintedStats;
      result.unpainted = left.length ? { ...rest, left } : rest;
    }
    fs.writeFileSync(path.join(job.outDir, "result.json"), JSON.stringify(result));
    app.exit(0);
  } catch (e) {
    process.stderr.write(String((e && e.stack) || e));
    try { if (job.outDir) fs.writeFileSync(path.join(job.outDir, "result.json"), JSON.stringify({ ...result, fatal: String((e && e.message) || e) })); } catch (_) {}
    app.exit(1);
  }
});
