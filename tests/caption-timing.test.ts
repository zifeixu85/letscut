import { describe, expect, it } from "vitest";
import { readingTime, timeCaptions } from "../src/core/caption-timing.ts";
import { US, type Clip } from "../src/core/model.ts";
import { applyOps } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";

/** A caption spoken from `from` to `to` seconds (word timing included). */
const line = (id: string, text: string, from: number, to: number): Clip => ({
  id, start: from * US, duration: (to - from) * US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, text,
  words: [{ t: 0, d: (to - from) * US, text }],
});
/** A caption without word timing (typed, laid out by reading speed, from a 剪映 draft), shown `from` to `to`. */
const typed = (id: string, text: string, from: number, to: number): Clip => ({
  id, start: from * US, duration: (to - from) * US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, text,
});
const secs = (cs: Clip[]) => cs.map((c) => [c.id, c.start / US, Math.round((c.start + c.duration) / 1000) / 1000]);

describe("caption timing", () => {
  it("needs about a second per eight characters, at least one second", () => {
    expect(readingTime("好")).toBe(1 * US);
    expect(readingTime("今天我们来聊一聊剪辑技巧和口播节奏")).toBe(2.125 * US);
    expect(readingTime("AI agents change everything")).toBeGreaterThan(1 * US);
  });

  it("keeps a line long enough to read and bridges a short pause to the next one", () => {
    const out = timeCaptions([line("a", "今天我们来聊一聊剪辑技巧", 0, 1.2), line("b", "好的剪辑", 2, 2.8), line("c", "让口播更紧凑", 6, 7)], "read");
    // a: read time 1.5 s, but the next line starts 0.8 s after the words: stay until it appears
    // b: 0.6 s after its words; c: at least the 1 s read time / 0.6 s linger
    expect(secs(out)).toEqual([["a", 0, 2], ["b", 2, 3.4], ["c", 6, 7.6]]);
  });

  it("clears after a long pause instead of hanging on", () => {
    const out = timeCaptions([line("a", "好", 0, 0.3), line("b", "然后", 10, 11)], "read");
    expect(out[0]!.start + out[0]!.duration).toBe(1 * US);
  });

  it("never overlaps the next line or runs past the end of the video", () => {
    const out = timeCaptions([line("a", "第一句话比较长需要更多时间来读完", 0, 0.5), line("b", "最后一句", 1, 1.5)], "read", 1.8 * US);
    expect(secs(out)).toEqual([["a", 0, 1], ["b", 1, 1.8]]);
  });

  it("shows lines only while spoken in speech mode, and gives the same result when applied again", () => {
    const caps = [line("a", "今天我们来聊一聊剪辑技巧", 0, 1.2), line("b", "好的剪辑", 2, 2.8)];
    const read = timeCaptions(caps, "read");
    expect(timeCaptions(read, "read")).toEqual(read);
    expect(secs(timeCaptions(read, "speech"))).toEqual([["a", 0, 1.2], ["b", 2, 2.8]]);
  });

  it("only adds reading time to a typed line without word timing", () => {
    const typed: Clip = { id: "t", start: 0, duration: 0.4 * US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, text: "字幕" };
    const once = timeCaptions([typed], "read");
    expect(once[0]!.duration).toBe(1 * US);
    expect(timeCaptions(once, "read")).toEqual(once);
  });

  it("keeps a line without word timing a moment longer too, the way spoken lines stay", () => {
    // laid out by reading speed, as a storyboard without a voice makes them
    const caps = [typed("a", "今天我们来聊一聊剪辑技巧", 0, 1.5), typed("b", "好的剪辑", 2, 3), typed("c", "让口播更紧凑", 6, 7)];
    const read = timeCaptions(caps, "read");
    // a: half a second before b, so it stays until b appears; b and c: 0.6 s longer
    expect(secs(read)).toEqual([["a", 0, 2], ["b", 2, 3.6], ["c", 6, 7.6]]);
    // applying it again changes nothing, and 「跟着说话」 goes back to how they were laid out
    expect(timeCaptions(read, "read")).toEqual(read);
    expect(secs(timeCaptions(read, "speech"))).toEqual([["a", 0, 1.5], ["b", 2, 3], ["c", 6, 7]]);
  });

  it("never runs a line without word timing into the next one or past the end of the video", () => {
    const read = timeCaptions([typed("a", "第一句", 0, 1), typed("b", "第二句", 1.1, 2.1)], "read", 2.4 * US);
    expect(secs(read)).toEqual([["a", 0, 1.1], ["b", 1.1, 2.4]]);
  });

  it("makes 「多停一会儿」 visible in a project with no voice at all", () => {
    const p0 = applyOps(createProject("没有人声"), [{ type: "addClip", trackKind: "text", clip: { start: 0, duration: 12 * US, text: "画面" } }]);
    const track = p0.tracks.find((t) => t.kind === "caption")!;
    const p1 = { ...p0, tracks: p0.tracks.map((t) => (t.id === track.id ? { ...t, clips: [typed("a", "今天我们来聊一聊剪辑技巧", 0, 1.5), typed("b", "好的剪辑", 4, 5)] } : t)) };
    const p2 = applyOps(p1, [{ type: "setCaptionHold", mode: "read" }]);
    expect(secs(p2.tracks.find((t) => t.kind === "caption")!.clips)).toEqual([["a", 0, 2.1], ["b", 4, 5.6]]);
    const p3 = applyOps(p2, [{ type: "setCaptionHold", mode: "speech" }]);
    expect(secs(p3.tracks.find((t) => t.kind === "caption")!.clips)).toEqual([["a", 0, 1.5], ["b", 4, 5]]);
  });

  it("setCaptionHold re-times the caption track and remembers the choice", () => {
    const p0 = applyOps(createProject("字幕"), [{ type: "addClip", trackKind: "text", clip: { start: 0, duration: 10 * US, text: "画面" } }]);
    const track = p0.tracks.find((t) => t.kind === "caption")!;
    const p1 = { ...p0, tracks: p0.tracks.map((t) => (t.id === track.id ? { ...t, clips: [line("a", "今天我们来聊一聊剪辑技巧", 0, 1.2), line("b", "好的剪辑", 2, 2.8)] } : t)) };
    const p2 = applyOps(p1, [{ type: "setCaptionHold", mode: "read" }]);
    expect(p2.settings.captionHold).toBe("read");
    expect(secs(p2.tracks.find((t) => t.kind === "caption")!.clips)).toEqual([["a", 0, 2], ["b", 2, 3.4]]);
    const p3 = applyOps(p2, [{ type: "setCaptionHold", mode: "speech" }]);
    expect(secs(p3.tracks.find((t) => t.kind === "caption")!.clips)).toEqual([["a", 0, 1.2], ["b", 2, 2.8]]);
  });
});
