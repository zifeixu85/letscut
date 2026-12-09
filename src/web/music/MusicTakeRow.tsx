import { AudioRow, stopAudio, toggleAudio, useAudioPreview } from "../components/MediaPreview.tsx";
import { I } from "../components/icons.tsx";
import "./music.css";

/**
 * One version of an AI music item, for the generation card and the inspector (src/web/generate): its waveform with
 * listen / stop, how long it is, its tempo, a warning when singing or talking was heard in it, and the actions the
 * card wires up — use it, listen to it under the edit (the voice still ducks it), fit it to the edit again.
 */

/** The preview id of a music version: its row and any play button for it elsewhere (the dock) share one player. */
export const musicTakeId = (assetId: string): string => `music-take:${assetId}`;

export interface MusicTakeRowProps {
  projectId: string;
  /** the version's asset in the project */
  assetId: string;
  /** media URL of the asset (the card already knows how to build it) */
  url: string;
  /** 「第 2 首」 */
  name: string;
  /** microseconds */
  duration?: number;
  bpm?: number;
  /** singing or talking was heard (null: this Mac could not check) */
  vocals?: boolean | null;
  /** this version is the one on the timeline */
  active?: boolean;
  onUse?: () => void;
  /** what 「用这首」 says on hover (default: swapping it in where the music is) */
  useTip?: string;
  /** 「用这首」 was clicked and the swap is on its way */
  using?: boolean;
  /** another action is on its way: 「用这首」 waits for it */
  disabled?: boolean;
  /** play this version under the edit from the playhead, without changing the project */
  onAudition?: () => void;
  onRefit?: () => void;
}

/** 1:04, 0:58 — songs side by side read alike (the row's own length column writes 58s under a minute) */
const songLength = (us: number): string => {
  const s = Math.round(us / 1e6);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export function MusicTakeRow({ projectId, assetId, url, name, duration, bpm, vocals, active, onUse, useTip, using, disabled, onAudition, onRefit }: MusicTakeRowProps) {
  const meta = [duration ? songLength(duration) : null, bpm ? `${Math.round(bpm)} BPM` : null, vocals === null ? "没检查人声" : null].filter(Boolean).join(" · ");
  return (
    <AudioRow
      id={musicTakeId(assetId)}
      url={url}
      name={name}
      peaks={{ kind: "asset", projectId, assetId }}
      className={`music-take ui-pick-row ${active ? "active" : ""}`}
      meta={meta || undefined}
      badge={active || vocals ? <>
        {active && <span className="music-take-on ui-pick-tag" title="正在用：时间线上放的是这一首">正在用</span>}
        {vocals && <span className="music-take-warn" title="有人声：这一首里听到了唱歌或说话，垫在口播下面会打架，建议用另一首或再抽一次">有人声</span>}
      </> : undefined}
      actions={<>
        {onAudition && (
          <button className="btn sm ghost" onClick={() => { stopAudio(); onAudition(); }} title="配在片子里听：从播放头开始，和口播一起播放，说话时音乐照样自动压低；不改工程">
            <I.play size={12} />配在片子里听
          </button>
        )}
        {onRefit && <button className="btn sm ghost" onClick={onRefit} title="重新对齐：片长变了以后，按小节重新收尾或循环，开始位置和音量不变">重新对齐</button>}
        {onUse && !active && (
          <button className="btn sm" disabled={disabled || using} onClick={onUse} title={useTip ?? "用这一首：原位换上，开始位置、音量、淡入淡出不变，长度按小节重新对齐；可以撤销"}>
            {using && <i className="spin" />}用这首
          </button>
        )}
      </>}
    />
  );
}

/** Listen / stop for one music version where its waveform has no room (a line in the dock); shares the row's player. */
export function MusicPlay({ assetId, url, name }: { assetId: string; url: string; name: string }) {
  const id = musicTakeId(assetId);
  const { playing, loading } = useAudioPreview(id);
  return (
    <button type="button" className={`audio-play music-play ${playing ? "on" : ""}`} aria-label={playing ? `停止试听「${name}」` : `试听「${name}」`} title={playing ? "停止试听" : `试听：${name}`} onClick={() => toggleAudio(id, url)}>
      {loading ? <i className="spin" /> : playing ? <I.stop size={11} /> : <I.play size={12} />}
    </button>
  );
}
