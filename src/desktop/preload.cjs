// Gives the editor the real path of files dragged into the window (web pages only see a File object),
// so imports use the original file in place instead of searching for it or copying it.
// Also hands the editor this window's secret: only the window may confirm spending (src/server/window-gate.ts),
// and opens / closes 录屏台's floating recording bar (main.cjs, recordingBar).
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("aicutDesktop", {
  pathForFile: (file) => {
    try { return webUtils.getPathForFile(file) || ""; } catch { return ""; }
  },
  windowSecret: () => ipcRenderer.invoke("aicut:window-secret"),
  claimExternalFollow: (rev) => ipcRenderer.invoke("aicut:claim-external-follow", rev),
  // 录屏台's floating bar: "open" (the big windows step aside), "close" (they come back), "fit" {width, height}
  recordingBar: (cmd, size) => ipcRenderer.invoke("aicut:recording-bar", cmd, size),
});
