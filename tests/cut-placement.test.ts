import { vi } from "vitest";
const env = vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? "/tmp"}/aicut-cut-placement-${process.pid}`;
  process.env.AICUT_HOME = root;
  return { root };
});
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { measureEnvelope, tierAt, type Envelope } from "../src/core/cut-points.ts";
import { Asset, US, type Project, type Word } from "../src/core/model.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";
import { callTool } from "../src/server/tools.ts";
import { buildTranscript, joinedGaps } from "../src/web/panels/transcript-model.ts";

/**
 * Cuts in speech go through Services.placeCuts: the ends move into silence, an automatic cut with an end in running
 * speech is held back, the cleanup plan tightens pauses by their sound. The sound here is synthetic (a quiet floor
 * and 220 Hz "words"); the envelope is handed in, so no file is decoded.
 */
const RATE = 16_000;
const ms = (n: number) => n * 1_000;
// [from, to, dB] in ms; everything else is the floor
const SOUND: Array<[number, number, number]> = [
  [400, 700, -20], // 好
  [900, 1200, -20], // 嗯 (a filler between pauses)
  [1400, 1700, -20], // 今天 …
  [1700, 2000, -20], // … 我们 (runs straight on from 今天)
  [2300, 2600, -20], // 聊
  [2750, 2900, -42], // a breath inside the long pause
  [3800, 4100, -20], // 剪辑
];
function synth(totalMs: number): Float32Array {
  const out = new Float32Array(Math.round((totalMs / 1000) * RATE));
  let seed = 5;
  for (let i = 0; i < out.length; i++) {
    const t = (i / RATE) * 1000;
    const part = SOUND.find(([a, b]) => t >= a && t < b);
    const amp = part ? Math.SQRT2 * 10 ** (part[2] / 20) : 0;
    out[i] = ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 1.1e-3 + amp * Math.sin((2 * Math.PI * 220 * i) / RATE);
  }
  return out;
}
/** recognised words are narrower than their sound, as the local recognition's are */
const word = (text: string, from: number, to: number): Word => ({ text, start: ms(from + 70), end: ms(to - 90) });
const WORDS = [word("好，", 400, 700), word("嗯，", 900, 1200), word("今天", 1400, 1700), word("我们", 1700, 2000), word("聊", 2300, 2600), word("剪辑。", 3800, 4100)];
const ENVELOPE: Envelope = measureEnvelope(synth(4400), RATE);

let services: Services;
let project: Project;
const ASSET = "ast_talk";

beforeAll(async () => {
  services = new Services(new ProjectStore(join(env.root, "projects")), new Jobs());
  services.envelopeOf = async (a) => (a.id === ASSET ? ENVELOPE : null);
  const p = await services.store.create("剪点");
  const asset = Asset.parse({ id: ASSET, kind: "video", name: "talk.mp4", path: "/nowhere/talk.mp4", duration: 4.4 * US, hasAudio: true, words: WORDS });
  project = (await services.store.edit(p.id, [{ type: "addAssets", assets: [asset] }, { type: "addClip", trackKind: "video", clip: { assetId: ASSET, start: 0, duration: 4.4 * US, in: 0 } }], { author: "user", label: "放素材" })).project;
});
afterAll(() => rm(env.root, { recursive: true, force: true }));

/** the source ranges the main picture still plays */
const kept = (p: Project) => p.tracks.find((t) => t.kind === "video")!.clips.map((c) => [c.in, c.in + c.duration * c.speed]);

describe("Services.placeCuts", () => {
  it("moves a deleted word's ends into the silence around its sound", async () => {
    const w = WORDS[1]!;
    const { cuts, held } = await services.placeCuts(project, [{ assetId: ASSET, start: w.start, end: w.end }], "auto");
    expect(held).toEqual([]);
    expect(cuts[0]!.start).toBeLessThanOrEqual(ms(900) - ms(20));
    expect(cuts[0]!.end).toBeGreaterThanOrEqual(ms(1200) + ms(20));
    expect([tierAt(ENVELOPE, cuts[0]!.start), tierAt(ENVELOPE, cuts[0]!.end)]).toEqual(["silence", "silence"]);
  });

  it("holds back an automatic cut whose end runs into speech, but makes one someone chose", async () => {
    const w = WORDS[3]!; // 我们: starts straight after 今天
    const auto = await services.placeCuts(project, [{ assetId: ASSET, start: w.start, end: w.end }], "auto");
    expect(auto.cuts).toEqual([]);
    expect(auto.held[0]!.tiers[0]).toBe("speech");
    const chosen = await services.placeCuts(project, [{ assetId: ASSET, start: w.start, end: w.end }], "user");
    expect(chosen.held).toEqual([]);
    // the end in running speech stays where it was; the end in silence moves out of the word's tail
    expect(chosen.cuts[0]!.start).toBe(w.start);
    expect(chosen.cuts[0]!.end).toBeGreaterThanOrEqual(ms(2000) + ms(20));
  });

  it("leaves cuts alone when there is no sound to measure", async () => {
    const { cuts } = await services.placeCuts(project, [{ assetId: "ast_other", start: 1, end: 2 }], "auto");
    expect(cuts).toEqual([{ assetId: "ast_other", start: 1, end: 2 }]);
  });
});

describe("cleanup plan", () => {
  it("tightens the long pause inside its longest quiet stretch and keeps the filler's cut in silence", async () => {
    const plan = await services.cleanSpeechPlan(project.id, { detectRetakes: false });
    const pause = plan.find((s) => s.kind === "pause")!;
    // the breath (2750–2900) stays: the cut is in the quiet after it, 125 ms from either end of that stretch
    expect(pause.start).toBeGreaterThanOrEqual(ms(2900) + ms(115));
    expect(pause.end).toBeLessThanOrEqual(ms(3800) - ms(115));
    expect(pause.action).toBe("delete");
    const filler = plan.find((s) => s.kind === "filler")!;
    expect(filler.action).toBe("delete");
    expect(filler.start).toBeLessThanOrEqual(ms(880));
    expect(filler.end).toBeGreaterThanOrEqual(ms(1220));
  });
});

describe("AI cuts", () => {
  it("cut_transcript cuts what has room and reports what it held back", async () => {
    const p = await services.store.create("剪点·AI");
    const asset = Asset.parse({ id: ASSET, kind: "video", name: "talk.mp4", path: "/nowhere/talk.mp4", duration: 4.4 * US, hasAudio: true, words: WORDS });
    await services.store.edit(p.id, [{ type: "addAssets", assets: [asset] }, { type: "addClip", trackKind: "video", clip: { assetId: ASSET, start: 0, duration: 4.4 * US, in: 0 } }], { author: "user", label: "放素材" });
    const r = await callTool("cut_transcript", { projectId: p.id, phrases: ["嗯", "我们"] }, { author: "codex", services }) as { cuts: number; held?: Array<{ why: string }> };
    expect(r.cuts).toBe(1);
    expect(r.held).toHaveLength(1);
    const after = kept(await services.store.get(p.id));
    // 嗯 is gone with its whole sound; 我们 is still there
    expect(after.some(([a, b]) => a! < ms(1000) && b! > ms(1000))).toBe(false);
    expect(after.some(([a, b]) => a! <= ms(1800) && b! >= ms(1900))).toBe(true);
  });

  it("edit_timeline places a cutSource the AI writes by hand, and a user's stays as written", async () => {
    const w = WORDS[1]!;
    const make = async () => {
      const p = await services.store.create("剪点·手写");
      const asset = Asset.parse({ id: ASSET, kind: "video", name: "talk.mp4", path: "/nowhere/talk.mp4", duration: 4.4 * US, hasAudio: true, words: WORDS });
      await services.store.edit(p.id, [{ type: "addAssets", assets: [asset] }, { type: "addClip", trackKind: "video", clip: { assetId: ASSET, start: 0, duration: 4.4 * US, in: 0 } }], { author: "user", label: "放素材" });
      return p.id;
    };
    const op = { type: "cutSource", assetId: ASSET, ranges: [{ start: w.start / US, end: w.end / US }] };
    const ai = await make();
    await callTool("edit_timeline", { projectId: ai, label: "删嗯", ops: [op] }, { author: "claude", services });
    const [first, second] = kept(await services.store.get(ai));
    expect(first![1]).toBeLessThanOrEqual(ms(900) - ms(20));
    expect(second![0]).toBeGreaterThanOrEqual(ms(1200) + ms(20));
    const user = await make();
    await callTool("edit_timeline", { projectId: user, label: "删嗯", ops: [op] }, { author: "user", services });
    const [u1, u2] = kept(await services.store.get(user));
    expect([u1![1], u2![0]]).toEqual([w.start, w.end]);
  });
});

describe("a cut someone chose in running speech", () => {
  it("is made as chosen, and its seam carries the mark in the transcript", async () => {
    const p = await services.store.create("剪点·连读处");
    const asset = Asset.parse({ id: ASSET, kind: "video", name: "talk.mp4", path: "/nowhere/talk.mp4", duration: 4.4 * US, hasAudio: true, words: WORDS });
    await services.store.edit(p.id, [{ type: "addAssets", assets: [asset] }, { type: "addClip", trackKind: "video", clip: { assetId: ASSET, start: 0, duration: 4.4 * US, in: 0 } }], { author: "user", label: "放素材" });
    const w = WORDS[3]!; // 我们: runs straight on from 今天, so the cut's start has no pause to land in
    const r = await services.applyCuts(p.id, [{ assetId: ASSET, start: w.start, end: w.end }], { author: "user", label: "删除文字：我们" });
    expect(r.held).toEqual([]);
    const [before, after] = kept(r.project);
    expect(before![1]).toBe(w.start);
    expect(after![0]).toBeGreaterThanOrEqual(ms(2000) + ms(20));
    const seams = await services.speechSeams(p.id);
    expect(seams).toHaveLength(1);
    expect(seams[0]!.left.tier).toBe("speech");
    const items = buildTranscript(r.project);
    const gap = items.flatMap((i) => (i.type === "gap" ? [i.g] : [])).find((g) => g.assetId === ASSET && Number.isFinite(g.at))!;
    expect(joinedGaps(items, seams).get(gap.key)).toEqual({ at: seams[0]!.at, side: "before" });
  });
});
