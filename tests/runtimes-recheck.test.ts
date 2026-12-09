import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Runtime } from "../src/web/lib/api.ts";

// the server's answers, one per ask (the last one repeats)
const answers = vi.hoisted(() => ({ list: [] as Array<Runtime[] | Error>, asked: 0, retries: [] as boolean[], hold: null as Promise<void> | null }));
vi.mock("../src/web/lib/api.ts", () => ({
  api: {
    runtimes: async (retry?: boolean) => {
      const a = answers.list[Math.min(answers.asked, answers.list.length - 1)]!;
      answers.asked += 1;
      answers.retries.push(Boolean(retry));
      // a plain check held back: it answers after a later ask
      if (!retry && answers.hold) await answers.hold;
      if (a instanceof Error) throw a;
      return a;
    },
  },
}));

const claude = (loggedIn: boolean): Runtime[] => [
  { id: "codex", name: "Codex", installed: true, loggedIn: true },
  { id: "claude", name: "Claude Code", installed: true, loggedIn, ...(loggedIn ? {} : { detail: "未登录" }) },
];

/** The page's window and document, as far as the store listens to them. */
function page() {
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
  return { win, doc, show: (v: DocumentVisibilityState) => { doc.visibilityState = v; doc.dispatchEvent(new Event("visibilitychange")); } };
}

type Store = typeof import("../src/web/lib/runtimes.ts");
let rt: Store;
let stop: (() => void) | undefined;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  answers.list = [];
  answers.asked = 0;
  answers.retries = [];
  answers.hold = null;
  rt = await import("../src/web/lib/runtimes.ts");
});
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.useRealTimers();
});

const usableNow = (id: "codex" | "claude") => rt.usable(rt.runtimesNow().list, id);

describe("the local AIs' status on the page follows a login made elsewhere", () => {
  it("coming back to the window after logging in in a terminal: checked again, the AI can be used", async () => {
    answers.list = [claude(false), claude(true)];
    await rt.checkRuntimes();
    expect(usableNow("claude")).toBe(false);
    const p = page();
    stop = rt.followRuntimes(() => null, p);
    await vi.advanceTimersByTimeAsync(rt.FOCUS_GAP_MS);
    p.win.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(usableNow("claude")).toBe(true);
  });

  it("a focus right after a check does not ask again", async () => {
    answers.list = [claude(true)];
    await rt.checkRuntimes();
    const p = page();
    stop = rt.followRuntimes(() => null, p);
    p.win.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(answers.asked).toBe(1);
  });

  it("while the chosen AI cannot be used it looks every few seconds, less often after a while, and stops once it can", async () => {
    answers.list = [claude(false)];
    await rt.checkRuntimes();
    const p = page();
    stop = rt.followRuntimes(() => "claude", p);
    await vi.advanceTimersByTimeAsync(rt.POLL_MS);
    expect(answers.asked).toBe(2);
    await vi.advanceTimersByTimeAsync(rt.POLL_MS);
    expect(answers.asked).toBe(3);
    // after a couple of minutes without a change: every half minute
    await vi.advanceTimersByTimeAsync(rt.POLL_SLOW_AFTER_MS);
    const slow = answers.asked;
    await vi.advanceTimersByTimeAsync(rt.POLL_MS * 2);
    expect(answers.asked).toBe(slow);
    await vi.advanceTimersByTimeAsync(rt.POLL_SLOW_MS);
    expect(answers.asked).toBe(slow + 1);
    // logged in: the next look finds it, and no more asks follow
    answers.list = [claude(true)];
    answers.asked = 0;
    await vi.advanceTimersByTimeAsync(rt.POLL_SLOW_MS);
    expect(usableNow("claude")).toBe(true);
    const after = answers.asked;
    await vi.advanceTimersByTimeAsync(rt.POLL_SLOW_MS * 3);
    expect(answers.asked).toBe(after);
  });

  it("the AI that can be used is not polled, nor is anything while the window is hidden; showing it checks", async () => {
    answers.list = [claude(false)];
    await rt.checkRuntimes();
    const p = page();
    stop = rt.followRuntimes(() => "codex", p);
    await vi.advanceTimersByTimeAsync(rt.POLL_MS * 3);
    expect(answers.asked).toBe(1);
    stop();
    stop = rt.followRuntimes(() => "claude", p);
    p.show("hidden");
    await vi.advanceTimersByTimeAsync(rt.POLL_MS * 3);
    expect(answers.asked).toBe(1);
    answers.list = [claude(true)];
    p.show("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(answers.asked).toBe(2);
    expect(usableNow("claude")).toBe(true);
  });

  it("asks made while one runs share it; a failed ask keeps what was known", async () => {
    answers.list = [claude(true)];
    const [a, b] = await Promise.all([rt.checkRuntimes(), rt.checkRuntimes()]);
    expect(a).toBe(b);
    expect(answers.asked).toBe(1);
    answers.list = [new Error("offline")];
    await rt.checkRuntimes();
    expect(usableNow("claude")).toBe(true);
  });

  it("the first ask failing leaves an empty list (nothing can be used), not a page stuck on 「检测中」", async () => {
    answers.list = [new Error("offline")];
    await rt.checkRuntimes();
    expect(rt.runtimesNow().list).toEqual([]);
  });
});

describe("「重新检测」", () => {
  it("asks the server to forget a login the last turn found dead; the page's own checks do not", async () => {
    answers.list = [claude(true)];
    await rt.checkRuntimes();
    await rt.checkRuntimes({ retry: true });
    expect(answers.retries).toEqual([false, true]);
  });

  it("does not ride on a plain check already running, and that check's older answer, coming later, does not undo it", async () => {
    let release!: () => void;
    answers.hold = new Promise<void>((r) => { release = r; });
    answers.list = [claude(false), claude(true)];
    const plain = rt.checkRuntimes();
    const retried = await rt.checkRuntimes({ retry: true });
    expect(rt.usable(retried, "claude")).toBe(true);
    release();
    await plain;
    expect(usableNow("claude")).toBe(true);
  });
});

describe("whether the chat sends now", () => {
  const base = { readOnly: false, attaching: false, empty: false, running: false, ready: true };
  it("the button and Enter follow the same rule: an AI that cannot be used sends nothing", async () => {
    const { sendBlock } = await import("../src/web/panels/chat-send.ts");
    expect(sendBlock(base)).toBeNull();
    expect(sendBlock({ ...base, ready: false })).toBe("unavailable");
    // while a turn runs the message queues, as before
    expect(sendBlock({ ...base, ready: false, running: true })).toBeNull();
    expect(sendBlock({ ...base, readOnly: true, ready: false })).toBe("readOnly");
    expect(sendBlock({ ...base, attaching: true })).toBe("attaching");
    expect(sendBlock({ ...base, empty: true })).toBe("empty");
  });
});

describe("the 「还不能用」 card above the chat input", () => {
  it("says why and offers to check again", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { createElement } = await import("react");
    const { RuntimeWarn } = await import("../src/web/panels/RuntimeWarn.tsx");
    const html = renderToStaticMarkup(createElement(RuntimeWarn, { name: "Claude Code", detail: "未登录：在终端运行 claude auth login 完成登录", onRecheck: async () => [] }));
    expect(html).toContain("Claude Code 还不能用");
    expect(html).toContain("claude auth login");
    expect(html).toMatch(/<button class="btn sm">重新检测<\/button>/);
  });
});
