import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { FORMATS_TASK } from "../src/core/visuals/formats.ts";
import { Toasts } from "../src/web/components/Toasts.tsx";
import { ExternalFollow, isFollowBusy } from "../src/web/follow/controller.ts";

vi.mock("../src/web/lib/store.ts", () => ({
  useEditor: (select: (state: { toasts: []; dismiss: () => void }) => unknown) => select({ toasts: [], dismiss: () => {} }),
}));

const message = (rev: number, projectId = "prj_target") => ({
  type: "external-follow", rev, projectId, name: "<b>片名</b>",
});

function deferredClaim() {
  let resolve!: (claimed: boolean) => void;
  const promise = new Promise<boolean>((done) => { resolve = done; });
  return { promise, resolve };
}

function setup(claim?: (rev: number) => Promise<boolean>) {
  const state = { query: new URLSearchParams(), visible: true, desktop: Boolean(claim), workbench: false, busy: false };
  const notify = vi.fn();
  const navigate = vi.fn();
  const readEnabled = vi.fn(async () => true);
  const follow = new ExternalFollow({ page: () => state, notify, navigate, claim, readEnabled });
  return { state, notify, navigate, readEnabled, follow };
}

describe("external follow eligibility", () => {
  it("uses the existing editor route from a visible idle home or editor and ignores the same project", async () => {
    const { follow, state, navigate } = setup();
    await follow.receive(message(1));
    state.query.set("project", "prj_current");
    await follow.receive(message(2));
    state.query.set("project", "prj_target");
    await follow.receive(message(3));
    expect(navigate.mock.calls).toEqual([["prj_target"], ["prj_target"]]);
  });

  it("ignores hidden browser tabs, host pages, recording bars and desktop pages without a compatible bridge", async () => {
    const { follow, state, navigate, notify } = setup();
    state.visible = false;
    await follow.receive(message(1));
    state.visible = true;
    state.query.set("surface", "host");
    await follow.receive(message(2));
    state.query = new URLSearchParams("wb=record&view=bar");
    await follow.receive(message(3));
    state.query = new URLSearchParams();
    state.desktop = true;
    await follow.receive(message(4));
    expect(navigate).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("honors desktop claims in a background window and ignores a delegated claim", async () => {
    const claim = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { follow, state, navigate } = setup(claim);
    state.visible = false;
    await follow.receive(message(1));
    expect(navigate).not.toHaveBeenCalled();
    await follow.receive(message(2));
    expect(navigate).toHaveBeenCalledExactlyOnceWith("prj_target");
  });
});

describe("external follow notices", () => {
  it("shows only the newest request on busy pages and requires a click even after work finishes", async () => {
    const { follow, state, notify, navigate } = setup();
    state.busy = true;
    await follow.receive(message(1, "prj_old"));
    await follow.receive(message(2, "prj_new"));
    await follow.receive(message(1, "prj_old"));
    state.busy = false;
    expect(notify).toHaveBeenLastCalledWith(message(2, "prj_new"));
    expect(navigate).not.toHaveBeenCalled();
    await follow.open();
    expect(navigate).toHaveBeenCalledExactlyOnceWith("prj_new");
    expect(notify).toHaveBeenLastCalledWith(null);
  });

  it("always prompts in another workbench, including when it is idle", async () => {
    const { follow, state, notify, navigate } = setup();
    state.workbench = true;
    await follow.receive(message(1));
    expect(notify).toHaveBeenLastCalledWith(message(1));
    expect(navigate).not.toHaveBeenCalled();
  });

  it("renders the project name as text in the existing toast", () => {
    const follow = { name: "<b>片名</b>", open: vi.fn(), close: vi.fn() };
    const html = renderToStaticMarkup(createElement(Toasts, { follow }));
    expect(html).toContain("&lt;b&gt;片名&lt;/b&gt;");
    expect(html).not.toContain("<b>片名</b>");
  });
});

describe("external follow busy state and retries", () => {
  it("blocks a claim whose route or setting changed while it was in flight", async () => {
    const first = deferredClaim();
    const second = deferredClaim();
    const { follow, navigate } = setup(vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise));
    const inFlight = follow.receive(message(1));
    follow.clear();
    first.resolve(true);
    await inFlight;
    const whileTurningOff = follow.receive(message(2));
    await follow.receive({ type: "external-follow-setting", enabled: false });
    second.resolve(true);
    await whileTurningOff;
    expect(navigate).not.toHaveBeenCalled();
  });

  it("checks the saved setting on a pending click and clears the notice if it was disabled offline", async () => {
    const { follow, state, readEnabled, navigate, notify } = setup();
    state.busy = true;
    await follow.receive(message(1));
    readEnabled.mockResolvedValueOnce(false);
    await follow.open();
    expect(navigate).not.toHaveBeenCalled();
    expect(notify).toHaveBeenLastCalledWith(null);
  });

  it("recognizes only running chat, an active export of any size or a modal layer as busy", () => {
    expect(isFollowBusy(false, [{ kind: "render", status: "done" }, { kind: "transcribe", status: "running" }], false)).toBe(false);
    expect(isFollowBusy(true, [], false)).toBe(true);
    expect(isFollowBusy(false, [], true)).toBe(true);
    for (const kind of ["render", "jianying-export", FORMATS_TASK]) {
      expect(isFollowBusy(false, [{ kind, status: "running" }], false)).toBe(true);
    }
  });
});
