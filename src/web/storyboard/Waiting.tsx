import type { CSSProperties } from "react";
import { Spinner } from "../ui/StepBar.tsx";

/**
 * 说完一句话、方向还没出来的那一屏（「这太空了」；设计稿⑥）：最上面是他说的话，一行状态写在做什么、
 * 大约多久；三张卡是方向卡的骨架（图的位置、名字、简介、按钮），一道光扫过，和「正在出示意图」同一个动效。
 * AI 怎么想的不铺出来；比平时久很多时才多说一句，给「重新想」。
 */

export interface WaitingProps {
  /** 他说的那句话 */
  said?: string;
  /** waitLine 给的那一行 */
  line: { text: string; late: boolean };
  /** 久了时给「重新想」；没有就不给 */
  onRetry?: () => void;
  busy?: boolean;
}

export function Waiting({ said, line, onRetry, busy }: WaitingProps) {
  return (
    <section className="sbv-pad sbv-waiting" aria-busy="true" aria-label="方向（AI 在想）" data-testid="sbv-waiting">
      <div className="sbv-head">
        <div>
          {said && <><p className="said-label">你的想法</p><h1>{said}</h1></>}
          <p className="sbv-now" role="status" data-testid="sbv-wait-line">
            <Spinner />{line.text}
            {line.late && onRetry && <button className="btn sm" disabled={busy} onClick={onRetry} title="停下这次，重新出 3 个方向">重新想</button>}
          </p>
        </div>
      </div>
      <div className="sbv-dirs">
        {[0, 1, 2].map((i) => <GhostCard key={i} i={i} />)}
      </div>
    </section>
  );
}

/** 一张方向卡的骨架：和真卡同样的位置，出来时原地换上 */
function GhostCard({ i }: { i: number }) {
  return (
    <div className="sbv-dir ghost" aria-hidden="true" style={{ "--i": i } as CSSProperties}>
      <div className="look"><span className="sbv-ghost-bar"><i /></span></div>
      <div className="db">
        <span className="ph name" />
        <span className="ph line1" />
        <span className="ph line2" />
        <span className="ph meta" />
        <span className="ph btn" />
      </div>
    </div>
  );
}
