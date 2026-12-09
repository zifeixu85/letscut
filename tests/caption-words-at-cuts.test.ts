import { describe, expect, it } from "vitest";
import { Asset, US, type Project, type Word } from "../src/core/model.ts";
import { applyOps, type OpInput } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";
import { buildTranscript } from "../src/web/panels/transcript-model.ts";

/**
 * A word is heard in the clip that holds its middle: captions count the same words the transcript shows. A cut placed
 * by the sound (core/cut-points.ts) may sit a few ms inside a kept word's recognised range, since recognised bounds
 * are narrower than the sound; a split may go through a word. Neither may lose the word from the captions.
 */
const word = (text: string, from: number, to: number): Word => ({ text, start: from * 1_000, end: to * 1_000 });
const WORDS = [word("今天", 0, 400), word("我们", 400, 800), word("来", 800, 1000), word("聊", 1000, 1300), word("一", 1300, 1500), word("聊", 1500, 1700), word("剪", 1740, 1900), word("辑", 1900, 2100), word("技巧", 2100, 2500)];

/** a 3 s talking clip, then the given edits (`ops` may read the clip's id), then fresh captions */
function talking(ops: OpInput[] | ((clipId: string) => OpInput[])): Project {
  const p = createProject("caption-words");
  p.assets.push(Asset.parse({ id: "ast_talk", kind: "video", name: "talk.mp4", path: "/tmp/talk.mp4", duration: 3 * US, hasAudio: true, words: WORDS }));
  const base = applyOps(p, [{ type: "addClip", trackKind: "video", clip: { assetId: "ast_talk", start: 0, duration: 3 * US, in: 0 } }]);
  const id = base.tracks.find((t) => t.kind === "video")!.clips[0]!.id;
  return applyOps(base, [...(typeof ops === "function" ? ops(id) : ops), { type: "generateCaptions", maxChars: 40 }]);
}
const captionText = (p: Project) => p.tracks.find((t) => t.kind === "caption")!.clips.map((c) => c.text).join("|");
const transcriptText = (p: Project) => buildTranscript(p).flatMap((i) => (i.type === "word" ? [i.w.word.text] : [])).join("");

describe("caption words at cuts", () => {
  it("keeps a word the cut ends a few ms inside, as the transcript does", () => {
    // 一聊 cut out; the end landed 2.5 ms after 剪 was recognised to start
    const p = talking([{ type: "cutSource", assetId: "ast_talk", ranges: [{ start: 1_300_000, end: 1_742_500 }] }]);
    expect(transcriptText(p)).toBe("今天我们来聊剪辑技巧");
    expect(captionText(p)).toBe("今天我们来聊剪辑技巧");
  });

  it("keeps a word the cut starts a few ms inside", () => {
    const p = talking([{ type: "cutSource", assetId: "ast_talk", ranges: [{ start: 1_280_000, end: 1_740_000 }] }]);
    expect(captionText(p)).toBe(transcriptText(p));
    expect(captionText(p)).toBe("今天我们来聊剪辑技巧");
  });

  it("says a word split down the middle once, not never", () => {
    // 技巧 is 2.1–2.5 s: split at 2.3 s, half of it in each clip
    const p = talking((id) => [{ type: "splitClip", clipId: id, at: 2_300_000 }]);
    expect(p.tracks.find((t) => t.kind === "video")!.clips).toHaveLength(2);
    expect(captionText(p)).toBe("今天我们来聊一聊剪辑技巧");
  });

  it("drops a word whose middle was cut away", () => {
    const p = talking([{ type: "cutSource", assetId: "ast_talk", ranges: [{ start: 1_300_000, end: 1_850_000 }] }]);
    expect(transcriptText(p)).toBe("今天我们来聊辑技巧");
    expect(captionText(p)).toBe("今天我们来聊辑技巧");
  });
});
