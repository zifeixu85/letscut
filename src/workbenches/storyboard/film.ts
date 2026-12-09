import { createHash } from "node:crypto";
import { US, type Asset, type Clip, type Project } from "../../core/model.ts";
import type { OpInput } from "../../core/ops.ts";
import type { MusicGrid } from "../../core/motion/music.ts";
import { sfxInfo, type SfxEvent, type SfxId } from "../../core/motion/sfx.ts";
import type { ShotResult, ShotSpec } from "../../core/storyboard/contract.ts";
import { FILM_TRANSITIONS, SOUND_NAME, filmFailedText, fitClip, halfBeat, transitionId, isLanding, isTurn, newId, round1, vibeOf, withChat, type Piece, type Shot, type Sound, type Storyboard } from "../../core/storyboard/model.ts";
import { filmEnergy, planFilm, type Planned } from "./plan.ts";
import type { CheckupReport } from "../../core/checkup/model.ts";
import type { ReasoningEffort } from "../../core/agent-effort.ts";
import { MAX_DURATION, MIN_DURATION, transitionType } from "../../core/transitions/catalog.ts";
import { renderJob } from "../../server/exports.ts";
import { beatPlan, snapToGrid } from "../../server/motion/film3.ts";
import type { VibeDirection, VibeShot } from "../../server/motion/film-ai.ts";
import { renderCodeShot, type CodeShotOptions } from "../../server/motion/shot.ts";
import { musicGainFor, renderMusic, sfxFile, speechGap } from "../../server/motion/sound.ts";
import { renderVibeShot, renderVibeStill } from "../../server/motion/vibe-shot.ts";
import { localVoice, systemVoice, type Voiced } from "../../server/motion/voice.ts";
import { defineKinds } from "../../server/base/tasks/kinds.ts";
import { INTERRUPTED_TEXT, type TaskContext, type TaskView } from "../../server/base/tasks/types.ts";
import type { Job, Services } from "../../server/services.ts";
import { lastFrame } from "./last-frame.ts";
import { pool, SHOTS_AT_ONCE, shotEnded, shotStage, shotStarted, type ShotStep } from "./progress.ts";
import { lastStep, stepLog } from "./steplog.ts";
import { jobOf, openShotTask, openTask, producingTask, runnerOf, SB, type BoardKey } from "./tasks.ts";
import { expectOf, recordTiming, type Expect } from "./timings.ts";
import { bareClip, cutTransition, cutsOff, handPlaced, matchHand, othersOn, withoutClips, type Placed } from "./timeline.ts";
import { boards } from "../../server/storyboard/store.ts";
import { userBrief } from "./vibe.ts";

/**
 * 三步里的「成片」（里程碑）：声音先行，音乐当时钟，照代码动画会话的整片流程（film3 的 makeVibeFilm），但结果是一个普通项目，
 * 能在剪辑台打开——画面、音乐、音效、配音、旁白字幕各占一条轨。
 *
 * 1. 每镜的旁白用本机免费声音读一遍（只有音乐的版本也读：拿字的时间做字幕，两种声音的画面一样长，换声音不用重渲）。
 * 2. 每镜几小节：配音放得下、每个节拍读得完（shotBars，按半小节取整），整片最后多一小节让音乐收尾。
 * 3. 背景音乐按整片长度和每小节的强度本机合成（renderMusic）。
 * 4. 每镜画面：代码动画会话的 renderVibeShot（出错时退回 renderCodeShot），内容没变的镜头不重做。
 * 5. 放进项目：画面、音乐、音效（卡十六分音符）、配音（只有音乐时这一轨静音）、旁白字幕（第一句从 0 秒起）。
 * 6. 导出成片，跑出片体检。
 * 都只花 token 和本机算力，不花积分。
 */

/** 配音在一镜里晚开始一点（第一个构图先站住），和 film3 一样 */
export const FILM_VOICE_LEAD = 0.25;
/** 同时做几镜画面（和 film3 的整片流程一样） */
/** 配音版里音效比只有音乐时轻一点（film3） */
const VOICE_SFX_DB = -3;

const us = (s: number) => Math.round(s * US);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 200);
const db = (x: number) => Math.round(10 ** (x / 20) * 1000) / 1000;

export interface VibeShotInput {
  projectId: string; storyboardId: string; shotId: string;
  topic: string;
  oneThing: { core: string; takeaway: string; example: string };
  direction: VibeDirection;
  style: NonNullable<Storyboard["style"]>;
  script: VibeShot[];
  index: number;
  bars: number; grid: MusicGrid;
  size: { width: number; height: number }; fps?: number;
  voice: { chars: Voiced["chars"]; offset: number };
  captions?: boolean;
  userBrief?: string;
  previous?: { assetId: string };
  /** 写页面、改页面、复查的思考强度（代码动画会话 4876f1f）；不给是默认 */
  effort?: ReasoningEffort;
  /** 不沿用做好的，重做（「用更细的再做一次」） */
  force?: boolean;
  /** false：不复查（开头小样只要快） */
  reviewer?: false;
  signal?: AbortSignal;
  /** stage：第几轮（共几轮）、在干什么（代码动画会话 eee81b7 起带） */
  onProgress?: (p: number, message: string, stage?: { round: number; of: number; step: ShotStep }) => void;
}
export interface VibeShotOutput { result: ShotResult; sfx: SfxEvent[]; hook?: { guess: string; stay: number; ok: boolean; problem: string; retried?: boolean } }
export type RenderVibeShot = (services: Services, x: VibeShotInput) => Promise<VibeShotOutput>;

/** 做每镜画面的函数：代码动画会话的 renderVibeShot，出错时退回 renderCodeShot；测试可以换掉 */
export const filmSource = {
  vibe: (): RenderVibeShot | null => renderVibeShot as unknown as RenderVibeShot,
  /** 一镜的示意图（代码动画会话的 renderVibeStill：写一次页面、渲一帧，有硬伤不交图，页面留给动画接着做） */
  still: renderVibeStill as typeof renderVibeStill,
  code: renderCodeShot as (services: Services, spec: ShotSpec, signal?: AbortSignal, opts?: CodeShotOptions) => Promise<ShotResult>,
  voice: localVoice as (text: string, o?: { voice?: string; signal?: AbortSignal }) => Promise<Voiced>,
  systemVoice: systemVoice as (prefer?: string) => Promise<string>,
  music: renderMusic as typeof renderMusic,
  sfxFile: sfxFile as typeof sfxFile,
  speechGap: speechGap as typeof speechGap,
};

/** 这一镜画面的内容指纹：没变就不重做 */
function shotKey(b: Storyboard, p: Planned, i: number, size: { width: number; height: number }): string {
  return createHash("sha1").update(JSON.stringify({
    // the neighbours are not in it: a changed shot fits itself to them, the others are not drawn again for it
    v: 1, vibe: p.vibe, bars: p.bars, bpm: b.music?.bpm, style: b.style, size, opening: i === 0, voice: p.voice?.text ?? "",
    renderer: filmSource.vibe() ? "vibe" : "code",
  })).digest("hex").slice(0, 16);
}

/** renderVibeShot 出错时：用 renderCodeShot 做一镜（风格、字的时间、必须读到的字、方向都交过去），音效只有换镜 */
async function codeFallback(services: Services, b: Storyboard, p: Planned, i: number, grid: MusicGrid, size: { width: number; height: number; fps: number }, signal: AbortSignal, onProgress: (m: string) => void): Promise<VibeShotOutput> {
  const plan = beatPlan(p.vibe, p.bars, grid);
  const d = b.directions[b.chosen ?? 0];
  const spec: ShotSpec = {
    projectId: b.projectId, storyboardId: b.id, shotId: p.shot.id, index: i + 1, method: "code", seconds: p.seconds,
    width: size.width, height: size.height, fps: size.fps,
    picture: `${p.shot.mood ? `【${p.shot.mood}】` : ""}${p.shot.picture}${isLanding(p.shot) ? "（落点：最后一个节拍的画面停住，留给观众感受）" : ""}`,
    narration: p.shot.narration,
    beats: plan.beats.map((x) => ({ at: x.at, words: x.line ?? "", mustSee: x.action.slice(0, 120) })),
    style: b.brief.style,
    ...(i === 0 ? { isOpening: true } : {}),
  };
  const result = await filmSource.code(services, spec, signal, {
    ...(b.style ? { style: b.style } : {}),
    ...(p.voice ? { voice: { chars: p.voice.chars, offset: FILM_VOICE_LEAD } } : {}),
    mustRead: plan.mustRead,
    topic: b.brief.topic,
    ...(d ? { direction: { name: d.name, oneLine: d.oneLine, beats: d.beats } } : {}),
    captions: false,
    onProgress: (_x, m) => onProgress(m),
  });
  return { result, sfx: i > 0 ? [{ at: 0, id: "whoosh", why: "换镜" }] : [] };
}

/** 一镜画面：内容没变直接用；变了就做（renderVibeShot 出错时退回 renderCodeShot，并在自查里写明） */
async function makeShot(services: Services, b: Storyboard, plan: { planned: Planned[]; grid: MusicGrid }, i: number, size: { width: number; height: number; fps: number }, signal: AbortSignal, report: (m: string) => void, shot: Shot = plan.planned[i]!.shot, how: ShotHow = {}): Promise<{ piece: Piece; sfx: SfxEvent[]; hook?: VibeShotOutput["hook"]; reused: boolean }> {
  const p = plan.planned[i]!;
  const key = shotKey(b, p, i, size);
  const assets = (await services.store.get(b.projectId)).assets;
  if (!how.force && shot.clip.key === key && shot.clip.assetId && assets.some((a) => a.id === shot.clip.assetId) && !shot.stale.includes("clip") && shot.clip.status !== "failed") {
    return { piece: shot.clip, sfx: (shot.sfx ?? []) as SfxEvent[], reused: true };
  }
  const vibe = filmSource.vibe();
  const d = b.directions[b.chosen ?? 0];
  let out: VibeShotOutput;
  let fellBack = "";
  if (vibe && d && b.oneThing && b.style) {
    try {
      out = await vibe(services, {
        projectId: b.projectId, storyboardId: b.id, shotId: p.shot.id, topic: b.brief.topic, oneThing: b.oneThing,
        direction: d as unknown as VibeDirection, style: b.style, script: plan.planned.map((x) => x.vibe), index: i,
        bars: p.bars, grid: plan.grid, size: { width: size.width, height: size.height }, fps: size.fps,
        voice: { chars: p.voice?.chars ?? [], offset: FILM_VOICE_LEAD }, captions: false, userBrief: userBrief(b), signal,
        // made again from scratch (用更细的再做一次): not the last page re-rendered
        ...(how.force ? { force: true } : shot.clip.assetId && !shot.stale.includes("clip") ? { previous: { assetId: shot.clip.assetId } } : {}),
        ...(how.effort ? { effort: how.effort } : {}),
        onProgress: (_x, m, stage) => { shotStage(b.id, p.shot.id, stage); report(m); },
      });
    } catch (e) {
      if (signal.aborted) throw e;
      console.error(`storyboard film: renderVibeShot failed for shot ${i + 1}`, e);
      fellBack = `讲解片画法这次出错（${errText(e).slice(0, 80)}），改用通用画法`;
      out = await codeFallback(services, b, p, i, plan.grid, size, signal, report);
    }
  } else {
    out = await codeFallback(services, b, p, i, plan.grid, size, signal, report);
  }
  const findings = [...(fellBack ? [{ what: fellBack, kind: "observed" as const }] : []), ...(out.result.review?.findings ?? [])];
  const piece: Piece = {
    status: "ok", assetId: out.result.assetId, key, at: new Date().toISOString(), n: (shot.clip.n ?? 0) + 1, ...(how.effort ? { effort: how.effort } : {}),
    review: { ...out.result.review, findings }, ...(out.result.review?.sheet ? { sheet: out.result.review.sheet } : {}),
  };
  return { piece, sfx: out.sfx, ...(out.hook ? { hook: out.hook } : {}), reused: false };
}

/** 文件导进项目（只加素材；同一个文件只导一次） */
async function assetFor(services: Services, projectId: string, path: string, role: NonNullable<Asset["role"]>): Promise<Asset> {
  const known = (await services.store.get(projectId)).assets.find((a) => a.path === path);
  if (known) return known;
  const made = (await services.importMedia(projectId, [path], { place: false, keepCanvas: true, transcribe: false, role, author: "system", tags: ["分镜"] })).assets[0];
  if (!made) throw new Error(`导入不了：${path}`);
  return made;
}

/** 配音素材带上旁白每个字的时间（字幕从这里来，和旁白一字不差） */
export async function voiceAsset(services: Services, projectId: string, v: Voiced): Promise<Asset> {
  const a = await assetFor(services, projectId, v.file, "voice");
  if (a.words?.length) return a;
  const chars = Array.from(v.text);
  const words = chars.map((c, k) => ({ text: c, start: us(v.chars[k]?.start ?? 0), end: us(v.chars[k]?.end ?? v.chars[k]?.start ?? 0) })).filter((w) => w.end >= w.start);
  await services.store.edit(projectId, [{ type: "updateAsset", assetId: a.id, patch: { words } }], { author: "system", label: "分镜：配音的字" });
  return (await services.store.get(projectId)).assets.find((x) => x.id === a.id)!;
}

type Hook = NonNullable<Storyboard["opening"]>;

/**
 * 把画面、音乐、音效、配音、字幕放进项目，拿掉上一版成片的片段（用户自己加的不动），分镜上记下成片：
 * 一次编辑，一步撤销（撤销就回到没出片时的样子）。画面和配音片段标着是哪一镜（Clip.shotId）。
 * 时间线上已经手放了这条分镜的镜头（timeline.ts）：keep 在它们上面补——画面留在原处（放的是这一镜旧动画的换成新的），
 * 已有字幕、音乐就不再放，音效和配音跟着每镜在时间线上的实际位置；fresh 先拿掉手放的画面和字幕再照常放。
 * 两种都不再加第二段音乐（时间线上已有音乐就用它）。
 */
async function placeFilm(services: Services, b: Storyboard, plan: { planned: Planned[]; grid: MusicGrid; total: number }, music: string, hook: Hook | undefined, report: (x: number, m: string) => void, mode?: Placed, others?: "replace"): Promise<{ board: Storyboard; sfx: number; notes: string[] }> {
  const voiced = b.compose.sound === "voice";
  // 「换掉时间线上的」: another film there goes first (this same undo step) and does not count as put there by hand
  const p0 = await services.store.get(b.projectId);
  const gone = others === "replace" ? othersOn(b, p0)?.clipIds ?? [] : [];
  const p = withoutClips(p0, gone);
  const ops: OpInput[] = [];
  const placed: string[] = [];
  const adopted: string[] = [];
  const notes: string[] = [];
  const add = (trackKind: "video" | "music" | "sfx" | "voice", clip: Extract<OpInput, { type: "addClip" }>["clip"]) => {
    const id = newId("clp");
    ops.push({ type: "addClip", trackKind, clip: { ...clip, id } });
    placed.push(id);
  };
  const hand = handPlaced(b, p);
  if (gone.length) { ops.push({ type: "removeClips", clipIds: gone }); notes.push(`拿掉了时间线上不是这份分镜做的 ${gone.length} 段（可以撤销）`); }
  const byShot = mode === "keep" ? matchHand(plan.planned.map((x) => ({ id: x.shot.id, start: us(x.start), duration: us(x.seconds) })), hand.pictures) : new Map<string, Clip[]>();
  if (mode === "fresh" && (hand.pictures.length || hand.captions.length)) {
    ops.push({ type: "removeClips", clipIds: [...hand.pictures.map((x) => x.clip.id), ...hand.captions.map((c) => c.id)] });
    notes.push(`拿掉了时间线上手放的 ${hand.pictures.length} 段画面${hand.captions.length ? `、${hand.captions.length} 条字幕` : ""}，重新排`);
  }
  // the transition from each shot to the next (half a beat, on the cut; none after the last shot)
  const trans = filmTransition(b);
  const firstPicture = ops.length;
  // where each shot is on the timeline (µs): where it was put by hand, or where the film puts it
  const starts = new Map<string, number>();
  // the clips put by hand are laid out again (same ids, same tracks): a shot whose newer animation is longer or shorter
  // than the older one there plays in full, and everything put by hand after it moves along with it (nothing cut, no gap)
  const relaid: Array<{ clip: Clip; trackId: string }> = [];
  const trackOf = (clipId: string) => p.tracks.find((t) => t.clips.some((c) => c.id === clipId))!.id;
  let offset = 0;
  let swapped = 0;
  const order = plan.planned.map((x, i) => ({ x, i, theirs: byShot.get(x.shot.id) }))
    .sort((u, v) => (u.theirs?.[0]?.start ?? us(u.x.start)) - (v.theirs?.[0]?.start ?? us(v.x.start)));
  const shiftOf = new Map<string, number>();
  // the transition goes after every shot but the last one on the timeline (where it really is, not its number in the
  // plan: shots put by hand can be in another order); one the user switched off (停用) stays off
  const lastId = order.at(-1)?.x.shot.id;
  const off = cutsOff(b, p);
  const onward = (shotId: string) => (trans && shotId !== lastId ? { transition: cutTransition(trans, off.has(shotId)) } : {});
  for (const { x, i, theirs } of order) {
    const shot = b.shots.find((s) => s.id === x.shot.id)!;
    const asset = p.assets.find((a) => a.id === shot.clip.assetId);
    if (!asset) throw new Error(`第 ${i + 1} 镜还没有画面`);
    if (theirs?.length) {
      // put there by hand: it stays where it was (moved along by what changed before it); an older animation of this
      // shot shows the new one, at the new one's own length
      const [main, ...rest] = theirs;
      const before = offset;
      const fresh = main!.assetId !== asset.id;
      const duration = fresh ? asset.duration : main!.duration;
      if (fresh) swapped++;
      offset += duration - main!.duration;
      shiftOf.set(shot.id, before);
      const last = rest.length ? rest.at(-1)! : main!;
      // the transitions they carried are dropped first (a held frame added since, a cut chosen since): only the shot's
      // last clip carries one, into the next shot
      relaid.push({ trackId: trackOf(main!.id), clip: { ...bareClip(main!), start: main!.start + before, duration, ...(fresh ? { assetId: asset.id, in: 0, speed: 1 } : {}), shotId: shot.id, ...(last === main ? onward(shot.id) : {}) } });
      for (const c of rest) relaid.push({ trackId: trackOf(c.id), clip: { ...bareClip(c), start: c.start + offset, ...(c === last ? onward(shot.id) : {}) } });
      adopted.push(...theirs.map((c) => c.id));
      starts.set(shot.id, main!.start + before);
      continue;
    }
    const start = us(x.start) + offset;
    starts.set(shot.id, start);
    const need = us(x.seconds);
    const fit = asset.kind === "image" ? { speed: 1, hold: 0, rerender: false } : fitClip(asset.duration / US, x.seconds, "code");
    const speed = fit.rerender ? 1 : fit.speed;
    const main = asset.kind === "image" ? need : Math.min(need, Math.floor(asset.duration / speed));
    // the last shot holds its last frame for the closing bar (the music ends there); a shot a little short does too
    const hold = need - main + (i === plan.planned.length - 1 ? us(plan.total - (x.start + x.seconds)) : 0);
    const held = hold > 40_000 && asset.kind === "video";
    add("video", { assetId: asset.id, start, duration: main, in: 0, speed, volume: 0, fit: "cover", label: `第${i + 1}镜`, shotId: shot.id, ...(held ? {} : onward(shot.id)) });
    if (held) {
      const still = await lastFrame(services, b.projectId, asset, shot.id);
      add("video", { assetId: still.id, start: start + main, duration: hold, fit: "cover", label: `第${i + 1}镜（停住）`, shotId: shot.id, ...onward(shot.id) });
    }
  }
  // captions put by hand move with their shot
  const shotOfLine = new Map(b.shots.map((s) => [s.narration.trim(), s.id]));
  if (mode === "keep" && hand.captions.length && offset !== 0) {
    for (const c of hand.captions) relaid.push({ trackId: trackOf(c.id), clip: { ...c, start: c.start + (shiftOf.get(shotOfLine.get(c.text!.trim()) ?? "") ?? 0) } });
  }
  // laid out again before the film's own pictures go in (so these find their tracks free)
  if (relaid.length) ops.splice(firstPicture, 0, { type: "removeClips", clipIds: relaid.map((r) => r.clip.id) }, ...relaid.map((r): OpInput => ({ type: "addClip", trackId: r.trackId, clip: r.clip })));
  if (byShot.size) notes.push(`时间线上手放的 ${byShot.size} 镜画面留在原处${swapped ? `，其中 ${swapped} 镜换成了新做的动画` : ""}，在它们上面补`);
  const at0 = (shotId: string) => (starts.get(shotId) ?? 0) / US;
  report(0.86, "放音乐和音效");
  const voices = plan.planned.filter((x) => x.voice).map((x) => ({ at: at0(x.shot.id) + FILM_VOICE_LEAD, file: x.voice!.file }));
  if (hand.music.length) {
    // music the user (or the AI) put there already: not a second one on top
    notes.push("时间线上已经有音乐，没再加配乐");
  } else {
    const bed = await assetFor(services, b.projectId, music, "music");
    // with a voice the music sits about 14 dB under it (measured, as film3 does); without, it plays as written
    let musicDb = 0;
    if (voiced && voices.length) musicDb = musicGainFor(await filmSource.speechGap({ seconds: plan.total, music, voices }));
    add("music", { assetId: bed.id, start: 0, duration: Math.min(bed.duration, us(plan.total)), volume: db(musicDb), label: "背景音乐" });
  }
  // each shot's effects where that shot is on the timeline
  const sfx = snapToGrid(plan.planned.flatMap((x) => {
    const s = b.shots.find((y) => y.id === x.shot.id)!;
    return ((s.sfx ?? []) as SfxEvent[]).map((e) => ({ ...e, at: +(e.at + at0(x.shot.id)).toFixed(3) }));
  }), plan.grid).sort((x, y) => x.at - y.at);
  const files = new Map<SfxId, Asset>();
  for (const e of sfx) {
    if (!files.has(e.id)) files.set(e.id, await assetFor(services, b.projectId, await filmSource.sfxFile(e.id), "sfx"));
    const a = files.get(e.id)!;
    const room = us(plan.total) - us(e.at);
    if (room <= 40_000) continue;
    const gain = (e.gain ?? sfxInfo(e.id)?.gain ?? 0) + (voiced ? VOICE_SFX_DB : 0);
    add("sfx", { assetId: a.id, start: us(e.at), duration: Math.min(a.duration, room), volume: Math.min(4, db(gain)), label: e.why?.slice(0, 30) || e.id });
  }
  report(0.9, "放配音和旁白字幕");
  for (const x of plan.planned) {
    if (!x.voice) continue;
    const a = await voiceAsset(services, b.projectId, x.voice);
    add("voice", { assetId: a.id, start: us(at0(x.shot.id) + FILM_VOICE_LEAD), duration: a.duration, volume: 1, label: x.shot.narration.slice(0, 20), shotId: x.shot.id });
  }
  const theirCaptions = mode === "keep" && hand.captions.length > 0;
  if (theirCaptions) {
    adopted.push(...hand.captions.map((c) => c.id));
    notes.push("时间线上已经有旁白字幕，没再加");
  } else {
    ops.push({ type: "setCaptionTemplate", id: "marker" });
    ops.push({ type: "generateCaptions" });
  }
  // the previous film's clips, read just before the edit: the user may have deleted some of them meanwhile
  const present = new Set((await services.store.get(b.projectId)).tracks.flatMap((t) => t.clips.map((c) => c.id)));
  const previous = (await boards().get(b.id)).compose.clipIds.filter((x) => present.has(x));
  if (previous.length) ops.unshift({ type: "removeClips", clipIds: previous });
  const at = new Date().toISOString();
  const board = await boards().update(b.id, (cur) => ({
    ...cur,
    // what was put there by hand belongs to the film now: the next film replaces it with the rest
    // the transition used is kept: the next film is made the same way unless the user picks another
    compose: { ...cur.compose, transition: transitionId(cur), clipIds: [...cur.compose.clipIds.filter((x) => !previous.includes(x) && present.has(x)), ...placed, ...adopted], at },
    film: { at, seconds: plan.total, music, sfx: sfx.length, ...(hook ? { hook } : {}), notes, sound: cur.compose.sound },
  }), { label: "分镜：生成成品", ops });
  const now = await services.store.get(b.projectId);
  const mine = new Set(placed);
  const after: OpInput[] = [];
  // the first frame is the cover: the first line is on screen from 0 s
  const first = theirCaptions ? undefined : now.tracks.find((t) => t.kind === "caption")?.clips.slice().sort((x, y) => x.start - y.start)[0];
  if (first && first.start > 0 && first.start <= 600_000) after.push({ type: "updateClip", clipId: first.id, patch: { start: 0, duration: first.duration + first.start } });
  // music only: the voice is read for the captions' timing, its track stays silent
  for (const t of now.tracks.filter((x) => x.kind === "voice" && x.clips.some((c) => mine.has(c.id)))) after.push({ type: "updateTrack", trackId: t.id, patch: { muted: !voiced } });
  if (after.length) await services.store.edit(b.projectId, after, { author: "system", label: "分镜：字幕从 0 秒起、声音" });
  return { board, sfx: sfx.length, notes };
}

/** 镜头之间的转场：转场会话的转场库（core/transitions），半拍长，硬切时没有 */
export function filmTransition(b: Pick<Storyboard, "compose" | "film" | "music">): { type: string; duration: number } | undefined {
  const id = transitionId(b);
  if (id === "cut" || !b.music || !transitionType(id)) return undefined;
  return { type: id, duration: Math.min(MAX_DURATION, Math.max(MIN_DURATION, halfBeat(b.music.bpm))) };
}

/** 出片体检的结果收成几句话 */
function checkupLines(c: CheckupReport | undefined): NonNullable<NonNullable<Storyboard["film"]>["checkup"]> | undefined {
  if (!c) return undefined;
  const line = (f: CheckupReport["must"][number]) => `${f.title}：${f.detail}`.slice(0, 300);
  return { ok: c.ok, must: c.must.slice(0, 12).map(line), suggest: c.suggest.slice(0, 12).map(line), numbers: (c.numbers ?? []).slice(0, 12).map((n) => `${n.name} ${n.value}${n.reference ? `（参考 ${n.reference}）` : ""}`.slice(0, 200)) };
}

/** 导出成片并跑出片体检，结果写回分镜 */
async function exportFilm(services: Services, id: string, signal: AbortSignal): Promise<{ path?: string; checkup?: CheckupReport }> {
  const b = await boards().get(id);
  const job = await renderJob(services, b.projectId, "final");
  const done = await services.jobs.wait(job.id, 3 * 60 * 60_000);
  if (signal.aborted) throw new Error("停下了");
  if (done.status === "error") throw new Error(`导出成片：${done.message ?? "失败"}`);
  const r = done.result as { path?: string; qa?: { ok: boolean }; checkup?: CheckupReport } | undefined;
  return { ...(r?.path ? { path: r.path } : {}), ...(r?.checkup ? { checkup: r.checkup } : {}) };
}

interface Drawn { plan: ReturnType<typeof planFilm>; voiceName: string | null; made: number; hook?: VibeShotOutput["hook"] }

/**
 * 怎么做一镜的动画：思考强度、要不要从头重做。单做一镜、改了以后重做都用低思考（同一镜默认约 11 分钟、
 * 低思考约 3.4 分钟，剩的问题一样多，画面略空）；整片第一次做每镜照旧默认思考。不满意可以「用更细的再做一次」（默认思考，从头做）。
 */
export interface ShotHow { effort?: ReasoningEffort; force?: boolean }

/**
 * 生成成品时每镜怎么做：第一次生成成品照旧默认思考；做出过成片以后再生成（只重做改过的镜头）、做过动画的镜头重做，都用低思考。
 * 整条重写过的镜头不带原来的动画（keepMade），所以按「做出过成片」认，不按这一镜有没有动画认。
 */
export const filmHow = (b: Pick<Storyboard, "film">) => (s: Pick<Shot, "clip">): ShotHow => (b.film || s.clip.assetId ? { effort: "low" } : {});

/** 单做一镜：低思考；更细的那次是默认思考、从头做 */
export const singleHow = (fine: boolean): ShotHow => (fine ? { force: true } : { effort: "low" });

/** 一镜大约要多久（按这台电脑最近实际用时，没有记录按默认范围） */
export const shotExpect = (how: ShotHow): Promise<Expect> => expectOf(how.effort === "low" ? "shot-low" : "shot-fine");

/**
 * 每镜的动画（成片的前一半）：本机声音读旁白拿字的时间 → 按半小节定长 → 逐镜做动画（内容没变的直接用；有示意图的，
 * 从示意图那一页接着做）。only：只做这几镜（单独做一镜时），别的镜头不读旁白、不改长度。from / to：进度条占哪一段。
 */
export async function drawShots(services: Services, id: string, signal: AbortSignal, report: (x: number, m: string) => void, from = 0, to = 1, only?: ReadonlySet<string>, howOf?: (s: Shot) => ShotHow): Promise<Drawn> {
  const at = (x: number) => from + (to - from) * x;
  const wanted = (shotId: string) => !only || only.has(shotId);
  const b = await boards().get(id);
  const how0 = howOf ?? filmHow(b);
  // 1. every line read once by the computer's own voice (free): it times the captions and sets each shot's length
  report(at(0.02), "用本机声音读旁白，拿每个字的时间");
  const voiceName = await filmSource.systemVoice(b.compose.voice).catch(() => null);
  if (!voiceName && b.compose.sound === "voice") throw new Error("这台电脑没有中文系统声音：在「系统设置 › 辅助功能 › 朗读内容」里添加（要下载），或改回「只有音乐」");
  const voices: Array<Voiced | null> = [];
  for (const s of b.shots) {
    if (signal.aborted) throw new Error("停下了");
    voices.push(voiceName && wanted(s.id) && s.narration.trim() ? await filmSource.voice(s.narration.trim(), { voice: voiceName, signal }) : null);
  }
  // 2. bars per shot (a shot's bars depend on its own line only: one shot made alone gets the length the film gives it)
  const plan = planFilm(b.shots, voices, b.music!);
  const mine = plan.planned.map((_, i) => i).filter((i) => wanted(plan.planned[i]!.shot.id));
  report(at(0.08), only ? `第 ${mine.map((i) => i + 1).join("、")} 镜，${mine.map((i) => plan.planned[i]!.bars).join("+")} 小节` : `${plan.planned.length} 镜，${plan.planned.map((x) => x.bars).join("+")} 小节，共 ${plan.total.toFixed(1)} 秒`);
  await boards().update(id, (cur) => ({ ...cur, shots: cur.shots.map((s) => { const x = plan.planned.find((y) => y.shot.id === s.id); return x && wanted(s.id) ? { ...s, bars: x.bars, seconds: round1(x.seconds) } : s; }) }), { label: "分镜：做每镜的动画" });
  // 3. each shot's picture (the same content is used as it is)
  const p = await services.store.get(b.projectId);
  const size = { width: p.settings.width, height: p.settings.height, fps: p.settings.fps };
  let done = 0;
  let failed = 0;
  let made = 0;
  let hook: VibeShotOutput["hook"];
  // three at a time, as film3 does: each shot is mostly the local AI writing and checking, the rendering is short
  await pool(mine, SHOTS_AT_ONCE, async (i) => {
    if (signal.aborted) return;
    const label = `第 ${i + 1} 镜`;
    const shotId = plan.planned[i]!.shot.id;
    // the user set this shot off on its own: wait for it, then it is used as it is (or made here if it did not finish)
    const single = only ? undefined : openShotTask(services, b, shotId);
    if (single) {
      report(at(0.1 + (0.9 * done) / mine.length), `${label}：接上单独在做的动画`);
      // how it ended is on the shot (made, failed, stopped): read below; a wait that ran out makes the shot here
      await runnerOf(services).wait(single.id).catch((e: unknown) => console.error(`storyboard film: waited for shot ${i + 1} made on its own, it did not end`, e));
      if (signal.aborted) return;
    }
    try {
      const now = (await boards().get(id)).shots.find((s) => s.id === shotId) ?? plan.planned[i]!.shot;
      const how = how0(now);
      const t0 = Date.now();
      shotStarted(id, shotId);
      await boards().update(id, (cur) => ({ ...cur, shots: cur.shots.map((s) => (s.id === shotId ? { ...s, clip: { ...s.clip, status: "working" as const } } : s)) }), { label: "分镜：做每镜的动画" });
      const r = await makeShot(services, b, plan, i, size, signal, (m) => report(at(0.1 + (0.9 * done) / mine.length), `${label}：${m}`), now, how);
      shotEnded(id, shotId, !r.reused);
      // how long one took on this Mac, low and default apart: what 「先做这一镜的动画」 says it takes
      if (!r.reused) await recordTiming(how.effort === "low" ? "shot-low" : "shot-fine", (Date.now() - t0) / 1000);
      if (r.hook) hook = r.hook;
      if (!r.reused) made++;
      const madeFor = JSON.stringify(plan.planned[i]!.vibe);
      await boards().update(id, (cur) => ({
        ...cur,
        ...(r.hook ? { opening: { guess: r.hook.guess, stay: r.hook.stay, ok: r.hook.ok, problem: r.hook.problem } } : {}),
        // the still stays as it is (frame): it is what the card shows if this animation is thrown away.
        // The shot changed while it was made (an edit by hand): the animation is kept, marked to be made again
        shots: cur.shots.map((s) => (s.id === shotId ? {
          ...s, clip: r.piece, sfx: r.sfx.map((e) => ({ at: e.at, id: e.id, ...(e.gain !== undefined ? { gain: e.gain } : {}), ...(e.exact ? { exact: true } : {}), ...(e.why ? { why: e.why.slice(0, 200) } : {}) })),
          stale: JSON.stringify(vibeOf(s)) === madeFor ? s.stale.filter((x) => x !== "clip") : [...new Set([...s.stale, "clip" as const])],
        } : s)),
      }), { label: "分镜：做每镜的动画" });
    } catch (e) {
      shotEnded(id, shotId, false);
      // a stopped shot goes back to how it was (its old animation, if any); a failed one says why
      if (signal.aborted) { await boards().update(id, (cur) => ({ ...cur, shots: cur.shots.map((s) => (s.id === shotId && s.clip.status === "working" ? { ...s, clip: { ...s.clip, status: s.clip.assetId ? "ok" as const : "none" as const } } : s)) }), { label: "分镜：做每镜的动画" }); return; }
      failed++;
      console.error(`storyboard film: shot ${i + 1} failed`, e);
      await boards().update(id, (cur) => ({ ...cur, shots: cur.shots.map((s) => (s.id === shotId ? { ...s, clip: { ...s.clip, status: "failed" as const, error: errText(e) } } : s)) }), { label: "分镜：做每镜的动画" });
    }
    report(at(0.1 + (0.9 * ++done) / mine.length), `${label}：做好了`);
  });
  if (signal.aborted) throw new Error("停下了：做好的镜头留着");
  if (failed && only) throw new Error(`第 ${mine.map((i) => i + 1).join("、")} 镜的动画没做成，原因写在那一镜上`);
  if (failed) throw new Error(`${failed} 镜没做成，原因写在那一镜上；其余 ${mine.length - failed} 镜做好了，再点一次只做没成的`);
  return { plan, voiceName, made, ...(hook ? { hook } : {}) };
}

const check = (b: Storyboard) => {
  if (!b.shots.length) throw new Error("还没有分镜：先选一个方向");
  if (!b.music) throw new Error("这条分镜还没有音乐和风格：先选一个方向");
  if (b.shots.some((s) => s.method !== "code")) throw new Error("这一版只做代码动画的镜头：写实镜头和你的片段以后再接");
};

interface FilmInput { boardId: string; placed?: Placed; others?: "replace" }
interface ExportInput { boardId: string; label: string }

/** 成片的四步（页面上「第几步 / 共几步」） */
const FILM_STEPS = ["做每镜的动画", "配乐", "放进时间线", "导出成片"] as const;

/**
 * 生成成品、再导出一次两种任务（在 register 里定义；测试里第一次用时定义）。重启后都标「上次没做完」；
 * 成片的还在分镜上记下停在哪一步（页面上写出来、给「接着做」，任务半小时后从内存清掉也还在），在做的镜头回到原样；
 * 再导出一次的，换的时候就记了「还没导出好」（compose.unexported），导出好才清掉，不用再听。
 */
export function defineFilmTasks(services: Services): void {
  defineKinds(services, "storyboard.film", (r) => {
    r.define<FilmInput, unknown>(SB.film, {
      persist: true, onRestart: "interrupt", retry: true, dedupe: (i) => i.boardId,
      // the whole film is one undo step: the pictures still to draw, the imported music, effects and voices, the clips, the export
      run: (t) => services.store.step("分镜：生成成品", () => makeFilm(services, t)),
    });
    r.define<ExportInput, unknown>(SB.export, { persist: true, onRestart: "interrupt", retry: true, dedupe: (i) => i.boardId, run: (t) => exportAgain(services, t) });
    r.on("task", (v: TaskView) => {
      if (v.status !== "interrupted" || v.kind !== SB.film) return;
      filmCutOff(v).catch((e: unknown) => console.error("storyboard film: could not note on the board that the film was cut off", e));
    });
  });
}

/** 这个分镜还有成片、导出在做 */
function held(services: Services, b: BoardKey, what: string): TaskView | undefined {
  const t = producingTask(services, b);
  if (t?.kind === SB.export) throw new Error(`这个分镜还有事在做：等它做完，或先停下再${what}`);
  return t;
}

/**
 * 生成成品（后台任务）。只花 token 和本机算力。同一个分镜同时只做一件事，再点一次就是正在做的那次；能停，做好的镜头留着，
 * 下次接着用。
 */
export async function makeFilmJob(services: Services, id: string, mode?: Placed, others?: "replace"): Promise<Job> {
  defineFilmTasks(services);
  const b0 = await boards().get(id);
  check(b0);
  const running = held(services, b0, "生成成品");
  if (running) return jobOf(services, running);
  return jobOf(services, runnerOf(services).start(SB.film, { topic: b0.projectId, label: "分镜：生成成品", input: { boardId: id, ...(mode ? { placed: mode } : {}), ...(others ? { others } : {}) } }));
}

/** 应用中途关了的成片：分镜上记下停在哪一步、上次没做完（用户停下的、做完的、没做出来的不记），在做的镜头回到原样 */
async function filmCutOff(v: TaskView): Promise<void> {
  const b = await boards().byProject(v.topic);
  if (!b) return;
  const last = await lastStep(b.id, "成片：");
  const ended = !last || /(做好了|停下|没做出来)$/.test(last);
  const step = ended ? undefined : last!.endsWith("开始") ? last!.slice(3, -2) : "生成成品";
  await boards().update(b.id, (cur) => ({
    ...cur,
    ...(step && !cur.filmError ? { filmError: { at: new Date().toISOString(), step, message: INTERRUPTED_TEXT } } : {}),
    shots: cur.shots.map((s) => (s.clip.status === "working" ? { ...s, clip: { ...s.clip, status: s.clip.assetId ? "ok" as const : "none" as const } } : s)),
  }), { label: "分镜：上次没做完" });
}

/**
 * 生成成品的每一步（makeFilmJob 的后台任务）：没做动画的镜头 → 配乐 → 放进时间线（画面、音乐、音效、配音、字幕）→ 导出、体检。
 * 每一步的开始、结束写进 steps.jsonl。哪一步没做成（比如停在配乐），分镜上记下停在哪、为什么
 * （页面上写出来、给「接着做」），对话里说一句，原因写进日志；用户自己停下的不算。
 */
async function makeFilm(services: Services, t: TaskContext<FilmInput>) {
  const id = t.input.boardId;
  const mode = t.input.placed;
  const signal = t.signal;
  const report = t.report;
  let step: string = FILM_STEPS[0];
  const begin = async (s: (typeof FILM_STEPS)[number], extra: Record<string, unknown> = {}) => {
    step = s;
    t.update({ stage: { index: FILM_STEPS.indexOf(s), total: FILM_STEPS.length, name: s } });
    await stepLog(id, `成片：${s}开始`, extra);
  };
  const t0 = Date.now();
  // a film that did not come out before: cleared now, said again if this one does not either. One that starts by itself
  // once the storyboard is written (一镜到底, autoFilm) says so in the board's chat
  const cleared = (cur: Storyboard) => (cur.filmError || cur.autoFilm ? { ...cur, filmError: undefined, autoFilm: undefined } : cur);
  await boards().update(id, (cur) => (cur.autoFilm && !cur.autoFilm.waiting ? withChat(cleared(cur), { who: "ai", text: "分镜写好了，接着生成成品。" }) : cleared(cur)), { label: "分镜：开始生成成品" });
  try {
    // 1–3. each shot's animation (the ones made already, alone or in a film before, are used as they are)
    await begin("做每镜的动画");
    const { plan, voiceName, made } = await drawShots(services, id, signal, report, 0, 0.75);
    await stepLog(id, "成片：每镜的动画都好了", { shots: plan.planned.length, made, seconds: plan.total });
    const b = await boards().get(id);
    // 4. the music, as long as the film, as full as each bar's shot
    await begin("配乐");
    report(0.77, "合成背景音乐");
    const energy = filmEnergy(plan.planned);
    const music = await filmSource.music(b.music!, plan.total, energy, signal);
    const hook = b.opening;
    // 5. into the project
    await begin("放进时间线", mode ? { placed: mode } : {});
    report(0.82, "放进项目：画面");
    const board = await boards().get(id);
    const { sfx, notes } = await placeFilm(services, board, plan, music, hook, report, mode, t.input.others);
    // 6. the film itself, with its checkup
    await begin("导出成片");
    report(0.92, "导出成片，跑出片体检");
    const out = await exportFilm(services, id, signal);
    await boards().update(id, (cur) => {
      const done = exportedOn(cur, out);
      return withChat(done, { who: "ai", text: filmSummary(done, plan.total), did: [...notes, ...filmDid(done, plan, made, sfx, voiceName)] });
    }, { label: "分镜：导出成片" });
    await stepLog(id, "成片：做好了", { seconds: plan.total, made, sfx, took: Math.round((Date.now() - t0) / 1000), ...(out.path ? { path: out.path } : {}) });
    return { seconds: plan.total, shots: plan.planned.length, made, sfx, ...(out.path ? { path: out.path } : {}) };
  } catch (e) {
    const why = errText(e);
    if (signal.aborted) {
      await stepLog(id, "成片：停下", { where: step });
      throw new Error(`生成成品停下了：${why}`);
    }
    console.error(`storyboard film: 成片没做出来，停在「${step}」`, e);
    await stepLog(id, "成片：没做出来", { where: step, error: why, took: Math.round((Date.now() - t0) / 1000) });
    const text = filmFailedText(step, why);
    await boards().update(id, (cur) => withChat({ ...cur, filmError: { at: new Date().toISOString(), step, message: why.slice(0, 400) } }, { who: "ai", text }), { label: "分镜：成片没做出来" })
      .catch((x: unknown) => console.error("storyboard film: the failure could not be written on the board", x));
    const projectId = (await boards().get(id).catch(() => null))?.projectId;
    // the editor's chat says it too (services.chatNote, connected at startup); without a chat only the board says it
    if (projectId && services.chatNote) await services.chatNote(projectId, text).catch((x: unknown) => console.error("storyboard film: the failure could not be said in the chat", x));
    throw new Error(`生成成品没做完：停在「${step}」，${why}`);
  }
}

/** 中途关了应用（或进程崩了）的成片，在分镜上的说法：运行器统一的那一句（docs/glossary.md 第七节） */
export const FILM_INTERRUPTED = INTERRUPTED_TEXT;

/**
 * 旧版本留下的：板上还写着「正在生成成品」（11-13 以前生成成品时写这个标记，现在看任务），却没有在做的成片：当成没在生成，
 * 改回去。步骤日志停在某一步中间的（不是做好了、停下、没做出来）记成「上次没做完」，页面上给「接着做」。
 * 写不进去时这次读到的照样当成没在生成，打日志。
 */
export async function settleProducing(id: string): Promise<Storyboard> {
  const last = await lastStep(id, "成片：");
  const ended = !last || /(做好了|停下|没做出来)$/.test(last);
  const step = ended ? undefined : last!.endsWith("开始") ? last!.slice(3, -2) : "生成成品";
  try {
    return await boards().update(id, (cur) => (cur.producing
      ? { ...cur, producing: false, ...(step && !cur.filmError ? { filmError: { at: new Date().toISOString(), step, message: FILM_INTERRUPTED } } : {}) }
      : cur), { label: "分镜：上次没做完" });
  } catch (e) {
    console.error("storyboard film: the 正在生成成品 mark left from before could not be cleared", e);
    return { ...(await boards().get(id)), producing: false };
  }
}

function filmSummary(b: Storyboard, total: number): string {
  const sound = b.compose.sound === "voice" ? "背景音乐加配音" : "背景音乐，旁白在字幕里";
  const must = b.film?.checkup?.must.length ?? 0;
  return `成片好了：${b.shots.length} 镜，${Math.round(total)} 秒，${sound}。${must ? `出片体检有 ${must} 处必须改，写在下面。` : "出片体检没有必须改的。"}`;
}

function filmDid(b: Storyboard, plan: { planned: Planned[]; grid: MusicGrid }, made: number, sfx: number, voice: string | null): string[] {
  const turn = b.shots.findIndex(isTurn) + 1;
  const landing = b.shots.findIndex(isLanding) + 1;
  const left = b.shots.flatMap((s, i) => (s.clip.review?.findings ?? []).filter((f) => f.kind === "observed").map((f) => `第 ${i + 1} 镜：${f.what}`));
  return [
    `每镜按音乐小节排：${plan.planned.map((x) => x.bars).join("+")} 小节（一小节 ${plan.grid.bar.toFixed(2)} 秒）`,
    `背景音乐 ${b.music?.bpm ?? ""} 拍/分，本机合成，不花钱`,
    `音效 ${sfx} 个，卡在画面动作和换镜上`,
    voice ? `旁白用本机声音「${voice}」读了一遍，拿每个字的时间做字幕${b.compose.sound === "voice" ? "，配音放进成片，音乐压在人声下面" : "；只有音乐时配音那一轨静音"}` : "这台电脑没有中文系统声音：字幕按字数估的时间排",
    made ? `做了 ${made} 镜画面，其余内容没变直接用` : "画面都没变，直接用了上次做的",
    ...(turn ? [`第 ${turn} 镜出意外`] : []),
    ...(landing ? [`第 ${landing} 镜揭晓答案，最后停住`] : []),
    ...(b.film?.hook ? [`开头 3 秒：没看过的观众以为在讲「${b.film.hook.guess}」，想看 ${b.film.hook.stay}/10`] : []),
    ...left.slice(0, 4),
  ];
}

/** 导出一次（换声音、换转场以后），结果写回分镜。在换的那一步撤销里开始（换和导出算一步） */
function reexport(services: Services, b: BoardKey, label: string): Job {
  defineFilmTasks(services);
  const running = held(services, b, "导出");
  if (running) throw new Error("正在生成成品：等它做完再换");
  return jobOf(services, runnerOf(services).start(SB.export, { topic: b.projectId, label, input: { boardId: b.id, label } }));
}

async function exportAgain(services: Services, t: TaskContext<ExportInput>) {
  const { boardId: id, label } = t.input;
  const out = await exportFilm(services, id, t.signal);
  await boards().update(id, (cur) => exportedOn(cur, out), { label });
  return { ...(out.path ? { path: out.path } : {}) };
}

/**
 * 换转场、换声音以后那次导出没导出好（应用关了、没导出成、停下了）：成片卡上的「重试」。按时间线现在的样子再导出一次，
 * 不重做画面；正在导出时接上那一次。运行器半小时后就忘了那个任务，所以不靠它的重试，按分镜上记的重新开始。
 */
export async function exportAgainJob(services: Services, id: string): Promise<Job> {
  defineFilmTasks(services);
  const b = await boards().get(id);
  const open = openTask(services, b, SB.export);
  if (open) return jobOf(services, open);
  if (!b.film || !b.compose.at) throw new Error("还没有成片：先生成成品");
  if (openTask(services, b, SB.film)) throw new Error("正在生成成品：做好时会一起导出");
  const what = b.compose.unexported?.what;
  return reexport(services, b, what ? `分镜：换${what}后导出` : "分镜：重新导出");
}

/** 导出好的成片写回分镜：文件、出片体检；有文件时，换转场、换声音以后记的「还没导出好」一起清掉 */
function exportedOn(cur: Storyboard, out: { path?: string; checkup?: CheckupReport }): Storyboard {
  const { unexported: _done, ...compose } = cur.compose;
  return {
    ...cur,
    compose: out.path ? { ...compose, exported: { path: out.path, at: new Date().toISOString(), ok: out.checkup?.ok ?? false } } : cur.compose,
    film: cur.film ? { ...cur.film, ...(out.checkup ? { checkup: checkupLines(out.checkup) } : {}) } : cur.film,
  };
}

/** 换了转场、声音，要再导出一次：时间线已经是新的，成片还是换之前那一份，记在分镜上（和改动同一步撤销），导出好时清掉 */
const notExportedYet = (b: Storyboard, what: "转场" | "声音"): Storyboard => ({ ...b, compose: { ...b.compose, unexported: { what, at: new Date().toISOString() } } });

/**
 * 换转场（叠化 / 闪黑 / 模糊 / 硬切）：记下用户选的；已经有成片时，只改成片画面片段之间的转场再导出一次，
 * 不重做画面。转场挂在每镜最后一个画面片段上（一镜里前面的片段都清掉，比如停住的静帧前那段），时间线上最后一镜不挂；
 * 用户停用的那一处照样停用。
 */
export function setTransition(services: Services, id: string, transition: string): Promise<{ board: Storyboard; job?: Job }> {
  const name = FILM_TRANSITIONS.find((t) => t.id === transition)?.name;
  if (!name) throw new Error(`没有这种转场：${transition}`);
  const label = `分镜：转场改成${name}`;
  return services.store.step(label, async () => {
    const b = await boards().get(id);
    const chosen = { ...b, compose: { ...b.compose, transition, transitionChosen: true } };
    if (!b.film || !b.compose.at) return { board: await boards().update(id, () => chosen, { label }) };
    const p = await services.store.get(b.projectId);
    const ops = transitionOps(b, p, filmTransition(chosen));
    const board = await boards().update(id, () => notExportedYet(chosen, "转场"), { label, ...(ops.length ? { ops } : {}) });
    return { board, job: reexport(services, b, "分镜：换转场后导出") };
  });
}

/**
 * 成片画面片段上的转场换成 trans（没有是硬切）：每镜只有时间线上最后一段挂，前面的清掉；时间线上最后一镜不挂；
 * 用户停用的那一处照样停用。纯函数。
 */
export function transitionOps(b: Pick<Storyboard, "id" | "shots" | "compose">, p: Pick<Project, "tracks" | "assets">, trans: Clip["transition"]): OpInput[] {
  const mine = new Set(b.compose.clipIds);
  const known = new Set(b.shots.map((s) => s.id));
  const byShot = new Map<string, Clip[]>();
  for (const c of p.tracks.filter((t) => t.kind === "video").flatMap((t) => t.clips)) {
    if (mine.has(c.id) && c.shotId && known.has(c.shotId)) byShot.set(c.shotId, [...(byShot.get(c.shotId) ?? []), c]);
  }
  const ends = [...byShot].map(([shotId, cs]) => ({ shotId, cs: cs.sort((x, y) => x.start - y.start) }));
  // the shot last on the timeline (after hand moves it may not be the last of the board)
  const lastId = ends.slice().sort((x, y) => x.cs.at(-1)!.start - y.cs.at(-1)!.start).at(-1)?.shotId;
  const off = cutsOff(b, p);
  const ops: OpInput[] = [];
  for (const { shotId, cs } of ends) {
    cs.forEach((c, k) => {
      const carries = trans && k === cs.length - 1 && shotId !== lastId;
      if (carries) ops.push({ type: "updateClip", clipId: c.id, patch: { transition: cutTransition(trans!, off.has(shotId)) } });
      else if (c.transition) ops.push({ type: "unsetClipFields", clipId: c.id, fields: ["transition"] });
    });
  }
  return ops;
}

/**
 * 换声音（只有音乐 ⇄ 音乐 + 配音）：已经有成片时只改项目里的音量和静音，再导出一次，不重做画面。
 */
export function setSound(services: Services, id: string, sound: Sound): Promise<{ board: Storyboard; job?: Job }> {
  const label = `分镜：声音改成${SOUND_NAME[sound]}`;
  // the change and the export after it are one undo step
  return services.store.step(label, () => changeSound(services, id, sound, label));
}

async function changeSound(services: Services, id: string, sound: Sound, label: string): Promise<{ board: Storyboard; job?: Job }> {
  let b = await boards().get(id);
  if (!b.film || !b.compose.at || (b.film.sound ?? "music") === sound) {
    return { board: await boards().update(id, (cur) => (cur.compose.sound === sound ? cur : { ...cur, compose: { ...cur.compose, sound } }), { label }) };
  }
  if (sound === "voice") {
    const ok = await filmSource.systemVoice(b.compose.voice).then(() => true, () => false);
    if (!ok) throw new Error("这台电脑没有中文系统声音：在「系统设置 › 辅助功能 › 朗读内容」里添加（要下载）");
  }
  const p = await services.store.get(b.projectId);
  const mine = new Set(b.compose.clipIds);
  const ops: OpInput[] = [];
  const voiceTracks = p.tracks.filter((t) => t.kind === "voice" && t.clips.some((c) => mine.has(c.id)));
  if (sound === "voice" && !voiceTracks.length) throw new Error("这一版成片没有配音：重新生成一次成品");
  for (const t of voiceTracks) ops.push({ type: "updateTrack", trackId: t.id, patch: { muted: sound !== "voice" } });
  const voices = p.tracks.filter((t) => t.kind === "voice").flatMap((t) => t.clips.filter((c) => mine.has(c.id)).map((c) => ({ at: c.start / US, file: p.assets.find((a) => a.id === c.assetId)?.path ?? "" }))).filter((v) => v.file);
  const musicClip = p.tracks.filter((t) => t.kind === "music").flatMap((t) => t.clips).find((c) => mine.has(c.id));
  if (musicClip && b.film.music) {
    const gain = sound === "voice" && voices.length ? musicGainFor(await filmSource.speechGap({ seconds: b.film.seconds, music: b.film.music, voices })) : 0;
    ops.push({ type: "updateClip", clipId: musicClip.id, patch: { volume: db(gain) } });
  }
  for (const c of p.tracks.filter((t) => t.kind === "sfx").flatMap((t) => t.clips).filter((x) => mine.has(x.id))) {
    ops.push({ type: "updateClip", clipId: c.id, patch: { volume: Math.min(4, Math.round(c.volume * db(sound === "voice" ? VOICE_SFX_DB : -VOICE_SFX_DB) * 1000) / 1000) } });
  }
  b = await boards().update(id, (cur) => notExportedYet({ ...cur, compose: { ...cur.compose, sound }, film: cur.film ? { ...cur.film, sound } : cur.film }, "声音"), { label, ops });
  const job = reexport(services, b, "分镜：换声音后导出");
  return { board: b, job };
}
