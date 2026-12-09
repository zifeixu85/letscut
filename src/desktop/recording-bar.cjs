// 录屏台's floating bar window (private/workbenches/record/web/Bar.tsx at ?wb=record&view=bar). Electron is passed in,
// so tests/recording-bar.test.ts runs it with stand-in windows.
//
// While it is open the app's own windows step aside (hidden, then shown again) and a small transparent window sits at
// the bottom of the screen the pointer is on, above everything, on every Space. Content protection keeps the bar out
// of any screen capture (the recorder also leaves this app out by bundle id). The page asks for the size it needs
// (fit): the window's bottom centre stays put and it grows upward, so the rest of the desktop stays clickable.
// Whatever ends the bar — closed, the page failing to load, the page's process gone — brings the windows back.

/** a main-frame load that failed for real: not a navigation we stopped ourselves (ERR_ABORTED) */
const ABORTED = -3;

function createRecordingBar({ BrowserWindow, screen, preload, url, log = console.error }) {
  let bar = null;
  let steppedAside = [];
  const alive = () => (bar && !bar.isDestroyed() ? bar : null);

  function comeBack() {
    const back = steppedAside.filter((w) => !w.isDestroyed());
    steppedAside = [];
    for (const w of back) w.show();
    back[0]?.focus();
  }
  function end(why) {
    log(`recording bar closed: ${why}`);
    const w = alive();
    if (w) w.close();
    else { bar = null; comeBack(); }
  }

  function open() {
    const open = alive();
    if (open) { open.show(); open.focus(); return; }
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const width = 760, height = 72;
    const w = new BrowserWindow({
      width, height,
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + area.height - height - 16),
      frame: false, transparent: true, hasShadow: false, resizable: false, movable: true,
      minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true,
      alwaysOnTop: true, show: false, backgroundColor: "#00000000",
      webPreferences: { contextIsolation: true, sandbox: true, preload },
    });
    bar = w;
    w.setAlwaysOnTop(true, "floating");
    w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    w.setContentProtection(true);
    w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    w.webContents.on("will-navigate", (e) => e.preventDefault());
    w.webContents.on("did-fail-load", (_e, code, desc, _url, isMainFrame) => {
      if (isMainFrame && code !== ABORTED) end(`load failed ${code} ${desc}`);
    });
    w.webContents.on("render-process-gone", (_e, details) => end(`page gone (${details?.reason ?? "unknown"})`));
    w.once("ready-to-show", () => alive()?.show());
    w.on("closed", () => { if (bar === w) bar = null; comeBack(); });
    steppedAside = BrowserWindow.getAllWindows().filter((x) => x !== w && x.isVisible());
    for (const x of steppedAside) x.hide();
    void w.loadURL(url);
  }

  function close() { alive()?.close(); }

  function fit(size) {
    const w = alive();
    if (!w) return;
    const area = screen.getDisplayMatching(w.getBounds()).workArea;
    const b = w.getBounds();
    const width = Math.max(200, Math.min(Math.round(Number(size?.width) || b.width), area.width));
    const height = Math.max(48, Math.min(Math.round(Number(size?.height) || b.height), area.height));
    const centre = b.x + b.width / 2;
    const bottom = b.y + b.height;
    w.setBounds({ x: Math.round(centre - width / 2), y: Math.max(area.y, bottom - height), width, height });
  }

  /**
   * The Dock icon was clicked. The bar still there: bring it to the front (the windows stay aside while recording).
   * The bar gone but windows still hidden: bring them back. Returns whether it did something.
   */
  function activate() {
    const w = alive();
    if (w) { w.show(); w.focus(); return true; }
    bar = null;
    const hidden = BrowserWindow.getAllWindows().filter((x) => !x.isVisible());
    if (!hidden.length && !steppedAside.length) return false;
    for (const x of hidden) if (!steppedAside.includes(x)) steppedAside.push(x);
    comeBack();
    return true;
  }

  return { open, close, fit, activate, window: alive };
}

module.exports = { createRecordingBar };
