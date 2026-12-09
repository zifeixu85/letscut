import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const home = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? "/tmp"}/aicut-settings-${process.pid}-${Date.now()}`;
  process.env.AICUT_HOME = dir;
  return dir;
});

import { readSettings, writeSettings } from "../src/server/services.ts";

const file = join(home, "settings.json");

describe("the settings file (2026-11-13 review: one bad field used to wipe every setting on the next save)", () => {
  beforeEach(() => {
    rmSync(home, { recursive: true, force: true });
    mkdirSync(home, { recursive: true });
  });

  it("drops only the field that does not fit and keeps the rest, also after a save", async () => {
    writeFileSync(file, JSON.stringify({ agent: "claude", generationMaxPerDay: 345, aiAccess: "no-such-level" }));
    const read = await readSettings();
    expect(read.agent).toBe("claude");
    expect(read.generationMaxPerDay).toBe(345);
    expect(read.aiAccess).toBe("open");
    await writeSettings({ codexModel: "m" });
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(saved.agent).toBe("claude");
    expect(saved.generationMaxPerDay).toBe(345);
    expect(saved.codexModel).toBe("m");
  });

  it("keeps a copy of a file it cannot read instead of writing over it", async () => {
    writeFileSync(file, "{ this is not json");
    expect((await readSettings()).agent).toBe("codex");
    await writeSettings({ agent: "claude" });
    const kept = readdirSync(home).filter((n) => n.startsWith("settings.json.unreadable-"));
    expect(kept).toHaveLength(1);
    expect(readFileSync(join(home, kept[0]!), "utf8")).toBe("{ this is not json");
    expect(JSON.parse(readFileSync(file, "utf8")).agent).toBe("claude");
  });

  it("two saves at once both land, and no half-written file is left", async () => {
    await Promise.all([writeSettings({ codexModel: "a" }), writeSettings({ generationMaxPerDay: 123 })]);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(saved.codexModel).toBe("a");
    expect(saved.generationMaxPerDay).toBe(123);
    expect(readdirSync(home).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });
});
