import { describe, expect, it } from "vitest";
import { captionLines } from "../src/core/caption-lines.ts";
import { findClip, US, type Asset, type Word } from "../src/core/model.ts";
import { applyOps } from "../src/core/ops.ts";
import { captionFixOps, proofLines, rewriteLine } from "../src/core/proofread.ts";
import { createProject } from "../src/core/project.ts";
import { scriptUnits, spreadScript } from "../src/core/script-words.ts";
import { endsWithFullStop, joinWords, sizeLabel, textLang, textSize, wordGap } from "../src/core/word-text.ts";
import { buildTranscript, isStale, revoicePrice, saidInstead, voicePrice } from "../src/web/panels/transcript-model.ts";

/** Words of `texts`, 0.3 s each, one after another from `at`. */
const timed = (texts: string[], at = 0): Word[] => texts.map((text, i) => ({ start: at + i * 300_000, end: at + (i + 1) * 300_000, text }));

// the English dub of a real project (多语言台 → 剪辑台), as its words are stored
const english = ["Here's", "something", "you'll", "often", "notice.", "Many", "tenors", "love", "singing", "Il", "mio", "tesoro", "but", "don't", "enjoy", "Dalla", "sua", "pace.", "For", "others,", "it's", "the", "opposite."];
// the Chinese original of the same video: Italian names inside Chinese speech
const chinese = ["很多", "南", "高", "音", "喜欢", "唱", "Il", "mio", "tesoro，", "但是", "不", "喜欢", "唱", "Dalla"];

describe("words put back together as text (「Here'ssomething…」 scrolled sideways)", () => {
  it("puts a space between English words, none between Chinese characters", () => {
    expect(joinWords(english)).toBe("Here's something you'll often notice. Many tenors love singing Il mio tesoro but don't enjoy Dalla sua pace. For others, it's the opposite.");
    expect(joinWords(chinese)).toBe("很多南高音喜欢唱Il mio tesoro，但是不喜欢唱Dalla");
    expect(joinWords(["现在", "把", "片子", "交给", "它。"])).toBe("现在把片子交给它。");
  });

  it("keeps punctuation against its word and does not double a space a word already has", () => {
    expect(joinWords(["(Dalla", "sua", "pace)", ",", "he", "said", "!"])).toBe("(Dalla sua pace), he said!");
    expect(joinWords(["Here's", " something", " you'll"])).toBe("Here's something you'll");
    expect(wordGap("AI", "剪辑台")).toBe("");
    expect(wordGap("안녕하세요", "여러분")).toBe(" ");
  });

  it("counts English by words and Chinese by characters", () => {
    expect(sizeLabel(joinWords(english))).toBe("23 词");
    expect(textSize("有这么一种现象。很多南高音喜欢唱Il mio tesoro")).toEqual({ n: 18, unit: "字" });
    expect(sizeLabel("")).toBe("0 字");
  });

  it("knows which full stops end a sentence", () => {
    expect(["notice.", "opposite.", "pace.)", "No."].map(endsWithFullStop)).toEqual([true, true, true, true]);
    expect(["Mr.", "U.S.", "e.g.", "a.", "others,"].map(endsWithFullStop)).toEqual([false, false, false, false, false]);
  });
});

describe("the transcript of an English voiceover", () => {
  const dub = (words: Word[], code: string): Asset => ({ id: "dub", kind: "audio", name: "配音 · 英语.wav", path: "/tmp/dub.wav", duration: 10 * US, hasAudio: true, role: "voice", tags: ["AI 配音"], code, words });
  const script = joinWords(english);
  const project = (a: Asset) => applyOps(createProject("英语"), [
    { type: "addAssets", assets: [a] },
    { type: "addClip", trackKind: "voice", clip: { id: "v", assetId: a.id, start: 0, duration: a.duration } },
  ]);

  it("starts a new line after each sentence", () => {
    const items = buildTranscript(project(dub(timed(english), script)));
    const breaks = items.flatMap((i) => (i.type === "word" && i.breakAfter ? [i.w.word.text] : []));
    expect(breaks).toEqual(["notice.", "pace.", "opposite."]);
  });

  it("says in words what the voice reads after the text was changed", () => {
    const edited = timed(english.map((w) => (w === "tenors" ? "singers" : w)));
    expect(isStale(dub(edited, script))).toBe(true);
    expect(saidInstead(dub(edited, script))).toBe("notice Many tenors love");
    expect(isStale(dub(timed(english), script))).toBe(false);
  });

  it("keeps an Italian or French word whole in a script (perché, not perch + é)", () => {
    expect(scriptUnits("Perché Don Ottavio, voilà.").map((u) => u.text)).toEqual(["Perché", "Don", "Ottavio,", "voilà."]);
    expect(scriptUnits("唱Il mio tesoro，好。").map((u) => u.text)).toEqual(["唱", "Il", "mio", "tesoro，", "好。"]);
    // a word takes about as long as its letters, wherever they come from
    const [a, b] = spreadScript("perché", [[0, US]], US).concat(spreadScript("perche", [[0, US]], US));
    expect(a!.end).toBe(b!.end);
  });
});

describe("proofreading English speech", () => {
  it("sends the AI sentences with their spaces, and keeps the spaces out of the words", () => {
    const words = timed(["Many", "tenners", "love", "singing."]);
    expect(proofLines(words).map((l) => l.text)).toEqual(["Many tenners love singing."]);
    const r = rewriteLine(words, "Many tenors love singing.");
    expect(r.words.map((w) => w.text)).toEqual(["Many", "tenors", "love", "singing."]);
    expect(r.marks.map((m) => [m.heard, m.fixed])).toEqual([["tenners", "tenors"]]);
  });

  it("keeps a word's own leading space", () => {
    const r = rewriteLine(timed(["Many", " tenners", " love"]), "Many tenors love");
    expect(r.words.map((w) => w.text)).toEqual(["Many", " tenors", " love"]);
  });

  it("changes a word with an apostrophe in its caption", () => {
    const p = applyOps(createProject("英语"), [
      { type: "addClip", trackKind: "caption", clip: { id: "cap", start: 0, duration: 2 * US, text: "but dont enjoy it" } },
    ]);
    const after = applyOps(p, captionFixOps(p, [{ t0: 300_000, t1: 600_000, from: "dont", to: "don't," }]));
    expect(findClip(after, "cap")!.clip.text).toBe("but don't enjoy it");
  });
});

describe("English captions end a line at a full stop", () => {
  it("splits sentences at their full stops", () => {
    const words = joinWords(english).split(" ").map((text, i) => ({ s: i * 300_000, e: (i + 1) * 300_000, text: i ? ` ${text}` : text }));
    const lines = captionLines(words, { maxChars: 40 }).map((l) => l.map((w) => w.text).join("").trim());
    expect(lines).toEqual(["Here's something you'll often notice.", "Many tenors love singing Il mio tesoro but don't enjoy Dalla sua pace.", "For others, it's the opposite."]);
  });
});

describe("the language a voice reads in, and what a re-read costs (配音中心)", () => {
  it("tells the language by the script most of the text is in", () => {
    expect(textLang(joinWords(english))).toBe("en-US");
    // Italian names inside Chinese speech, an English name inside a Chinese line
    expect(textLang(joinWords(chinese))).toBe("zh-CN");
    expect(textLang("我用 ChatGPT 写稿")).toBe("zh-CN");
    expect(textLang("今日はいい天気です")).toBe("ja-JP");
    expect(textLang("안녕하세요 iPhone")).toBe("ko-KR");
    expect(textLang("مرحبا بالعالم")).toBe("ar-SA");
    expect(textLang("Привет, мир")).toBe("ru-RU");
    expect(textLang("123。")).toBe("zh-CN");
  });

  it("prices a re-read in the voice picked: 元 a minute, 积分 by the character, or free", () => {
    const setup = { voices: [{ id: "clone:linxia", name: "林夏", kind: "clone" as const, lang: "zh_CN", providers: [{ id: "minimax", label: "MiniMax", perMinute: 0.12 }] }, { id: "Tingting", name: "Tingting", kind: "system" as const, lang: "zh_CN" }], defaultId: "clone:linxia", provider: "minimax", toolkit: { found: true, key: true } };
    const asset = { id: "ast_vo_1", duration: 10 * US, code: "一二三四五六七八九十" } as Asset;
    expect(revoicePrice(voicePrice("clone:linxia", setup), asset, "一二三四五六七八九十")).toBe("约 0.02 元");
    expect(revoicePrice(voicePrice("Tingting", setup), asset, "一二三")).toBe("免费");
    const xiaoya = { id: "minimax-speech::xiaoya", name: "小雅", locale: "zh-CN", provider: "platform" as const, tags: [], group: "MiniMax Speech · 约 200 积分/万字" };
    expect(voicePrice("platform:minimax-speech::xiaoya", setup, xiaoya)).toEqual({ name: "小雅", perMinute: 0, platform: true, credits10k: 200 });
    expect(revoicePrice(voicePrice("platform:minimax-speech::xiaoya", setup, xiaoya), asset, "一二三四五六七八九十")).toBe("约 0.2 积分");
    // not listed (yet): still paid, the rate unknown
    expect(revoicePrice(voicePrice("platform:minimax-speech::xiaoya", setup), asset, "一二三")).toBe("按字数扣积分");
  });
});
