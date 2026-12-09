function canFollow(win, origin) {
  if (win.isDestroyed()) return false;
  const url = URL.parse(win.webContents.getURL());
  if (!url || url.origin !== origin || url.searchParams.get("surface") === "host") return false;
  return !(url.searchParams.get("wb") === "record" && url.searchParams.get("view") === "bar");
}

/** A revision has one recipient, even if focus changes between the windows' IPC calls. */
function createExternalFollowClaims(origin) {
  const windows = new Map();
  let revision = 0;
  let target = null;
  let claimed = false;

  function track(win) {
    const id = win.id;
    const markRecent = () => {
      windows.delete(id);
      windows.set(id, win);
    };
    markRecent();
    win.on("focus", markRecent);
    win.once("closed", () => windows.delete(id));
  }

  function claim(win, rev) {
    if (!win || windows.get(win.id) !== win || !canFollow(win, origin)) return false;
    if (!Number.isSafeInteger(rev) || rev <= 0 || rev < revision) return false;
    if (rev > revision) {
      revision = rev;
      target = Array.from(windows.values()).reverse().find((candidate) => canFollow(candidate, origin)) ?? null;
      claimed = false;
    }
    if (claimed || target !== win) return false;
    claimed = true;
    return true;
  }

  return { track, claim };
}

module.exports = { createExternalFollowClaims };
