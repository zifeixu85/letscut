import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GLANCE, inspectShot, MAX_STALE, paceOf, READ_CPS, readingStates, rushedStates, staleSpans, staticSpans, type InspectFrame } from "../src/core/motion/inspect.ts";
import { barEnergy, barsFor, chordOf, defaultEnergy, musicGrid, musicProgram, type MusicSpec } from "../src/core/motion/music.ts";
import { placeSfx, sfxPerMinute, SFX, sfxProgram } from "../src/core/motion/sfx.ts";
import { REPO_ROOT } from "../src/server/config.ts";
import { beatPlan, isLanding, LANDING_HOLD, shotBars, snapToGrid, VIBE_STEP } from "../src/server/motion/film3.ts";
import { renderToneAudio, stopMotionRenderers } from "../src/server/motion/renderer.ts";
import { captionLayer, CAPTION_MIN } from "../src/core/motion/captions.ts";
import { styleFromTheme } from "../src/core/motion/style.ts";
import { motionTheme } from "../src/core/motion/themes.ts";
import { FFMPEG } from "../src/server/media.ts";
import { musicGainFor, soundFindings, speechGap, VOICE_OVER_MUSIC_DB } from "../src/server/motion/sound.ts";
import { run as exec } from "../src/server/process.ts";

const spec: MusicSpec = { bpm: 120, root: "D", scale: "minor", progression: [1, 6, 3, 7], palette: "pulse", seed: 3 };

describe("音乐当时钟", () => {
  it("拍子和小节是算出来的；镜头长度按偶数小节取整", () => {
    const g = musicGrid(spec, 30);
    expect(g.beat).toBeCloseTo(0.5);
    expect(g.bar).toBeCloseTo(2);
    expect(g.bars).toBe(15);
    expect(barsFor(3.1, g)).toBe(2);
    expect(barsFor(4.1, g)).toBe(4);
    expect(barsFor(0.5, g, 2)).toBe(2);
    expect(barsFor(4.1, g, 1.5, false, 0.5)).toBe(2.5);
    expect(barsFor(0.5, g, 1.5, false, 0.5)).toBe(1.5);
    // 每小节的强度按时间取：半小节的镜头不会把后面的强度往前挤，最后一小节收尾
    expect(barEnergy([{ bars: 2.5, energy: 0.3 }, { bars: 1.5, energy: 0.9 }])).toEqual([0.3, 0.3, 0.9, 0.9, 0.25]);
  });

  it("和弦按调里的级数排（小调的 1、6、3、7 级）", () => {
    expect(chordOf(spec, 1)).toEqual([0, 3, 7]);
    expect(chordOf(spec, 6)).toEqual([8, 12, 15]);
    expect(chordOf({ scale: "major" }, 5)).toEqual([7, 11, 14]);
  });

  it("音乐程序带上每小节的强度，最后一小节回到主和弦、结尾淡出", () => {
    const g = musicGrid(spec, 20);
    const p = musicProgram(spec, 20, defaultEnergy(g.bars));
    expect(p).toContain('"palette":"pulse"');
    expect(p).toContain("linearRampToValueAtTime(0.0001");
    const P = JSON.parse(/const P = (\{.*\});/.exec(p)![1]!) as { chords: number[][]; energy: number[] };
    expect(P.chords.at(-1)).toEqual([0, 3, 7]);
    expect(P.energy).toHaveLength(g.bars);
  });

  it("每镜的长度：字读得完、配音放得下、每个节拍至少一拍，按半小节取整；节拍落在拍子上，字停到下一个出字的节拍", () => {
    const g = musicGrid(spec, 60);
    const shot = { role: "铺垫", lines: ["蝴蝶扇一下翅膀", "三个月后"], narration: "", picture: "", beats: [{ action: "a", line: "蝴蝶扇一下翅膀", new: "a" }, { action: "b", line: "", new: "b" }, { action: "c", line: "三个月后", new: "c" }], energy: 0.5 };
    // 分镜台默认整小节（它的数据只收整数）；讲解片整片按半小节
    expect(Number.isInteger(shotBars(shot, 3.7, g))).toBe(true);
    const bars = shotBars(shot, 3, g, VIBE_STEP);
    expect(bars).toBeGreaterThanOrEqual(1.5);
    expect((bars * 2) % 1).toBe(0);
    expect(bars * g.bar).toBeGreaterThanOrEqual(3 + 0.25 + 0.25);
    expect(bars * g.bar).toBeGreaterThanOrEqual(3 * g.beat);
    // 换画面不加时间，按半小节取整（整小节太慢）：长度只比配音和要读的字多不到半小节
    expect(bars * g.bar - Math.max(3 + 0.5, GLANCE + 11 / READ_CPS)).toBeLessThan(g.bar / 2);
    // 配音 3.7 秒：整小节要 6 秒，半小节 5 秒
    expect(shotBars({ ...shot, beats: shot.beats.slice(0, 1) }, 3.7, g, VIBE_STEP)).toBe(2.5);
    expect(shotBars({ ...shot, beats: shot.beats.slice(0, 1) }, 3.7, g)).toBe(3);
    const plan = beatPlan(shot, bars, g);
    expect(plan.beats[0]!.at).toBe(0);
    for (const b of plan.beats) expect((b.at / g.beat) % 1).toBeCloseTo(0);
    expect(plan.mustRead.map((m) => m.text)).toEqual(["蝴蝶扇一下翅膀", "三个月后"]);
    expect(plan.mustRead[0]!.to).toBe(plan.beats[2]!.at);
    // 落点那一镜多留 1 秒给观众感受
    const landing = { ...shot, role: "落点" };
    expect(isLanding(landing)).toBe(true);
    expect(shotBars(landing, 3, g, VIBE_STEP) * g.bar).toBeGreaterThanOrEqual(bars * g.bar + LANDING_HOLD - g.bar / 2);
    expect(shotBars(landing, 3, g, VIBE_STEP)).toBeGreaterThanOrEqual(bars);
  });
});

describe("音效", () => {
  it("每个音效要么是内置的 Kenney 文件，要么能合成", () => {
    for (const s of SFX) expect(Boolean(s.kenney) || Boolean(sfxProgram(s.id)), s.id).toBe(true);
  });

  it("按量出来的画面事件补：大变配呼啸、新字配轻点；太挤的去掉；卡在十六分音符上", () => {
    const frames = [
      { t: 0, texts: [], change: 0, moved: 0 },
      { t: 0.25, texts: [{ text: "三个月后" }], change: 0.02, moved: 0.05 },
      { t: 0.5, texts: [{ text: "三个月后" }], change: 0.01, moved: 0.01 },
      { t: 2, texts: [], change: 0.3, moved: 0.7 },
    ];
    const out = placeSfx(frames, [{ at: 0.27, id: "type", why: "打字" }], 4);
    expect(out.map((e) => e.id)).toEqual(["type", "whoosh-long"]);
    const snapped = snapToGrid([{ at: 1.03, id: "tap", why: "" }, { at: 1.2, id: "tap", why: "" }], musicGrid(spec, 4));
    expect(snapped[0]!.at).toBe(1);
    expect(snapped[1]!.at).toBe(1.25);
    // 页面自己报的事件和画面同一套公式：就在那一帧响，不挪
    expect(snapToGrid([{ at: 1.03, id: "tick", why: "摆过最低点", exact: true }], musicGrid(spec, 4))[0]!.at).toBe(1.03);
    expect(sfxPerMinute(out, 12)).toBe(10);
  });

  it("没有背景声报错，音效太稀提醒", () => {
    expect(soundFindings({ silentShare: 0.2, longestSilence: 3, quietest5: -90 }, [], 60).map((f) => f.level)).toEqual(["error", "warn"]);
    expect(soundFindings({ silentShare: 0, longestSilence: 0, quietest5: -30 }, Array.from({ length: 20 }, (_, i) => ({ at: i, id: "tap" as const, why: "" })), 60)).toEqual([]);
  });
});

describe("配音版的音乐听得见；没有配音的版本靠字幕", () => {
  it("说话时人声比音乐高多少：音乐调大 x dB，这个数就小 x dB；按它定音乐音量", { timeout: 60_000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), "aicut-gap-"));
    try {
      const music = join(dir, "music.wav"), voice = join(dir, "voice.wav");
      await exec(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=220:duration=6:sample_rate=48000", "-af", "volume=-20dB", music]);
      await exec(FFMPEG, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=1000:duration=2:sample_rate=48000", "-af", "volume=-8dB", voice]);
      const voices = [{ at: 2, file: voice }];
      const g0 = await speechGap({ seconds: 6, music, voices });
      const g6 = await speechGap({ seconds: 6, music, musicGain: 6, voices });
      expect(g0 - g6).toBeCloseTo(6, 0);
      expect(g0).toBeGreaterThan(0);
      expect(musicGainFor(g0) + VOICE_OVER_MUSIC_DB).toBeCloseTo(Math.min(g0, VOICE_OVER_MUSIC_DB + 6), 0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("音乐音量有上下限；字幕字号不小于下限", () => {
    expect(musicGainFor(28.7)).toBe(6);
    expect(musicGainFor(17)).toBe(3);
    expect(musicGainFor(4)).toBe(-10);
    const style = { ...styleFromTheme(motionTheme("paper")), sizes: { ...styleFromTheme(motionTheme("paper")).sizes, caption: 30 } };
    const text = "冰为什么浮在水上";
    const chars = [...text].map((_, k) => ({ start: k * 0.2, end: k * 0.2 + 0.2 }));
    expect(captionLayer(text, chars, style, { width: 1080, height: 1920 })).toContain(`font-size:${CAPTION_MIN}px`);
  });
});

describe("信息增量：每 1.5 秒以内给一个新东西（太慢了就无聊）", () => {
  const frame = (t: number, novel: boolean, texts: string[] = []): InspectFrame => ({ t, texts: texts.map((text) => ({ text, rect: [100, 100, 500, 160] as [number, number, number, number], size: 60, cut: false, caption: false })), change: 0.01, moved: 0.01, moved2: 0.02, novel });
  const frames = (novelAt: number[], seconds: number, textAt: Record<number, string> = {}) => Array.from({ length: seconds * 4 + 1 }, (_, k) => k / 4).map((t) => frame(t, novelAt.includes(t), Object.entries(textAt).filter(([at]) => Number(at) <= t).map(([, x]) => x)));

  it("隔了 1.5 秒以上没有新画面、也没有新字的一段就报；新出现的一行字也算新东西；落点结尾的停顿不算", () => {
    expect(MAX_STALE).toBe(1.5);
    expect(staleSpans(frames([0, 1, 3], 4))).toEqual([{ from: 1, to: 3 }]);
    expect(staleSpans(frames([0, 1, 3], 4, { 2: "体积变大" }))).toEqual([]);
    expect(staleSpans(frames([0, 1, 2], 5))).toEqual([{ from: 2, to: 5 }]);
    expect(staleSpans(frames([0, 1, 2], 5), { hold: 2 })).toEqual([]);
    // 旧的量法（没有 novel）不报
    expect(staleSpans(frames([], 9).map(({ novel: _n, ...f }) => f))).toEqual([]);
  });

  it("没有新东西的一段只报一条，不再另报构图没换和空转", () => {
    const f = frames([0], 8);
    const types = inspectShot(f, { size: { width: 1080, height: 1920 }, seconds: 8 }).map((x) => x.type);
    expect(types).toContain("stale");
    expect(types).not.toContain("static");
    expect(types).not.toContain("idle");
  });

  it("整条片的节奏：新东西每分钟几个、中间隔多久、最长多久", () => {
    const p = paceOf(frames([0, 1, 2, 6], 10), 10, [0]);
    expect(p.perMin).toBe(24);
    expect(p.longestGap).toBe(4);
    expect(p.staleShare).toBeCloseTo(0.5); // 2→6 和 6→10 两段各超出 2.5 秒
  });

  it("节拍多于小节时落在拍子上，均匀铺开，不会挤在同一个时刻", () => {
    const g = musicGrid(spec, 30);
    const shot = { role: "铺垫", lines: [], narration: "", picture: "", beats: Array.from({ length: 6 }, (_, k) => ({ action: `a${k}`, line: "", new: `n${k}` })), energy: 0.5 };
    const at = beatPlan(shot, 2, g).beats.map((b) => b.at);
    expect(new Set(at).size).toBe(6);
    for (const t of at) expect((t / g.beat) % 1).toBeCloseTo(0);
    expect(beatPlan(shot, 2, g).beats[1]!.action).toContain("n1");
  });
});

describe("读得完：字停着让人读，画面照样动", () => {
  const big = (text: string) => ({ text, rect: [100, 100, 700, 180] as [number, number, number, number], size: 72, cut: false, caption: false });
  const tiny = (text: string) => ({ text, rect: [100, 1500, 400, 1520] as [number, number, number, number], size: 18, cut: false, caption: false });
  const at = (t: number, novel: boolean, texts: ReturnType<typeof big>[] = []): InspectFrame => ({ t, texts, change: 0.01, moved: 0.01, moved2: 0.02, novel });
  const every = (seconds: number, f: (t: number) => InspectFrame) => Array.from({ length: seconds * 4 + 1 }, (_, k) => f(k / 4));

  it("要读的字：字幕每一行 + 和字幕不是同一句的画面字，排着读；手机上读不清的小字不算", () => {
    const caps = [{ text: "冰为什么浮在水上", start: 0.25, end: 2 }];
    const frames = every(3, (t) => at(t, t === 0 || t === 2, t < 2 ? [big("冰为什么浮在水上"), tiny("示意图，非真实比例"), ...(t >= 1 ? [big("密度更小")] : [])] : []));
    const states = readingStates(frames, caps, 3);
    expect(states.map((x) => [x.from, x.caption, x.screen])).toEqual([[0.25, 8, 0], [1, 0, 4]]); // 「冰为什么浮在水上」和字幕重复不算，小字不算
    // 先读字幕（换镜后先看清画面 GLANCE 秒），读完才轮到「密度更小」，它 2 秒就没了：读不完
    expect(states[0]!.need).toBeCloseTo(GLANCE + 8 / READ_CPS - 0.25, 2);
    expect(states[1]!.need).toBeCloseTo(GLANCE + 12 / READ_CPS - 1, 2);
    expect(rushedStates(states).map((x) => x.from)).toEqual([1]);
  });

  it("换画面不用等字：字幕停着，画面每秒都换，读得完，也不算没有新东西", () => {
    const caps = [{ text: "冰结冻以后分子之间留下更多空隙", start: 0.25, end: 4 }];
    const frames = every(4, (t) => at(t, Number.isInteger(t), t >= 0.5 ? [big("更多空隙")] : []));
    expect(rushedStates(readingStates(frames, caps, 4))).toEqual([]);
    const types = inspectShot(frames, { size: { width: 1080, height: 1920 }, seconds: 4, captions: caps }).map((x) => x.type);
    expect(types).not.toContain("rushed");
    expect(types).not.toContain("stale");
  });

  it("字还没读完就没了要报，同一段不再另报停得不够读；字多也不能让画面停着", () => {
    const caps = [{ text: "同样多的分子占了更大的地方", start: 0, end: 3 }];
    const rushed = [at(0, true, [big("分子间留下更多空隙")]), ...[0.25, 0.5, 0.75, 1, 1.25, 1.5].map((t) => at(t, false, [big("分子间留下更多空隙")])), at(1.75, true), at(2, false)];
    const types = inspectShot(rushed, { size: { width: 1080, height: 1920 }, seconds: 2.25, captions: caps, mustRead: [{ text: "分子间留下更多空隙", from: 0.3, to: 1.75 }] }).map((x) => x.type);
    expect(types).toContain("rushed");
    expect(types).not.toContain("dwell");
    // 字多的画面停 6 秒不换：照样算没有新东西
    const long = every(6, (t) => at(t, t === 0, [big("分子间留下更多空隙")]));
    expect(inspectShot(long, { size: { width: 1080, height: 1920 }, seconds: 6, captions: caps }).map((x) => x.type)).toContain("stale");
  });

  it("字幕自己就读不完（跟着配音走、一行太长）：页面改不了，不交回去改；是画面上另外的字挤的：点名是哪段字", () => {
    const size = { width: 1080, height: 1920 };
    // 16 个字的一行只停 1.75 秒：没有任何画面字也读不完
    const fast = [{ text: "同样多的水分子结冰以后占了更大地方", start: 0.25, end: 2 }, { text: "所以浮", start: 2, end: 3 }];
    const plain = every(3, (t) => at(t, Number.isInteger(t)));
    const own = inspectShot(plain, { size, seconds: 3, captions: fast }).filter((x) => x.type === "rushed");
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((x) => x.fixable === false)).toBe(true); // 后面一行被前面那行拖着排队，也是页面改不了的
    // 8 个字停 2 秒本来读得完，画面上另外放了一句，排队挤得读不完：这能改，要说清删哪段
    const ok = [{ text: "冰比水轻百分之九", start: 0.25, end: 2.25 }, { text: "所以浮", start: 2.25, end: 3 }];
    const crowded = every(3, (t) => at(t, Number.isInteger(t), t < 2.25 ? [big("结冰后分子排得更松")] : []));
    expect(inspectShot(every(3, (t) => at(t, Number.isInteger(t))), { size, seconds: 3, captions: ok }).map((x) => x.type)).not.toContain("rushed");
    const r = inspectShot(crowded, { size, seconds: 3, captions: ok }).filter((x) => x.type === "rushed");
    expect(r.length).toBeGreaterThan(0);
    expect(r.every((x) => x.fixable !== false)).toBe(true);
    expect(r.map((x) => x.fix).join("")).toContain("结冰后分子排得更松");
  });

  it("每镜和每拍的时长按要读的字分：画面上另外的字越多越长，和旁白重复的字不另算", () => {
    const g = musicGrid(spec, 60);
    const base = { role: "铺垫", narration: "冰结冻以后分子之间留下更多空隙", picture: "", energy: 0.5 };
    const same = { ...base, lines: ["更多空隙"], beats: [{ action: "a", line: "更多空隙", new: "a" }, { action: "b", line: "", new: "b" }] };
    const extra = { ...base, lines: ["氢键搭出开放的立体骨架"], beats: [{ action: "a", line: "氢键搭出开放的立体骨架", new: "a" }, { action: "b", line: "", new: "b" }] };
    expect(shotBars(extra, 1, g)).toBeGreaterThan(shotBars(same, 1, g));
    const plan = beatPlan(extra, shotBars(extra, 1, g), g);
    const seconds = shotBars(extra, 1, g) * g.bar;
    // 有字的第一拍分到的时间比没字的第二拍长
    expect(plan.beats[1]!.at).toBeGreaterThan(seconds - plan.beats[1]!.at);
  });
});

describe("画面要转换，不要叠加", () => {
  it("和 2 秒前比一直只变了一小块，连续超过 4.5 秒就报", () => {
    const frames: InspectFrame[] = Array.from({ length: 41 }, (_, k) => ({ t: k * 0.25, texts: [], change: 0.01, moved: 0.01, ...(k >= 8 ? { moved2: k < 36 ? 0.04 : 0.5 } : {}) }));
    expect(staticSpans(frames)).toEqual([{ from: 0, to: 8.75 }]);
    const moving = frames.map((f) => ({ ...f, moved2: f.moved2 === undefined ? undefined : 0.4 }));
    expect(staticSpans(moving)).toEqual([]);
  });
});

const ELECTRON = join(REPO_ROOT, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
const run = existsSync(ELECTRON) && process.env.AICUT_SKIP_ELECTRON !== "1" ? describe : describe.skip;
let dir = "";
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), "aicut-sound-")); });
// 先等渲染进程都退出再删临时目录（测试超时时它们可能还在跑）
afterAll(async () => { await stopMotionRenderers(); await rm(dir, { recursive: true, force: true }); });

run("本机合成声音（真实离线渲染）", () => {
  it("同一份音乐数字渲两次几乎一样（Web Audio 的渲染线程会有 1 级的舍入差），而且不是静音", { timeout: 120_000 }, async () => {
    const g = musicGrid(spec, 6);
    const prog = musicProgram(spec, 6, defaultEnergy(g.bars));
    const [a, b] = await Promise.all([renderToneAudio(prog, 6, join(dir, "a.wav")), renderToneAudio(prog, 6, join(dir, "b.wav"))]);
    const [x, y] = await Promise.all([readFile(a), readFile(b)]);
    expect(x.length).toBe(y.length);
    let n = 0, max = 0;
    for (let i = 44; i < x.length; i += 2) { const d = Math.abs(x.readInt16LE(i) - y.readInt16LE(i)); if (d) { n++; max = Math.max(max, d); } }
    expect(max).toBeLessThanOrEqual(2);
    expect(n / ((x.length - 44) / 2)).toBeLessThan(0.001);
    expect(x.length).toBeGreaterThan(48000 * 4 * 5);
    let peak = 0;
    for (let i = 44; i < x.length; i += 2) peak = Math.max(peak, Math.abs(x.readInt16LE(i)));
    expect(peak).toBeGreaterThan(3000);
  });
});
