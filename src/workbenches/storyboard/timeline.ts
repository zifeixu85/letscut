import type { Clip, Project } from "../../core/model.ts";
import type { Others, Storyboard } from "../../core/storyboard/model.ts";

/**
 * 时间线上已经手放了的（成片没出来时，对话 AI 可能先把镜头放上时间线、加了字幕；之后再生成成品，
 * 不能再铺一层一样的画面和字幕）。不是成片自己放的（不在 compose.clipIds 里）：
 * - 画面：素材标着 shot:<分镜 id>/<镜 id> 的片段（这条分镜做的动画、示意图，旧版本的也算）
 * - 字幕：文字和某一镜的旁白一字不差
 * - 音乐：音乐轨上的任何片段
 * 纯函数，有测试。
 */

export interface Hand {
  pictures: Array<{ clip: Clip; shotId?: string }>;
  captions: Clip[];
  music: Clip[];
}

/** 接着做时怎么对待手放的：在它们上面补（默认），或另起重排 */
export type Placed = "keep" | "fresh";

const PICTURE = new Set(["video", "overlay"]);

export function handPlaced(b: Pick<Storyboard, "id" | "shots" | "compose">, p: Pick<Project, "tracks" | "assets">): Hand {
  const ours = new Set(b.compose.clipIds);
  const tag = `shot:${b.id}/`;
  const shotOf = new Map<string, string>();
  for (const a of p.assets) {
    const t = a.tags.find((x) => x.startsWith(tag));
    if (t) shotOf.set(a.id, t.slice(tag.length));
  }
  const said = new Set(b.shots.map((s) => s.narration.trim()).filter(Boolean));
  const hand: Hand = { pictures: [], captions: [], music: [] };
  for (const t of p.tracks) {
    for (const c of t.clips) {
      if (ours.has(c.id)) continue;
      if (PICTURE.has(t.kind) && c.assetId && shotOf.has(c.assetId)) hand.pictures.push({ clip: c, shotId: shotOf.get(c.assetId) });
      else if ((t.kind === "text" || t.kind === "caption") && c.text && said.has(c.text.trim())) hand.captions.push(c);
      else if (t.kind === "music") hand.music.push(c);
    }
  }
  return hand;
}

/**
 * 手放的画面各是哪一镜：先按素材上标的镜头认；认不出的（那一镜改过、换了 id）按时间上和哪一镜重叠最多。
 * 返回每镜的片段（按开始时间排）。
 */
export function matchHand(planned: ReadonlyArray<{ id: string; start: number; duration: number }>, pictures: Hand["pictures"]): Map<string, Clip[]> {
  const ids = new Set(planned.map((x) => x.id));
  const out = new Map<string, Clip[]>();
  const put = (id: string, c: Clip) => out.set(id, [...(out.get(id) ?? []), c].sort((x, y) => x.start - y.start));
  for (const { clip, shotId } of pictures) {
    if (shotId && ids.has(shotId)) { put(shotId, clip); continue; }
    const overlap = (x: { start: number; duration: number }) => Math.max(0, Math.min(x.start + x.duration, clip.start + clip.duration) - Math.max(x.start, clip.start));
    const best = planned.reduce<{ id: string; o: number } | null>((m, x) => { const o = overlap(x); return o > (m?.o ?? 0) ? { id: x.id, o } : m; }, null);
    if (best) put(best.id, clip);
  }
  return out;
}

/** 片段是这条分镜的第几镜的画面：生成成品放的带 shotId；手放的认素材标签 shot:<分镜 id>/<镜 id> */
export function shotOfClip(b: Pick<Storyboard, "id">, p: Pick<Project, "assets">): (c: Clip) => string | undefined {
  const tag = `shot:${b.id}/`;
  const byAsset = new Map<string, string>();
  for (const a of p.assets) {
    const t = a.tags.find((x) => x.startsWith(tag));
    if (t) byAsset.set(a.id, t.slice(tag.length));
  }
  return (c) => c.shotId ?? (c.assetId ? byAsset.get(c.assetId) : undefined);
}

/** 片段去掉转场（重排、换上去时先清掉带回来的旧转场，再按这一镜的位置挂新的） */
export function bareClip(c: Clip): Clip {
  const { transition: _t, ...rest } = c;
  return rest as Clip;
}

/**
 * 用户停用了（V，be5e665）哪几镜之后的转场：这一镜在时间线上最后一段画面的转场是停用的。再出片、在上面补、换转场时
 * 照样停用，不替他启用回去。
 */
export function cutsOff(b: Pick<Storyboard, "id">, p: Pick<Project, "tracks" | "assets">): Set<string> {
  const shotOf = shotOfClip(b, p);
  const last = new Map<string, Clip>();
  for (const t of p.tracks.filter((x) => PICTURE.has(x.kind))) {
    for (const c of t.clips) {
      const s = shotOf(c);
      if (s && (!last.has(s) || c.start > last.get(s)!.start)) last.set(s, c);
    }
  }
  return new Set([...last].filter(([, c]) => c.transition?.disabled).map(([s]) => s));
}

/** 这一镜之后的转场：用户停用过的照样停用 */
export const cutTransition = <T extends object>(trans: T, off: boolean): T & { disabled?: true } => (off ? { ...trans, disabled: true as const } : trans);

/**
 * 时间线上另一条片子（对话 AI 绕开分镜另做的，生成成品不能直接叠在它上面）：主画面、画中画轨上有片段
 * 不是这条分镜的——不是成品放的（compose.clipIds）、不带镜头（shotId）、素材也没有这条分镜的镜头标签（handPlaced 认的）。
 * 有这样的画面才算；那时时间线上别的不是这条分镜的东西（音乐、音效、配音、字幕、文字）也算它的，「换掉」时一起拿掉。
 * 和旁白一字不差的手放字幕算这条分镜的。纯函数，有测试。
 */
export function othersOn(b: Pick<Storyboard, "id" | "shots" | "compose">, p: Pick<Project, "tracks" | "assets">): (Others & { clipIds: string[] }) | null {
  const ours = new Set(b.compose.clipIds);
  const hand = handPlaced(b, p);
  for (const c of [...hand.pictures.map((x) => x.clip), ...hand.captions]) ours.add(c.id);
  const theirs = p.tracks.flatMap((t) => t.clips.filter((c) => !ours.has(c.id) && !c.shotId).map((c) => ({ c, picture: PICTURE.has(t.kind) })));
  const pictures = theirs.filter((x) => x.picture);
  if (!pictures.length) return null;
  const end = Math.max(...pictures.map((x) => x.c.start + x.c.duration));
  return { pictures: pictures.length, seconds: Math.round(end / 100_000) / 10, clipIds: theirs.map((x) => x.c.id) };
}

/** 项目拿掉这些片段以后的样子（「换掉」时先拿掉另一条片子，再看手放了什么） */
export function withoutClips<P extends Pick<Project, "tracks">>(p: P, clipIds: readonly string[]): P {
  if (!clipIds.length) return p;
  const gone = new Set(clipIds);
  return { ...p, tracks: p.tracks.map((t) => ({ ...t, clips: t.clips.filter((c) => !gone.has(c.id)) })) };
}

export { handAsk } from "../../core/storyboard/model.ts";
