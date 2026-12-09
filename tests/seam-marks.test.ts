import { describe, expect, it } from "vitest";
import { createStore } from "zustand/vanilla";
import { Asset, US, type Project, type Word } from "../src/core/model.ts";
import { applyOps } from "../src/core/ops.ts";
import { createProject } from "../src/core/project.ts";
import type { SpeechSeam } from "../src/web/lib/api.ts";
import { playSpan } from "../src/web/lib/play-span.ts";
import { buildTranscript, joinedGaps, SEAM_LISTEN_US, type TGap } from "../src/web/panels/transcript-model.ts";

/**
 * A cut someone made in running speech is kept as they made it and marked on its seam in the transcript, with a
 * button that plays the seam: which deleted stretches carry the mark, and the playback that stops on its own.
 */
const word = (text: string, from: number, to: number): Word => ({ text, start: from * 1_000, end: to * 1_000 });
const WORDS = [word("今天", 0, 400), word("我们", 400, 800), word("聊", 800, 1200), word("剪辑", 1600, 2000), word("。", 2000, 2100)];

/** a 3 s talking clip with 我们 cut out of the transcript (and 聊 kept) */
function cutProject(): Project {
  const p = createProject("seam-marks");
  p.assets.push(Asset.parse({ id: "ast_talk", kind: "video", name: "talk.mp4", path: "/tmp/talk.mp4", duration: 3 * US, hasAudio: true, words: WORDS }));
  return applyOps(p, [
    { type: "addClip", trackKind: "video", clip: { assetId: "ast_talk", start: 0, duration: 3 * US, in: 0 } },
    { type: "cutSource", assetId: "ast_talk", ranges: [{ start: 400_000, end: 800_000 }] },
  ]);
}
const gapsOf = (p: Project): TGap[] => buildTranscript(p).flatMap((i) => (i.type === "gap" ? [i.g] : []));
const seamAt = (at: number, left: SpeechSeam["left"]["tier"], right: SpeechSeam["right"]["tier"]): SpeechSeam => ({ at, trackId: "trk", left: { clipId: "a", tier: left }, right: { clipId: "b", tier: right } });

describe("joinedGaps", () => {
  it("marks the deleted stretch whose seam runs into speech, and says which side", () => {
    const p = cutProject();
    const [gap] = gapsOf(p);
    expect(gap!.at).toBe(400_000);
    const marks = joinedGaps(buildTranscript(p), [seamAt(400_000, "speech", "silence")]);
    expect([...marks]).toEqual([[gap!.key, { at: 400_000, side: "before" }]]);
    expect(joinedGaps(buildTranscript(p), [seamAt(400_000, "valley", "speech")]).get(gap!.key)!.side).toBe("after");
    expect(joinedGaps(buildTranscript(p), [seamAt(400_000, "speech", "speech")]).get(gap!.key)!.side).toBe("both");
  });

  it("leaves a stretch alone when its seam lands in silence or a dip, or no seam is there", () => {
    const items = buildTranscript(cutProject());
    expect(joinedGaps(items, [seamAt(400_000, "silence", "valley")]).size).toBe(0);
    expect(joinedGaps(items, [seamAt(1_500_000, "speech", "speech")]).size).toBe(0);
    expect(joinedGaps(items, []).size).toBe(0);
  });

  it("never marks the cut-off end of a recording: there is no seam after it", () => {
    const p = cutProject();
    const main = p.tracks.find((t) => t.kind === "video")!;
    const last = main.clips[main.clips.length - 1]!;
    const trimmed = applyOps(p, [{ type: "trimClip", clipId: last.id, side: "end", to: 1_000_000 }]);
    const tail = gapsOf(trimmed).find((g) => g.at === Infinity)!;
    expect(tail).toBeDefined();
    expect(joinedGaps(buildTranscript(trimmed), [seamAt(1_000_000, "speech", "speech")]).has(tail.key)).toBe(false);
  });
});

/** a stand-in for the editor store: a playhead that the preview moves frame by frame while playing */
function player(playhead = 5 * US) {
  return createStore<{ playhead: number; playing: boolean; seek: (us: number) => void; setPlaying: (p: boolean) => void }>()((set) => ({
    playhead,
    playing: false,
    seek: (us) => set({ playhead: Math.max(0, us) }),
    setPlaying: (playing) => set({ playing }),
  }));
}
/** the preview advancing a frame at a time */
const tick = (s: ReturnType<typeof player>, to: number) => { for (let t = s.getState().playhead; t <= to; t += 33_000) s.setState({ playhead: t }); };

describe("playSpan", () => {
  it("plays from the start of the span and pauses at its end", () => {
    const s = player();
    playSpan(s, 1 * US, 3 * US);
    expect(s.getState()).toMatchObject({ playhead: 1 * US, playing: true });
    tick(s, 2.9 * US);
    expect(s.getState().playing).toBe(true);
    tick(s, 3.05 * US);
    expect(s.getState().playing).toBe(false);
  });

  it("hands playback back when the user pauses or moves the playhead away", () => {
    const paused = player();
    playSpan(paused, 1 * US, 3 * US);
    paused.getState().setPlaying(false);
    paused.getState().setPlaying(true);
    tick(paused, 3.5 * US);
    expect(paused.getState().playing).toBe(true);

    const moved = player();
    playSpan(moved, 1 * US, 3 * US);
    moved.getState().seek(8 * US);
    tick(moved, 8.5 * US);
    expect(moved.getState().playing).toBe(true);
  });

  it("a second listen replaces the first", () => {
    const s = player();
    playSpan(s, 1 * US, 3 * US);
    playSpan(s, 6 * US, 8 * US);
    tick(s, 7 * US);
    expect(s.getState().playing).toBe(true);
    tick(s, 8.05 * US);
    expect(s.getState().playing).toBe(false);
  });

  it("listens two seconds either side of a seam, as the checkup asks", () => {
    expect(SEAM_LISTEN_US).toBe(2 * US);
  });
});
