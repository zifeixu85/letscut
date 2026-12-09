// A small visible window whose picture changes every frame (color + frame number), for the recorder's frame test.
const { app, BrowserWindow } = require("electron");
const title = "Screen recording self-test";
app.whenReady().then(() => {
  const w = new BrowserWindow({ width: 640, height: 360, x: 40, y: 80, title, backgroundColor: "#000000" });
  w.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(`<title>${title}</title><body style="margin:0;font:120px monospace;color:#fff;display:flex;align-items:center;justify-content:center;height:100vh" id=b>0</body><script>let n=0;(function f(){n++;b.textContent=n;b.style.background='hsl('+(n*7%360)+',60%,35%)';requestAnimationFrame(f)})()</script>`));
  setTimeout(() => app.quit(), 40000);
});
