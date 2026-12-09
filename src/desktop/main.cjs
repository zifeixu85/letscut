// Desktop shell: starts (or reuses) the local server and shows the editor.
// All product logic lives in the server + web editor, so the same UI also works inside Codex.
// `--render-graphic <job.json>` runs the offscreen motion-graphic renderer instead (no window, no dock icon).
if (process.argv.includes("--render-graphic")) {
  require("./render-graphic.cjs");
  return;
}
// `--render-motion <job.json>`: the code-animation renderer (src/server/motion/render-motion.cjs)
if (process.argv.includes("--render-motion")) {
  require("../server/motion/render-motion.cjs");
  return;
}
// `--render-page <job.json>`: records a web page on a virtual clock (src/server/recording/render-page.cjs)
if (process.argv.includes("--render-page")) {
  require("../server/recording/render-page.cjs");
  return;
}
const { app, BrowserWindow, shell, Menu, ipcMain, dialog, screen } = require("electron");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const path = require("node:path");
const { createRecordingBar } = require("./recording-bar.cjs");
const { createExternalFollowClaims } = require("./external-follow.cjs");

const PORT = Number(process.env.AICUT_PORT || 4719);
const BASE = `http://127.0.0.1:${PORT}`;
const externalFollow = createExternalFollowClaims(BASE);

/**
 * One app per server: opening the app again brings the open one to the front instead of starting a
 * second app that would fight the first over the server (ensureServer replaces a server it did not start). The lock
 * is Electron's, on the app's user-data folder; an app on another port (a dev session's own) gets a folder, and so a
 * lock, of its own. The renderers above (--render-graphic, --render-motion) never take it.
 */
if (PORT !== 4719) app.setPath("userData", path.join(app.getPath("appData"), `${app.getName()}-${PORT}`));
if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;
}
app.on("second-instance", () => {
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) { void createWindow().catch((e) => console.error(e)); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});
const ROOT = path.resolve(__dirname, "../..");
let server = null;
/** set when the app starts quitting (before-quit below): from then on no server is started or replaced */
let quitting = false;
/**
 * This launch's window secret: handed to the server this app starts (stdin) and to its own editor pages (IPC),
 * never over HTTP or the environment, so only this window can confirm spending — not the AI's shell, which can
 * reach the local API (src/server/window-gate.ts).
 */
const WINDOW_SECRET = randomBytes(32).toString("hex");

/** The running server's health info, or null when there is none. */
async function healthInfo() {
  try {
    const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(1200) });
    const body = await r.json();
    return body.app === "ai-cut" ? body : null;
  } catch {
    return null;
  }
}
const health = async () => Boolean(await healthInfo());

/**
 * Only a server this app started holds its window secret, so any other one (an older build, or one the Codex
 * plugin started) is stopped and replaced; one that is busy exporting is left alone and tried again later.
 */
async function stopForeignServer(info) {
  if (!info.pid || info.busy) return false;
  try { process.kill(info.pid, "SIGTERM"); } catch { return false; }
  for (let i = 0; i < 40 && (await health()); i++) await new Promise((r) => setTimeout(r, 150));
  return !(await health());
}

async function ensureServer() {
  if (quitting) return;
  // packaged: run the bundled server on this app's own runtime; dev: run the TypeScript sources
  const bundled = path.join(__dirname, "../../dist/app/server.mjs");
  const useBundle = app.isPackaged || require("node:fs").existsSync(bundled) && process.env.AICUT_DEV !== "1";
  const running = await healthInfo();
  // tsx runs the dev server in a child process, so there only "ours is still alive" can be checked
  const ours = server && server.exitCode === null && (running?.pid === server.pid || !useBundle);
  if (running && (ours || !(await stopForeignServer(running)))) return;
  // the app may have started quitting while this looked (Windows sets it, before-quit below): nothing more is started
  if (quitting) return;
  const env = { ...process.env, AICUT_WINDOW_SECRET_STDIN: "1", ...(useBundle ? { ELECTRON_RUN_AS_NODE: "1" } : {}) };
  const stdio = ["pipe", "inherit", "inherit"];
  server = useBundle
    ? spawn(process.execPath, [bundled], { cwd: path.dirname(bundled), env, stdio })
    : process.platform === "win32"
      // node_modules/.bin/tsx is a .cmd shim on Windows: its CLI script, run by this app's own runtime as Node
      ? spawn(process.execPath, [path.join(ROOT, "node_modules/tsx/dist/cli.mjs"), path.join(ROOT, "src/server/index.ts")], { cwd: ROOT, env: { ...env, ELECTRON_RUN_AS_NODE: "1" }, stdio })
      : spawn(path.join(ROOT, "node_modules/.bin/tsx"), [path.join(ROOT, "src/server/index.ts")], { cwd: ROOT, env, stdio });
  server.stdin.end(`${WINDOW_SECRET}\n`);
  for (let i = 0; i < 80; i++) {
    await new Promise((r) => setTimeout(r, 200));
    // quitting: before-quit stops the one just started; not a failed start
    if (quitting) return;
    if (await health()) return;
  }
  throw new Error(`${app.name}本地服务启动失败`);
}

const HOME = `${BASE}/?shell=desktop`;

/** Editor URLs always carry the desktop flag (traffic-light spacing, drag regions). */
function desktopUrl(url) {
  const u = new URL(url);
  u.searchParams.set("shell", "desktop");
  return u.toString();
}

/**
 * One window per piece of work: each window is its own editor (project, chat, playback) on the shared local
 * server, so several videos can be edited side by side. New windows cascade from the focused one.
 */
async function createWindow(url = HOME) {
  await ensureServer();
  if (quitting) return; // Windows: quit while the server was being started
  const from = BrowserWindow.getFocusedWindow();
  const at = from && !from.isFullScreen() ? from.getPosition() : null;
  const win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1100,
    minHeight: 680,
    ...(at ? { x: at[0] + 28, y: at[1] + 28 } : {}),
    // the product name (src/core/product.ts), as electron-builder writes it into package.json
    title: app.name,
    icon: path.join(ROOT, "resources/icon/icon-1024.png"),
    backgroundColor: "#141210",
    // macOS: the traffic lights inside the page's top bar. Windows: the system's own buttons drawn over its right end
    ...(process.platform === "win32"
      ? { titleBarStyle: "hidden", titleBarOverlay: { color: "#141210", symbolColor: "#d8d2c8", height: 40 } }
      : { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 14, y: 16 } }),
    webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(__dirname, "preload.cjs") },
  });
  externalFollow.track(win);
  // links to the editor (window.open / "在新窗口打开") become new app windows; anything else opens in the browser
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith(BASE)) void createWindow(desktopUrl(target));
    else shell.openExternal(target);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, target) => {
    if (!target.startsWith(BASE)) { e.preventDefault(); shell.openExternal(target); }
  });
  // a crashed editor page would leave the window blank (dark); reload it instead
  win.webContents.on("render-process-gone", (_e, details) => {
    console.error("editor page gone:", details.reason);
    if (details.reason !== "clean-exit") setTimeout(() => { if (!win.isDestroyed()) win.webContents.reload(); }, 400); // same project
  });
  win.on("unresponsive", () => console.error("editor window unresponsive"));
  await win.loadURL(desktopUrl(url));
  return win;
}

const newWindow = () => void createWindow().catch((e) => console.error(e));

/** Send an app command (open settings, shortcuts…) to the window in front. */
const command = (name) => () => {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  win?.webContents.executeJavaScript(`dispatchEvent(new CustomEvent("aicut:command", { detail: ${JSON.stringify(name)} }))`).catch(() => {});
};

Menu.setApplicationMenu(Menu.buildFromTemplate([
  { label: app.name, submenu: [
    { role: "about", label: `关于 ${app.name}` },
    { type: "separator" },
    { label: "设置…", accelerator: "CmdOrCtrl+,", click: command("settings") },
    { type: "separator" },
    { role: "services", label: "服务" },
    { type: "separator" },
    { role: "hide", label: `隐藏 ${app.name}` },
    { role: "hideOthers", label: "隐藏其他" },
    { role: "unhide", label: "全部显示" },
    { type: "separator" },
    { role: "quit", label: `退出 ${app.name}` },
  ] },
  { label: "文件", submenu: [{ label: "新建窗口", accelerator: "CmdOrCtrl+N", click: newWindow }, { type: "separator" }, { role: "close", label: "关闭窗口" }] },
  { role: "editMenu" },
  { label: "视图", submenu: [{ role: "reload", label: "重新加载" }, { role: "toggleDevTools", label: "开发者工具" }, { type: "separator" }, { role: "togglefullscreen", label: "全屏" }] },
  { role: "windowMenu" },
  { role: "help", label: "帮助", submenu: [{ label: "键盘快捷键", accelerator: "CmdOrCtrl+/", click: command("shortcuts") }] },
]));

/**
 * Windows, Linux: confirmations the server cannot show itself (macOS has osascript; src/server/skills/confirm.ts) —
 * switching a Skill on, letting its scripts run — when the request did not come from an editor window, e.g. the AI's
 * shell in 开放. Long-polls the server through the window door, asks in a native dialog, sends the answer back. With
 * no app polling, the server answers no. macOS keeps its own dialog, so this runs only elsewhere.
 */
async function confirmLoop() {
  const headers = { "x-aicut-window": WINDOW_SECRET, "x-aicut-client": "1" };
  for (;;) {
    try {
      const r = await fetch(`${BASE}/api/skills/confirm/next`, { headers, signal: AbortSignal.timeout(40_000) });
      if (!r.ok) throw new Error(`confirm poll ${r.status}`);
      const { request } = await r.json();
      if (!request) continue;
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      // closed after two minutes like the macOS dialog (counts as 取消); the server stops waiting then too
      const options = { type: "warning", title: app.name, message: request.message, buttons: ["取消", request.button], defaultId: 1, cancelId: 0, noLink: true, signal: AbortSignal.timeout(120_000) };
      const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
      await fetch(`${BASE}/api/skills/confirm/${encodeURIComponent(request.id)}`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ confirmed: response === 1 }) });
    } catch (e) {
      // the server is starting, restarting or not ours yet (ensureServer replaces it): the questions wait, ask again soon
      console.error("confirm poll:", e instanceof Error ? e.message : e);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

/** the sender is one of our own pages: the top frame, on the local server */
function fromOwnPage(e) {
  const frame = e.senderFrame;
  return Boolean(frame && frame === e.sender.mainFrame && frame.url.startsWith(`${BASE}/`));
}

// the window secret goes only to our own editor pages
ipcMain.handle("aicut:window-secret", (e) => (fromOwnPage(e) ? WINDOW_SECRET : null));
ipcMain.handle("aicut:claim-external-follow", (e, rev) => (
  fromOwnPage(e) && externalFollow.claim(BrowserWindow.fromWebContents(e.sender), rev)
));

// 录屏台's floating bar window (src/desktop/recording-bar.cjs): the app's windows step aside while it is open and come
// back when it closes, fails to load or its page is gone
const recordingBar = createRecordingBar({ BrowserWindow, screen, preload: path.join(__dirname, "preload.cjs"), url: desktopUrl(`${BASE}/?wb=record&view=bar`) });
// only our own pages (the top frame, on the local server) may open or move the bar
ipcMain.handle("aicut:recording-bar", (e, cmd, size) => {
  if (!fromOwnPage(e)) return;
  if (cmd === "open") recordingBar.open();
  else if (cmd === "close") recordingBar.close();
  else if (cmd === "fit" && e.sender === recordingBar.window()?.webContents) recordingBar.fit(size);
});

app.whenReady().then(() => {
  app.dock?.setMenu(Menu.buildFromTemplate([{ label: "新建窗口", click: newWindow }]));
  // keep the editor on our own server: one the Codex plugin starts in a gap is replaced once it is idle
  setInterval(() => { if (!quitting && BrowserWindow.getAllWindows().length) void ensureServer().catch((e) => console.error(e)); }, 20_000);
  if (process.platform !== "darwin") void confirmLoop();
  // LGPL: say which FFmpeg ships and where its licences and source are (Resources/licenses/ffmpeg)
  app.setAboutPanelOptions({
    credits: "本应用包含 FFmpeg 7.1.1（LGPL 2.1 或更新版本，未修改源码：ffmpeg.org/releases/ffmpeg-7.1.1.tar.xz）及 libvpx、opus、lame、libass、freetype、fribidi、harfbuzz。各自的许可证和编译说明在应用包的 Contents/Resources/licenses/ffmpeg。",
  });
  return createWindow();
}).catch((e) => {
  console.error(e);
  app.quit();
});
app.on("window-all-closed", () => app.quit());
/**
 * Quitting stops the server this app started. macOS: SIGTERM, and the server's own shutdown runs (base/shutdown.ts).
 * Windows has no SIGTERM: a kill ends the server at once, its tasks are not stopped, its children go on and its data
 * lock stays. So there the app asks the server to stop through the window door, gives it the time a SIGTERM gets
 * (three times the 5 s grace at most), and only then ends it.
 */
app.on("before-quit", (e) => {
  // Windows: a server still being started (ensureServer above) is not started after all
  if (!server) { if (process.platform === "win32") quitting = true; return; }
  if (process.platform !== "win32") { server.kill("SIGTERM"); return; }
  if (quitting || server.exitCode !== null) return;
  quitting = true;
  e.preventDefault();
  const gone = new Promise((r) => { server.once("exit", r); setTimeout(r, 15_000); });
  fetch(`${BASE}/api/shutdown`, { method: "POST", headers: { "x-aicut-window": WINDOW_SECRET, "x-aicut-client": "1" }, signal: AbortSignal.timeout(3000) })
    .catch(() => server.kill())
    .then(() => gone)
    .finally(() => { if (server.exitCode === null) server.kill(); app.quit(); });
});
// the Dock icon: the recording bar (or the windows it hid, when it is gone) first, then a new window when there is none
app.on("activate", () => { if (!recordingBar.activate() && BrowserWindow.getAllWindows().length === 0) void createWindow(); });
