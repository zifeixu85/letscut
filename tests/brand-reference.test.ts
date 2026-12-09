import { vi } from "vitest";
const temp = vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-brand-ref-test-${process.pid}`;
  process.env.AICUT_HOME = `${root}/data`;
  return { root };
});
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hexDelta } from "../src/core/brand/color.ts";
import {
  bandSig, captionColors, captionPlace, confirmedHits, cutStats, isFadingIn, onsets, rowProfile, ruleCardText, textBands, type FrameText, type RuleCard,
} from "../src/core/brand/rulecard.ts";
import { FFMPEG } from "../src/server/media.ts";
import { run } from "../src/server/process.ts";
import { listRuleCards, measureReference, readRuleCard } from "../src/server/brand/reference.ts";
import { skipWithout } from "./local-tools.ts";

const FONT = ["/System/Library/Fonts/Helvetica.ttc", "/System/Library/Fonts/Supplemental/Arial.ttf"].find((f) => existsSync(f));

afterAll(async () => rm(temp.root, { recursive: true, force: true }));

describe("规则卡的计算", () => {
  it("shot lengths, the opening apart", () => {
    expect(cutStats([], 3)).toMatchObject({ shots: 1, average: 3, opening: 3 });
    const c = cutStats([1, 2, 3, 10], 20);
    expect(c).toMatchObject({ shots: 5, average: 4, median: 1, opening: 1.25, lengths: [1, 1, 1, 7, 10] });
    expect(c.perMinute).toBe(12);
  });

  it("sound hits: a sudden jump, loud for the track, not again right after", () => {
    const db = Array.from({ length: 300 }, (_, i) => (i === 100 || i === 102 || i === 200 ? -10 : -60));
    expect(onsets(db, 10)).toEqual([1, 2]);
  });

  it("only hits the classifier does not hear as voice or music count", () => {
    const windows = [{ t: 0, d: 1.5, top: [{ label: "speech", confidence: 0.9 }] }, { t: 1.5, d: 1.5, top: [{ label: "click", confidence: 0.7 }] }, { t: 3, d: 1.5, top: [{ label: "mosquito_buzz", confidence: 0.8 }] }];
    expect(confirmedHits([0.5, 2, 3.5], windows)).toEqual([2]);
  });

  it("text bands: runs of busy rows the height of a line", () => {
    const profile = Array.from({ length: 100 }, (_, y) => (y >= 70 && y < 74 ? 0.3 : y >= 10 && y < 40 ? 0.3 : 0));
    expect(textBands(profile)).toEqual([{ top: 0.7, bottom: 0.74 }]);
  });

  it("captions are the band that comes back AND changes; a title that stays is not", () => {
    const frames: FrameText[] = Array.from({ length: 10 }, (_, i) => ({
      t: i / 2,
      bands: [{ top: 0.1, bottom: 0.14, sig: [0.5, 0.5] }, { top: 0.72, bottom: 0.75, sig: [i % 3 === 0 ? 0.9 : 0.2, 0.3] }],
    }));
    const place = captionPlace(frames);
    expect(place.band).toMatchObject({ top: 0.72, bottom: 0.75, share: 1 });
    expect(place.fixed).toEqual([{ top: 0.1, bottom: 0.14 }]);
  });

  it("the caption colour is the colour that stays while the picture behind changes", () => {
    const band = (bg: [number, number, number]) => {
      const px = new Uint8Array(100 * 3);
      for (let i = 0; i < 100; i++) px.set(i < 30 ? [250, 250, 250] : i < 45 ? [5, 5, 5] : bg, i * 3);
      return px;
    };
    const c = captionColors([band([200, 40, 40]), band([40, 200, 40]), band([40, 40, 200])]);
    expect(hexDelta(c.color!, "#FAFAFA")).toBeLessThan(2);
    expect(hexDelta(c.edge!, "#050505")).toBeLessThan(2);
  });

  it("a band's summary changes with what is written in it", () => {
    const gray = new Uint8Array(20 * 10).fill(0);
    const other = new Uint8Array(20 * 10).fill(0);
    for (let x = 0; x < 10; x++) other[5 * 20 + x] = 255;
    const b = { top: 0.4, bottom: 0.7 };
    expect(bandSig(gray, 20, 10, b, 4)).not.toEqual(bandSig(other, 20, 10, b, 4));
    expect(rowProfile(other, 20)[5]).toBeGreaterThan(0);
  });

  it("a first frame much darker than half a second later is fading in", () => {
    expect(isFadingIn(0.02, 0.5)).toBe(true);
    expect(isFadingIn(0.4, 0.5)).toBe(false);
  });

  it("the sentence for the AI says the numbers", () => {
    const card: RuleCard = {
      id: "rc", name: "参考.mp4", source: { file: "/x.mp4", name: "参考.mp4", seconds: 60, width: 1080, height: 1920 }, measuredAt: "",
      palette: [{ hex: "#E5483B", share: 0.3 }], captions: { found: true, lineHeight: 0.042, centerY: 0.72, color: "#FFFFFF", edge: "#000000", share: 0.8 },
      cuts: { shots: 38, average: 1.6, median: 1.3, opening: 0.9, perMinute: 37, lengths: [] }, rates: { bigText: 6, hits: 14 },
      loudness: { lufs: -14.2 }, firstFrame: { luma: 0.7, fadeIn: false, text: true }, notes: [],
    };
    expect(ruleCardText(card)).toBe("参考「参考.mp4」：主要颜色 #E5483B；字幕 #FFFFFF、边 #000000，一行字高约画高 4.2%，中线在画高 72%；平均 1.6 秒一刀，开头 5 秒约 0.9 秒一刀；画面大字约每分钟 6 次、短促音效约每分钟 14 个；响度 -14.2 LUFS；第一帧就有字，不淡入。");
  });
});

describe.skipIf(!FONT || skipWithout("drawtext"))("量一段参考视频", () => {
  const file = join(temp.root, "ref.mp4");

  beforeAll(async () => {
    await mkdir(temp.root, { recursive: true });
    // three shots of 2 s, a caption that changes every second at 72% of the height, a steady tone
    const caption = `drawtext=fontfile='${FONT}':text='line %{eif\\:floor(t)\\:d} of the talk':fontsize=28:fontcolor=white:borderw=3:bordercolor=black:x=(w-tw)/2:y=h*0.72`;
    await run(FFMPEG, ["-y", "-v", "error",
      "-f", "lavfi", "-i", "color=c=0xF08A3C:s=360x640:d=2:r=25", "-f", "lavfi", "-i", "color=c=0x1C1A17:s=360x640:d=2:r=25", "-f", "lavfi", "-i", "color=c=0x2F6BFF:s=360x640:d=2:r=25",
      "-f", "lavfi", "-i", "sine=f=440:d=6:sample_rate=48000",
      "-filter_complex", `[0:v][1:v][2:v]concat=n=3:v=1:a=0,${caption},format=yuv420p[v];[3:a]volume=-12dB[a]`, "-map", "[v]", "-map", "[a]", "-c:v", "mpeg4", "-q:v", "2", "-c:a", "aac", file]);
  }, 60_000);

  it("measures cuts, captions, colours, loudness and the first frame, and keeps the card", async () => {
    const card = await measureReference(file, { name: "测试参考" });
    expect(card.cuts.shots).toBe(3);
    expect(card.cuts.average).toBe(2);
    expect(card.captions.found).toBe(true);
    expect(card.captions.centerY!).toBeGreaterThan(0.72);
    expect(card.captions.centerY!).toBeLessThan(0.78);
    expect(hexDelta(card.captions.color!, "#FFFFFF")).toBeLessThan(8);
    expect(card.palette.some((s) => hexDelta(s.hex, "#F08A3C") < 6)).toBe(true);
    expect(card.palette.some((s) => hexDelta(s.hex, "#2F6BFF") < 6)).toBe(true);
    expect(card.loudness.lufs).toBeLessThan(-10);
    expect(card.firstFrame).toMatchObject({ fadeIn: false, text: true });
    expect(existsSync(card.firstFrame.file!)).toBe(true);
    expect(await readRuleCard(card.id)).toEqual(card);
    expect((await listRuleCards()).map((c) => c.id)).toContain(card.id);
    await expect(readRuleCard("../x")).rejects.toThrow("编号不对");
  }, 120_000);
});
