import { barEnergy, musicGrid, type MusicGrid } from "../../core/motion/music.ts";
import { estimateSeconds, isLanding, vibeOf, type Shot, type Storyboard } from "../../core/storyboard/model.ts";
import { partEnergy, partIdsOf } from "../../core/storyboard/parts.ts";
import type { VibeShot } from "../../server/motion/film-ai.ts";
import { shotBars, VIBE_STEP } from "../../server/motion/film3.ts";
import type { Voiced } from "../../server/motion/voice.ts";

/**
 * 成片怎么排：每镜几小节、从第几秒开始，配乐每小节多满。示意图、单做一镜、生成成品都按它排，一镜的长度在哪儿都一样
 * （长度变了动画就要重做）。纯函数，有测试。
 */

export interface Planned { shot: Shot; vibe: VibeShot; voice: Voiced | null; bars: number; seconds: number; start: number }

/** 每镜几小节（半小节取整）、从第几秒开始；整片最后多一小节。长片段和段的接缝落在小节线上 */
export function planFilm(shots: readonly Shot[], voices: ReadonlyArray<Voiced | null>, music: NonNullable<Storyboard["music"]>): { planned: Planned[]; grid: MusicGrid; total: number } {
  const grid0 = musicGrid(music, 1);
  const partIds = partIdsOf(shots);
  let t = 0;
  let at = 0;
  const planned = shots.map((shot, i) => {
    const vibe = vibeOf(shot) as VibeShot;
    const voiceSeconds = voices[i]?.seconds ?? estimateSeconds(shot.narration);
    // half bars: a cut lands on beat 1 or 3 (whole bars read fine but dragged)
    const own = shotBars(vibe, voiceSeconds, grid0, VIBE_STEP);
    // a part's last shot (not the film's) runs on to the next whole bar: the next part starts on beat 1 with the music
    const seam = i < shots.length - 1 && partIds[i] !== undefined && partIds[i + 1] !== partIds[i];
    const bars = seam ? Math.ceil(at + own - 1e-6) - at : own;
    at += bars;
    const seconds = +(bars * grid0.bar).toFixed(3);
    const p: Planned = { shot, vibe, voice: voices[i] ?? null, bars, seconds, start: +t.toFixed(3) };
    t += seconds;
    return p;
  });
  const total = +(t + grid0.bar).toFixed(3);
  return { planned, grid: musicGrid(music, total), total };
}

/**
 * 配乐每小节多满（给 renderMusic）：按每一小节落在哪一镜取那一镜的强度。长片还是一段整片的音乐，按段起落
 * （partEnergy：每段开头低一点，落点最满）。
 */
export function filmEnergy(planned: readonly Planned[]): number[] {
  const ids = partIdsOf(planned.map((x) => x.shot));
  const shaped = partEnergy(planned.map((x, i) => ({ partId: ids[i], energy: x.vibe.energy, landing: isLanding(x.shot) })));
  return barEnergy(planned.map((x, i) => ({ bars: x.bars, energy: shaped[i]! })));
}
