import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const base = "http://127.0.0.1:4488";
const require = createRequire(import.meta.url);

class Window extends EventEmitter {
  url = `${base}/?shell=desktop`;
  closed = false;
  webContents = { getURL: () => this.url };

  constructor(readonly id: number) { super(); }
  isDestroyed() { return this.closed; }
  close() { this.closed = true; this.emit("closed"); }
}

const { createExternalFollowClaims } = require("../src/desktop/external-follow.cjs") as {
  createExternalFollowClaims: (origin: string) => { track(win: Window): void; claim(win: Window | null, rev: number): boolean };
};

describe("desktop external follow claim", () => {
  it("ships the claim module in the desktop package", () => {
    const config = readFileSync(new URL("../electron-builder.yml", import.meta.url), "utf8");
    expect(config).toContain("  - src/desktop/external-follow.cjs\n");
  });

  it("lets only the most recently used window claim a revision once, regardless of arrival order", () => {
    const claims = createExternalFollowClaims(base);
    const older = new Window(1);
    const recent = new Window(2);
    claims.track(older);
    claims.track(recent);
    expect(claims.claim(older, 10)).toBe(false);
    older.emit("focus");
    expect(claims.claim(older, 10)).toBe(false);
    expect(claims.claim(recent, 10)).toBe(true);
    expect(claims.claim(recent, 10)).toBe(false);
    expect(claims.claim(older, 11)).toBe(true);
    expect(claims.claim(recent, 9)).toBe(false);
  });

  it("moves to the remaining window after closing and excludes untracked, foreign, host and recording pages", () => {
    const claims = createExternalFollowClaims(base);
    const first = new Window(1);
    const last = new Window(2);
    const excluded = new Window(3);
    expect(claims.claim(null, 1)).toBe(false);
    expect(claims.claim(excluded, 1)).toBe(false);
    claims.track(first);
    claims.track(last);
    claims.track(excluded);
    excluded.url = `${base}/?surface=host`;
    expect(claims.claim(excluded, 1)).toBe(false);
    expect(claims.claim(last, 1)).toBe(true);
    last.close();
    excluded.url = `${base}/?wb=record&view=bar`;
    expect(claims.claim(first, 2)).toBe(true);
    excluded.url = "https://example.invalid/";
    expect(claims.claim(first, 3)).toBe(true);
    expect(claims.claim(first, NaN)).toBe(false);
  });
});
