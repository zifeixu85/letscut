import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Opening a folder and showing a file in Finder: on a Mac every caller runs exactly the command it ran before the
 * Windows paths came in (W3, W10): `/usr/bin/open` by default, and the bare `open` where a caller always used that.
 */

vi.mock("../src/server/process.ts", () => ({ run: vi.fn(async () => ({ stdout: "", stderr: "", code: 0 })) }));
const { run } = await import("../src/server/process.ts");
const { openPath, revealPath } = await import("../src/server/base/os.ts");
const calls = vi.mocked(run);

beforeEach(() => calls.mockClear());

describe("on a Mac", () => {
  it("openPath and revealPath run /usr/bin/open (localize's own spelling) unless told otherwise", async () => {
    if (process.platform !== "darwin") return;
    await openPath("/Users/x/out");
    await revealPath("/Users/x/out/a.mp4");
    expect(calls.mock.calls.map((c) => [c[0], c[1]])).toEqual([["/usr/bin/open", ["/Users/x/out"]], ["/usr/bin/open", ["-R", "/Users/x/out/a.mp4"]]]);
  });

  it("callers that ran a bare `open` (the project folder, 显示在 Finder, the clips workbench) still do", async () => {
    if (process.platform !== "darwin") return;
    await openPath("/Users/x/p", { macOpen: "open" });
    await revealPath("/Users/x/p/a.mp4", { macOpen: "open" });
    expect(calls.mock.calls.map((c) => [c[0], c[1]])).toEqual([["open", ["/Users/x/p"]], ["open", ["-R", "/Users/x/p/a.mp4"]]]);
  });
});
