import { captionChars } from "../../core/caption-lines.ts";
import { US, type Asset, type Clip, type Project, type Track } from "../../core/model.ts";
import { buildCaptions, type OpInput } from "../../core/ops.ts";
import { round1, type Storyboard } from "../../core/storyboard/model.ts";
import type { Services } from "../../server/services.ts";
import { lastFrame } from "./last-frame.ts";
import { filmSource, voiceAsset } from "./film.ts";
import { animatingShots, producingTask } from "./tasks.ts";
import { clipMade } from "./progress.ts";
import { boards } from "../../server/storyboard/store.ts";
import { shotOfClip } from "./timeline.ts";

/**
 * 把单做好的一镜换上时间线（对话 AI 重做一镜后自己用「修改时间线」换片段时，长度变了后面不跟着挪）。
 * 和生成成品「在上面补」一样：这一镜在原处换成新做的动画，按新动画自己的长度；后面的镜头、字幕、音效、配音跟着挪
 * （长了就在这一镜后面让出位置，短了就收拢，音乐这种铺底的跟着变长变短，和剪辑台里的插入、波纹删除一样）；
 * 旁白改过时，这一镜的配音换成新念的、字幕换成新的。一步撤销。
 * 上半是算要做的修改（纯函数，有测试），最后的 placeShots 去读配音、做停住的那一帧、写进项目。
 */

const PICTURE = new Set<Track["kind"]>(["video", "overlay"]);
/** 首尾之间小于这个（µs）算接着的 */
const JOINED = 100_000;

export interface OnTimeline {
  track: Track;
  /** 这一镜在那条轨上的画面（按时间）：从认得出的第一段起，首尾相接、不是别的镜头的 */
  clips: Clip[];
  start: number;
  end: number;
  /** 生成成品给最后一镜（或短一点的镜头）补的停住的最后一帧 */
  hold?: Clip;
}

/** 这一镜在时间线上的画面在哪；不在时间线上是 undefined */
export function shotOnTimeline(b: Pick<Storyboard, "id">, p: Pick<Project, "tracks" | "assets">, shotId: string): OnTimeline | undefined {
  const shotOf = shotOfClip(b, p);
  const first = p.tracks.filter((t) => PICTURE.has(t.kind))
    .flatMap((t) => t.clips.filter((c) => shotOf(c) === shotId).map((c) => ({ t, c })))
    .sort((x, y) => x.c.start - y.c.start)[0];
  if (!first) return undefined;
  const sorted = first.t.clips.slice().sort((x, y) => x.start - y.start);
  const clips: Clip[] = [];
  let end = first.c.start;
  for (const c of sorted.slice(sorted.indexOf(first.c))) {
    const other = shotOf(c);
    if (clips.length && (c.start - end > JOINED || (other !== undefined && other !== shotId))) break;
    clips.push(c);
    end = Math.max(end, c.start + c.duration);
  }
  const isImage = (c: Clip) => p.assets.find((a) => a.id === c.assetId)?.kind === "image";
  const hold = clips.length > 1 ? clips.slice(1).reverse().find((c) => c.shotId === shotId && isImage(c)) : undefined;
  return { track: first.t, clips, start: first.c.start, end, ...(hold ? { hold } : {}) };
}

/** 这一镜要不要换：动画做好了，时间线上还不是只有它这一段 */
export function needsSwap(on: OnTimeline, animation: Asset): boolean {
  const [main, ...rest] = on.clips;
  return !(main!.assetId === animation.id && !rest.filter((c) => c !== on.hold).length && main!.in === 0 && main!.speed === 1 && Math.abs(main!.duration - animation.duration) < 20_000);
}

export interface SwapInput {
  b: Pick<Storyboard, "id">;
  p: Project;
  shotId: string;
  on: OnTimeline;
  /** 新做的动画 */
  animation: Asset;
  /** 新动画的最后一帧（原来有停住的那段时） */
  holdStill?: Asset;
  /** 旁白改过：新念的配音（素材带每个字的时间），换掉这一镜原来的配音和字幕 */
  voice?: { asset: Asset; narration: string; before: string };
}

export interface Swap {
  ops: OpInput[];
  /** 这一镜变长了多少（µs，短了是负的） */
  delta: number;
  /** 拿掉没再放回的片段 id（从成片记的片段里去掉） */
  dropped: string[];
  captions: number;
}

/** 换这一镜要做的修改，一次写进项目 */
export function swapOps(x: SwapInput): Swap {
  const { on, animation } = x;
  const main = on.clips[0]!;
  const last = on.clips.at(-1)!;
  const holdLen = on.hold && x.holdStill ? on.hold.duration : 0;
  const delta = animation.duration + holdLen - (on.end - on.start);
  const removed = new Set(on.clips.map((c) => c.id));
  const ops: OpInput[] = [];
  // this shot's voice and captions, when its narration changed: taken out before the timeline moves, put back after
  const voiced = x.voice ? voiceOf(x.p, x.shotId, on) : undefined;
  const oldCaptions = x.voice && voiced ? captionsOf(x.p, on, x.voice.before) : { caption: [], text: [] as Clip[] };
  if (voiced) removed.add(voiced.clip.id);
  for (const c of oldCaptions.caption) removed.add(c.id);
  ops.push({ type: "removeClips", clipIds: [...removed] });
  // what comes after moves along: a gap opened where this shot now ends, or the part it no longer fills closed
  if (delta > 0) ops.push({ type: "insertGap", at: on.end, duration: delta });
  else if (delta < 0) ops.push({ type: "rippleDelete", range: { start: on.end + delta, end: on.end } });
  const onward = last.transition ? { transition: last.transition } : {};
  const { transition: _t, ...base } = main;
  ops.push({ type: "addClip", trackId: on.track.id, clip: { ...base, assetId: animation.id, start: on.start, duration: animation.duration, in: 0, speed: 1, shotId: x.shotId, ...(holdLen ? {} : onward) } });
  const kept = new Set([main.id]);
  if (holdLen && on.hold && x.holdStill) {
    const { transition: _h, ...hold } = on.hold;
    ops.push({ type: "addClip", trackId: on.track.id, clip: { ...hold, assetId: x.holdStill.id, start: on.start + animation.duration, in: 0, speed: 1, ...onward } });
    kept.add(on.hold.id);
  }
  let captions = 0;
  if (x.voice && voiced) {
    const clip: Clip = { ...voiced.clip, assetId: x.voice.asset.id, in: 0, speed: 1, duration: x.voice.asset.duration };
    ops.push({ type: "addClip", trackId: voiced.track.id, clip });
    kept.add(voiced.clip.id);
    // captions put by hand (the whole line as one text): the new line in its place
    for (const c of oldCaptions.text) ops.push({ type: "updateClip", clipId: c.id, patch: { text: x.voice.narration } });
    if (!oldCaptions.text.length) {
      const lines = newCaptions(x.p, voiced.track, clip, x.voice.asset);
      const track = x.p.tracks.find((t) => t.kind === "caption");
      for (const c of lines) ops.push(track ? { type: "addClip", trackId: track.id, clip: c } : { type: "addClip", trackKind: "caption", clip: c });
      captions = lines.length;
    }
  }
  return { ops, delta, dropped: [...removed].filter((id) => !kept.has(id)), captions };
}

/** 这一镜的配音（配音轨上带这一镜 shotId 的，或在这一镜里开始的） */
export function voiceOf(p: Project, shotId: string, on: OnTimeline): { track: Track; clip: Clip } | undefined {
  for (const t of p.tracks.filter((x) => x.kind === "voice")) {
    const c = t.clips.find((y) => y.shotId === shotId) ?? t.clips.find((y) => y.start >= on.start && y.start < on.end);
    if (c) return { track: t, clip: c };
  }
  return undefined;
}

/** 这一镜里的旁白字幕：字幕轨上在这一镜里开始的；手放的一整句（文字和原来的旁白一字不差） */
function captionsOf(p: Project, on: OnTimeline, before: string): { caption: Clip[]; text: Clip[] } {
  const inside = (c: Clip) => c.start >= on.start - 50_000 && c.start < on.end;
  const caption = p.tracks.filter((t) => t.kind === "caption").flatMap((t) => t.clips.filter(inside));
  const text = p.tracks.filter((t) => t.kind === "text").flatMap((t) => t.clips.filter((c) => inside(c) && c.text?.trim() === before.trim()));
  return { caption, text };
}

/** 新配音的字幕：和生成成品一样从配音每个字的时间切行 */
function newCaptions(p: Project, track: Track, clip: Clip, asset: Asset): Clip[] {
  const alone: Project = { ...p, assets: [...p.assets.filter((a) => a.id !== asset.id), asset], tracks: [{ ...track, muted: false, clips: [{ ...clip, volume: 1 }] }] };
  return buildCaptions(alone, captionChars(p.settings));
}

/** 能不能换：动画做好了、不用重做 */
export function swapProblem(s: Storyboard["shots"][number], n: number): string | null {
  if (s.clip.status === "working") return `第 ${n} 镜的动画还在做`;
  if (s.stale.includes("clip")) return `第 ${n} 镜改过，动画还要重做（storyboard_animate_shot）`;
  if (!clipMade(s)) return `第 ${n} 镜的动画还没做好`;
  return null;
}

export const seconds = (micro: number): number => Math.round((micro / US) * 100) / 100;

/** 配音素材念的是什么（每个字连起来） */
const saidBy = (a: Asset | undefined): string => (a?.words ?? []).map((w) => w.text).join("");
const bare = (s: string) => s.replace(/\s+/g, "");

export interface PlacedShot {
  shot: number;
  /** 变长了几秒（短了是负的） */
  longer: number;
  /** 旁白改过：配音和字幕换成了新的 */
  voice: boolean;
  /** 时间线上已经是这一版，没动 */
  already?: boolean;
}

/**
 * 把这几镜单做好的动画换上时间线（一步撤销）。没做好、改过还要重做、还在做、时间线上没有的，说清楚哪一镜为什么。
 * 成片正在做时不换：做好会一起放上去。
 */
export async function placeShots(services: Services, id: string, shotIds: readonly string[]): Promise<{ placed: PlacedShot[]; notes: string[] }> {
  const b0 = await boards().get(id);
  if (producingTask(services, b0)) throw new Error("成片正在做：做好后会一起放上时间线");
  const busy = new Set(animatingShots(services, b0));
  const order = shotIds.map((shotId) => {
    const k = b0.shots.findIndex((s) => s.id === shotId);
    if (k < 0) throw new Error(`没有这一镜：${shotId}`);
    if (busy.has(shotId)) throw new Error(`第 ${k + 1} 镜的动画还在做：做好再换`);
    const problem = swapProblem(b0.shots[k]!, k + 1);
    if (problem) throw new Error(problem);
    return { shotId, n: k + 1 };
  });
  const label = `分镜：第 ${order.map((x) => x.n).join("、")} 镜换上时间线`;
  return services.store.step(label, async () => {
    const placed: PlacedShot[] = [];
    const notes: string[] = [];
    for (const { shotId, n } of order) {
      const b = await boards().get(id);
      const shot = b.shots.find((s) => s.id === shotId)!;
      const p = await services.store.get(b.projectId);
      const on = shotOnTimeline(b, p, shotId);
      if (!on) throw new Error(`时间线上还没有第 ${n} 镜：生成成品会把它放上去`);
      const animation = p.assets.find((a) => a.id === shot.clip.assetId);
      if (!animation) throw new Error(`第 ${n} 镜的动画文件不在项目里了：重做一次`);
      // the narration changed since its voice was read: read the new line (this Mac's own voice, free)
      const voiced = voiceOf(p, shotId, on);
      const before = saidBy(p.assets.find((a) => a.id === voiced?.clip.assetId));
      const changed = Boolean(voiced && before && bare(before) !== bare(shot.narration));
      if (!changed && !needsSwap(on, animation)) { placed.push({ shot: n, longer: 0, voice: false, already: true }); continue; }
      let voice: { asset: Asset; narration: string; before: string } | undefined;
      if (changed) {
        const name = await filmSource.systemVoice(b.compose.voice).catch(() => null);
        if (name) voice = { asset: await voiceAsset(services, b.projectId, await filmSource.voice(shot.narration.trim(), { voice: name })), narration: shot.narration.trim(), before };
        else notes.push(`第 ${n} 镜的旁白改过，但这台电脑没有中文系统声音，配音和字幕还是原来的`);
      }
      const holdStill = on.hold ? await lastFrame(services, b.projectId, animation, shotId) : undefined;
      const now = await services.store.get(b.projectId);
      const sw = swapOps({ b, p: now, shotId, on, animation, ...(holdStill ? { holdStill } : {}), ...(voice ? { voice } : {}) });
      await boards().update(id, (cur) => ({
        ...cur,
        compose: { ...cur.compose, clipIds: cur.compose.clipIds.filter((x) => !sw.dropped.includes(x)) },
        ...(cur.film ? { film: { ...cur.film, seconds: round1(Math.max(0, cur.film.seconds + sw.delta / US)) } } : {}),
      }), { label, ops: sw.ops });
      placed.push({ shot: n, longer: seconds(sw.delta), voice: Boolean(voice) });
    }
    if (placed.some((x) => !x.already) && b0.compose.exported) notes.push("导出的成片文件是换之前的：要新的再导出一次");
    return { placed, notes };
  });
}
