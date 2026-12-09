import { US, sourceToTimeline, type Project, type Word } from "../model.ts";
import type { SpokenLine } from "./align.ts";

/**
 * 时间线上听得到的讲话，切成短句、用时间线时间（秒）。剪掉的话不在里面，所以翻页点按剪好的声音算：
 * 先剪声音、再录画面，画面和声音不会错位。
 * 只取人声轨和视频轨上、没静音的片段；同一段素材放了几次就算几次。
 */

/** 句子最长几秒：本机识别常常不带标点，不切的话一句能有几分钟，翻页点就定不准 */
const MAX_LINE_SECONDS = 6;
/** 停顿超过它就断句（秒） */
const GAP_SECONDS = 0.35;
const LINE_END = /[。！？!?；;…]$/;

/** 字词切成短句：句末标点、停顿、或者太长都断 */
interface Line { start: number; end: number; text: string }

export function shortLines(words: readonly Word[]): Line[] {
  const out: Line[] = [];
  let cur: Line | undefined;
  for (const w of words) {
    const open: Line | undefined = cur && w.start - cur.end <= GAP_SECONDS * US && w.end - cur.start <= MAX_LINE_SECONDS * US ? cur : undefined;
    if (cur && !open) out.push(cur);
    const next: Line = open ? { start: open.start, end: w.end, text: open.text + w.text } : { start: w.start, end: w.end, text: w.text };
    if (LINE_END.test(w.text)) { out.push(next); cur = undefined; } else cur = next;
  }
  if (cur) out.push(cur);
  return out;
}

export function spokenOnTimeline(p: Project, o: { assetIds?: readonly string[] } = {}): SpokenLine[] {
  const out: SpokenLine[] = [];
  for (const track of p.tracks) {
    if (track.kind !== "voice" && track.kind !== "video") continue;
    if (track.muted) continue;
    for (const clip of track.clips) {
      if (!clip.assetId || clip.volume === 0) continue;
      if (o.assetIds && !o.assetIds.includes(clip.assetId)) continue;
      const asset = p.assets.find((a) => a.id === clip.assetId);
      if (!asset?.words?.length) continue;
      for (const s of shortLines(asset.words)) {
        const t0 = sourceToTimeline(clip, s.start);
        const t1 = sourceToTimeline(clip, s.end);
        if (t0 === null || t1 === null) continue;
        out.push({ start: t0 / US, end: t1 / US, text: s.text });
      }
    }
  }
  return out.sort((a, b) => a.start - b.start);
}
