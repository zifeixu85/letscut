import type { BoardView } from "./api.ts";
import { DirCard } from "./DirCard.tsx";
import { ago } from "./ui.tsx";

/**
 * 换三个以后，之前的几批（旧的还能不能看到）：新的三个在上，下面一批一条折叠「之前的 3 个 · 10 分钟前」，
 * 新的在上。点开是同样的方向卡（已经出过的示意图照样显示），能选；选了那一批换回来、走同一条选方向的路。
 * 最多留最近 3 批，更早的丢掉，写一句丢了几批。
 */

export interface EarlierProps {
  b: BoardView;
  disabled: boolean;
  onChoose: (batch: number, index: number) => void;
}

export function Earlier({ b, disabled, onChoose }: EarlierProps) {
  if (!b.earlier.length && !b.earlierDropped) return null;
  return (
    <section className="sbv-earlier" aria-label="之前出过的方向">
      {b.earlier.map((batch, k) => (
        <details key={batch.at} className="sbv-fold sbv-batch" data-testid={`sbv-earlier-${k}`}>
          <summary>
            <b>之前的 {batch.directions.length} 个</b>
            <span className="when">{ago(batch.at)}</span>
            <span className="names">{batch.directions.map((d) => d.name).join(" / ")}</span>
          </summary>
          <div className="sbv-dirs small">
            {batch.directions.map((d, i) => (
              <DirCard key={`${d.name}-${i}`} pid={b.projectId} d={d} sample={batch.samples[String(i)]} script={batch.scripts[String(i)]} seconds={b.brief.seconds}
                sampling={false} aspectFixed={b.aspectFixed} disabled={disabled} onChoose={() => onChoose(k, i)} testId={`sbv-earlier-${k}-${i}`} />
            ))}
          </div>
        </details>
      ))}
      {b.earlierDropped > 0 && <p className="sbv-dropped">更早的 {b.earlierDropped} 批没留（只留最近 {b.earlier.length} 批）</p>}
    </section>
  );
}
