import { findingOf, type Finding } from "./model.ts";

/**
 * 成片文件: what only the finished file shows. Sound and picture of different length, clipped sound, and loudness
 * away from the reference video's (the general loudness range is the export's own QA, src/server/render.ts qaCheck,
 * so it is not said twice).
 */

/** sound and picture may differ by a frame or two of encoder padding */
const AV_SLACK = 0.1;
/** more than this is heard (or seen) at the end */
const AV_MUST = 0.5;
/** a reference's loudness is followed within this many LU */
const LOUDNESS_SLACK = 2;

export interface FileMeasure {
  /** seconds of the picture stream */
  video: number;
  /** seconds of the sound stream (none: no sound) */
  audio?: number;
  /** highest sample, dBFS */
  peak?: number;
  /** times the sound hit its highest level */
  peakCount?: number;
  /** EBU R128 integrated loudness and true peak */
  lufs?: number;
  truePeak?: number;
}

const s2 = (x: number) => x.toFixed(2);

export function fileFindings(m: FileMeasure, target: { lufs?: number; name?: string } = {}): Finding[] {
  const out: Finding[] = [];
  if (m.audio !== undefined) {
    const gap = m.video - m.audio;
    if (Math.abs(gap) > AV_SLACK) {
      out.push(...findingOf(Math.abs(gap) > AV_MUST ? "must" : "suggest", "av-length", "声音和画面不一样长", [{
        t: Math.min(m.video, m.audio),
        note: `画面 ${s2(m.video)} 秒，声音 ${s2(m.audio)} 秒，${gap > 0 ? `最后 ${s2(gap)} 秒没有声音` : `声音多出 ${s2(-gap)} 秒`}`,
      }], { how: gap > 0 ? "把配乐或环境声铺到片尾" : "把多出来的声音剪到和画面一样长", basis: "observed" }));
    }
  }
  const clipped = (m.peak !== undefined && m.peak >= -0.1 && (m.peakCount ?? 0) >= 3) || (m.truePeak !== undefined && m.truePeak > 0.5);
  if (clipped) {
    out.push(...findingOf("must", "clipping", "声音削波", [{
      t: 0,
      note: `声音顶到了最大值${m.peakCount ? ` ${m.peakCount} 次` : ""}${m.truePeak !== undefined ? `，真峰值 ${m.truePeak.toFixed(1)} dBTP` : ""}，会听到破音`,
    }], { how: "降低最响那段素材的音量，或给整片加限幅", basis: "observed" }));
  }
  // a reference far outside what platforms play (-20…-10) is not one to follow: the export's QA range holds then
  const aim = target.lufs;
  const sane = aim !== undefined && aim >= -20 && aim <= -10;
  if (sane && m.lufs !== undefined && Math.abs(m.lufs - aim) > LOUDNESS_SLACK) {
    out.push(...findingOf("suggest", "loudness", "响度和参考视频不一样", [{
      t: 0,
      note: `成片 ${m.lufs.toFixed(1)} LUFS，参考${target.name ? `「${target.name}」` : "视频"} ${aim.toFixed(1)} LUFS`,
    }], { how: m.lufs < aim ? "整体调响一点" : "整体调轻一点", basis: "observed" }));
  }
  return out;
}
