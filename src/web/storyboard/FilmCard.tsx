import { useRef } from "react";
import { I } from "../components/icons.tsx";
import { startExport } from "../components/ExportPanel.tsx";
import { filmUrl, type BoardView } from "./api.ts";
import { aspectOf, secs } from "./ui.tsx";

/**
 * 成片做好了：成片能播，AI 自查收成一行（点开看量出来的数字和建议），只有要你看的事摆出来，
 * 下一步是「到时间线精修」。成片就是这个项目的时间线，导出和平常一样。
 * 换了转场、声音以后那次导出没导出好（应用关了、没导出成、停下了）：说清放的还是换之前那一份，主按钮是「重试」。
 */

export function FilmCard({ b, stale, busy, onTimeline, onFilm, onReexport, onSay }: { b: BoardView; stale: boolean; busy: boolean; onTimeline: () => void; onFilm: () => void; onReexport: () => void; onSay: (text: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const film = b.film!;
  const c = film.checkup;
  const file = b.compose.exported;
  const hook = film.hook;
  const notes = [...(c?.suggest ?? []), ...(c?.numbers ?? []), ...(hook ? [`开头 3 秒：没看过的人以为在讲「${hook.guess}」，想看 ${hook.stay}/10`] : [])];
  const must = [...(c?.must ?? []), ...(hook && !hook.ok && hook.problem ? [`开头不够抓人：${hook.problem}`] : [])];
  // an earlier version came back with its film: the film plays, the timeline still holds the clips placed before
  const elsewhere = b.compose.at !== film.at;
  const redo = stale || elsewhere;
  // the export after 换转场 / 换声音 did not finish: what plays is from before the change (making the film again, or a
  // film that did not come out, exports it anyway and says so itself)
  const behind = redo || b.filmError ? undefined : b.unexported;
  return (
    <section className="sbv-film" aria-label="成片" data-testid="sbv-film">
      <div className="v" style={{ aspectRatio: aspectOf(b.brief.ratio) }}>
        {file ? <video ref={video} key={file.at} src={filmUrl(b.projectId, file.at)} controls playsInline data-testid="sbv-film-video" /> : <span className="muted">成片还没导出</span>}
      </div>
      <div className="info">
        <h2>{stale ? "改过分镜，成片要重新生成" : elsewhere ? "这一版的成片" : behind ? `换了${behind.what}，成片还没重新导出` : "成片做好了"}<small>{secs(film.seconds)} · 音效 {film.sfx} 个</small></h2>
        {notes.length > 0 && (
          <details className="sbv-fold">
            <summary><I.check size={12} />AI 自查过了{c?.ok && !must.length ? "，没有必须改的" : ""}</summary>
            <ul>{notes.map((m, i) => <li key={i}>{m}</li>)}</ul>
          </details>
        )}
        {must.map((m, i) => (
          <div key={i} className="look-at"><span className="sbv-badge warn">要你看</span><span>{m}</span><button className="btn sm ghost" onClick={() => onSay(`成片里这处要改：${m}`)}>让 AI 改</button></div>
        ))}
        {stale && <p className="muted">没改的镜头直接用上次做的，只重做改了的。</p>}
        {behind && <p data-testid="sbv-film-unexported">{behind.text}。<span className="muted">下面放的还是换{behind.what}之前导出的那一份，时间线上已经是新的{behind.what}。</span></p>}
        {elsewhere && !stale && <p className="muted" data-testid="sbv-film-elsewhere">时间线上放的还是换回前那一版。点「重新生成成品」把这一版放上时间线，做好的动画不重做。</p>}
        <div className="row">
          {redo
            ? <button className="btn primary" disabled={busy} onClick={onFilm} data-testid="sbv-refilm">重新生成成品</button>
            : behind
              ? <><button className="btn primary" disabled={busy} onClick={onReexport} data-testid="sbv-reexport">重试</button><button className="btn" onClick={onTimeline} data-testid="sbv-to-timeline">到时间线精修</button></>
              : <button className="btn primary" onClick={onTimeline} data-testid="sbv-to-timeline">到时间线精修</button>}
          <button className="btn" onClick={() => void startExport(b.projectId, "final")}><I.download size={14} />导出</button>
          {file && <button className="btn ghost" onClick={() => { const v = video.current; if (v) { v.currentTime = 0; void v.play(); } }}><I.play size={12} />播放</button>}
        </div>
      </div>
    </section>
  );
}
