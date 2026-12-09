import { describe, expect, it } from "vitest";
import { findClip, US, type Asset, type Word } from "../src/core/model.ts";
import { applyOps } from "../src/core/ops.ts";
import { captionFixOps, placeCount, plausibleFix, proofLines, rewriteLine, timelineFixes, wordChanges } from "../src/core/proofread.ts";
import { createProject } from "../src/core/project.ts";
import { misheard, scriptUnits, wordsFromScript } from "../src/core/script-words.ts";
import { isStale, saidInstead } from "../src/web/panels/transcript-model.ts";

/** Words of `texts`, 0.3 s each, one after another from `at`. */
const timed = (texts: string[], at = 0): Word[] => texts.map((text, i) => ({ start: at + i * 300_000, end: at + (i + 1) * 300_000, text }));

describe("proofreading: a corrected line goes back on its words", () => {
  it("cuts the transcript into sentences", () => {
    const words = timed(["以前", "剪片", "是", "一针", "一针", "地找。", "现在", "不用了。"]);
    expect(proofLines(words).map((l) => l.text)).toEqual(["以前剪片是一针一针地找。", "现在不用了。"]);
    // a long pause ends a line too
    const paused = [...timed(["好"]), { start: 2 * US, end: 2_300_000, text: "开始" }];
    expect(proofLines(paused)).toHaveLength(2);
  });

  it("keeps every word's time and marks the ones whose characters changed", () => {
    const words = timed(["以前", "剪片", "是", "一针", "一针", "地找。"]);
    const r = rewriteLine(words, "以前剪片是一帧一帧地找。");
    expect(r.words.map((w) => w.text)).toEqual(["以前", "剪片", "是", "一帧", "一帧", "地找。"]);
    expect(r.words.map((w) => w.start)).toEqual(words.map((w) => w.start));
    expect(r.marks).toEqual([
      { start: 900_000, end: 1_200_000, heard: "一针", fixed: "一帧" },
      { start: 1_200_000, end: 1_500_000, heard: "一针", fixed: "一帧" },
    ]);
    expect(placeCount(r.marks)).toBe(1);
  });

  it("puts an added comma on the word before, without a mark", () => {
    const r = rewriteLine(timed(["现在", "把", "片子", "交给", "它。"]), "现在，把片子交给它。");
    expect(r.words.map((w) => w.text)).toEqual(["现在，", "把", "片子", "交给", "它。"]);
    expect(r.marks).toEqual([]);
  });

  it("handles a name written longer than it was heard", () => {
    const r = rewriteLine(timed(["打开", "爱", "画板"]), "打开AI画板");
    expect(r.words.map((w) => w.text).join("")).toBe("打开AI画板");
    expect(r.words).toHaveLength(3);
    expect(r.marks.map((m) => [m.heard, m.fixed])).toEqual([["爱", "AI"]]);
  });

  it("takes fixes, not rewrites", () => {
    expect(plausibleFix("以前剪片是一针一针地找。", "以前剪片是一帧一帧地找。")).toBe(true);
    expect(plausibleFix("现在把片子交给他。", "现在把片子交给他。")).toBe(false);
    expect(plausibleFix("嗯那个就是说我们今天聊一下", "今天我们来聊聊这件事")).toBe(false);
    expect(plausibleFix("你好", "")).toBe(false);
  });
});

describe("proofreading: captions change with the words", () => {
  const talk: Asset = {
    id: "a1", kind: "video", name: "口播.mp4", path: "/tmp/口播.mp4", duration: 20 * US, width: 1920, height: 1080, fps: 30, hasAudio: true, role: "footage", tags: [],
    words: timed(["他", "说", "以前", "是", "一针", "一针", "地找"], 2 * US),
  };
  const base = () => applyOps(createProject("测试"), [
    { type: "addAssets", assets: [talk] },
    { type: "addClip", trackKind: "video", clip: { id: "v1", assetId: "a1", start: 0, duration: 20 * US } },
    { type: "addClip", trackKind: "caption", clip: { id: "cap", start: 2 * US, duration: 2_100_000, text: "他说以前是一针一针地找", words: [
      { t: 0, d: 300_000, text: "他" }, { t: 300_000, d: 300_000, text: "说" }, { t: 600_000, d: 300_000, text: "以前" }, { t: 900_000, d: 300_000, text: "是" },
      { t: 1_200_000, d: 300_000, text: "一针" }, { t: 1_500_000, d: 300_000, text: "一针" }, { t: 1_800_000, d: 300_000, text: "地找" },
    ] } },
  ]);

  it("changes each changed word in its own place in the line", () => {
    const p = base();
    const r = rewriteLine(talk.words!, "他说以前是一帧一帧地找");
    const after = applyOps(p, captionFixOps(p, timelineFixes(p, "a1", r.marks)));
    const cap = findClip(after, "cap")!.clip;
    expect(cap.text).toBe("他说以前是一帧一帧地找");
    expect(cap.words!.map((w) => w.text)).toEqual(["他", "说", "以前", "是", "一帧", "一帧", "地找"]);
  });

  it("follows the recording through a cut, and leaves a line that was already right", () => {
    const cut = applyOps(base(), [{ type: "cutSource", assetId: "a1", ranges: [{ start: 0, end: 1 * US }] }]);
    const fixes = timelineFixes(cut, "a1", [{ start: 3_200_000, end: 3_500_000, heard: "一针", fixed: "一帧" }]);
    expect(fixes).toEqual([{ t0: 2_200_000, t1: 2_500_000, from: "一针", to: "一帧" }]);
    const right = applyOps(cut, [{ type: "updateClip", clipId: "cap", patch: { text: "他说以前是一帧一帧地找", words: undefined } }]);
    expect(captionFixOps(right, fixes)).toEqual([]);
  });

  it("changes the right one of two same words (他说他是 → 他说它是)", () => {
    const base2 = base();
    const cap = findClip(base2, "cap")!.clip;
    const p = applyOps(base2, [{ type: "updateClip", clipId: "cap", patch: { text: "他说他是一针一针地找", words: cap.words!.map((w, i) => (i === 2 ? { ...w, text: "他" } : w)) } }]);
    const fixedCap = findClip(applyOps(p, captionFixOps(p, [{ t0: 2_600_000, t1: 2_900_000, from: "他", to: "它" }])), "cap")!.clip;
    expect(fixedCap.text).toBe("他说它是一针一针地找");
    expect(fixedCap.words!.map((w) => w.text).slice(0, 3)).toEqual(["他", "说", "它"]);
  });
});

describe("AI voiceovers recognized like recordings (a real 旁白)", () => {
  const vo = (words: Word[], code: string): Asset => ({ id: "vo", kind: "audio", name: "配音：旁白21.wav", path: "/tmp/vo.wav", duration: 3 * US, hasAudio: true, role: "voice", tags: ["AI 配音"], code, words });
  // the recognizer's words, as they are in the project
  const heard = timed(["现在", "把", "下一", "条", "片", "子", "交", "给", "他。"]);
  const script = "现在，把下一条片子交给它。";

  it("are told apart from a voiceover the user edited", () => {
    expect(misheard(vo(heard, script))).toBe(true);
    const timedFromScript = wordsFromScript(script, heard, 3 * US);
    expect(timedFromScript.length).toBe(scriptUnits(script).length);
    expect(misheard(vo(timedFromScript, script))).toBe(false);
    // the user changed 它 to 他 in a voiceover timed from its script: an edit, not the recognizer
    const edited = timedFromScript.map((w) => (w.text === "它。" ? { ...w, text: "他。" } : w));
    expect(misheard(vo(edited, script))).toBe(false);
    expect(isStale(vo(edited, script))).toBe(true);
  });

  it("get the script's words on the times recognition gave them", () => {
    const words = wordsFromScript(script, heard, 3 * US);
    expect(words.map((w) => w.text).join("")).toBe(script);
    expect(words[0]!.start).toBe(0);
    expect(words[words.length - 1]!.end).toBe(heard[heard.length - 1]!.end);
    expect(isStale(vo(words, script))).toBe(false);
    expect(wordChanges(heard, words)).toEqual([{ start: 2_400_000, end: 2_700_000, heard: "他。", fixed: "它。" }]);
  });

  it("say what the voice reads where the transcript differs", () => {
    expect(saidInstead(vo(heard, script))).toBe("交给它");
    expect(saidInstead(vo(timed([..."他先读懂你的素材"]), "它先读懂你的素材"))).toBe("它先");
  });
});

describe("proofreading: replaced characters stay where they were", () => {
  it("puts 一聊 where 医疗 was heard, not onto the word before (竖屏口播测试)", () => {
    const r = rewriteLine(timed(["今天", "我们", "来", "聊", "医疗", "剪辑", "技巧"]), "今天我们来聊一聊剪辑技巧");
    expect(r.words.map((w) => w.text)).toEqual(["今天", "我们", "来", "聊", "一聊", "剪辑", "技巧"]);
    expect(r.marks.map((m) => [m.heard, m.fixed])).toEqual([["医疗", "一聊"]]);
  });
});
