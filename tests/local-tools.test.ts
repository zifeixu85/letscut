import { describe, expect, it } from "vitest";
import { decideSkip } from "./local-tools.ts";

/**
 * A test that needs a tool this machine may lack (tests/local-tools.ts) is skipped only when that was asked for
 * (AICUT_ALLOW_MISSING_TOOLS=1: the public tree's self-check, the public CI). Anywhere else a missing tool is a failure,
 * so a checkout without bin/, an FFmpeg that lost libass, or one that would not start never passes `pnpm check` quietly.
 */

describe("a test that needs a local tool", () => {
  it("runs when the tool is there, whatever the switch", () => {
    const said: string[] = [];
    expect(decideSkip([], false, (m) => said.push(m))).toBe(false);
    expect(decideSkip([], true, (m) => said.push(m))).toBe(false);
    expect(said).toEqual([]);
  });

  it("runs (and fails) when the tool is missing and skipping was not asked for; says how to skip", () => {
    const said: string[] = [];
    expect(decideSkip(["subtitles"], false, (m) => said.push(m))).toBe(false);
    expect(said[0]).toMatch(/^missing: .*subtitles.*AICUT_ALLOW_MISSING_TOOLS=1/);
  });

  it("is skipped, saying what is missing, only when skipping was asked for", () => {
    const said: string[] = [];
    expect(decideSkip(["drawtext", "vision"], true, (m) => said.push(m))).toBe(true);
    expect(said.map((m) => m.split(":")[0])).toEqual(["skipped", "skipped"]);
  });
});
