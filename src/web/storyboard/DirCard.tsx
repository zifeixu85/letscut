import type { CSSProperties } from "react";
import { vibeSeconds, type Direction, type DirectionSample, type Storyboard } from "../../core/storyboard/model.ts";
import { I } from "../components/icons.tsx";
import { mediaUrl } from "../lib/api.ts";
import { lookOf } from "./look.ts";
import { styleLook } from "./ui.tsx";
import { Spinner } from "../ui/StepBar.tsx";

/**
 * 一张方向卡（现在这三个，和换三个以后收起来的之前那几批，同一个样子）：上面第 1 镜的示意图，下面名字、一句话、
 * 画风那一行、长度和画幅、「用这个」。
 */

type Script = Storyboard["scripts"][string];

/** 这个方向大约多长：写好了分镜就按旁白的字数估（和选了以后分镜上估的一样），没写好按用户说的（没说就 60 秒） */
export function aboutSeconds(script: Script | undefined, said: number | undefined): number {
  if (!script?.length) return said ?? 60;
  return Math.round(script.reduce((t, s) => t + vibeSeconds(s.narration), 0) / 5) * 5;
}

export interface DirCardProps {
  pid: string;
  d: Direction;
  sample?: DirectionSample;
  script?: Script;
  /** 用户说的长度（秒） */
  seconds?: number;
  /** 这一批的示意图还在出 */
  sampling: boolean;
  /** 用户自己定的画幅：三个方向都是它，卡上不用再标 */
  aspectFixed?: string;
  recommended?: boolean;
  picked?: boolean;
  dim?: boolean;
  disabled: boolean;
  onChoose: () => void;
  testId?: string;
}

export function DirCard({ pid, d, sample, script, seconds, sampling, aspectFixed, recommended, picked, dim, disabled, onChoose, testId }: DirCardProps) {
  const look = lookOf(d);
  return (
    <article className={`sbv-dir ${recommended ? "rec" : ""} ${picked ? "picked" : ""} ${dim ? "dim" : ""}`} data-testid={testId}>
      <Opening pid={pid} d={d} sample={sample} sampling={sampling} />
      <div className="db">
        <h2>{d.name}{recommended && <span className="sbv-badge">AI 推荐</span>}</h2>
        <p>{d.oneLine}</p>
        {look && (
          <p className="sbv-look" data-testid="sbv-look">
            <span className="k">画风</span>
            {look.name && <b>{look.name}</b>}
            {look.text && <span className="t">{look.text}</span>}
            {look.colors && <span className="sw" aria-hidden="true">{look.colors.map((c, k) => <i key={k} style={{ background: c } as CSSProperties} />)}</span>}
          </p>
        )}
        <span className="meta" title="长度出片时按音乐的小节定准">约 {aboutSeconds(script, seconds)} 秒{aspectFixed ? "" : ` · ${d.aspect}`} · 只花 token</span>
        {picked
          ? <span className="sbv-dir-on"><Spinner />在写分镜</span>
          : <button className={`btn ${recommended ? "primary" : ""}`} disabled={disabled} onClick={onChoose}>用这个</button>}
      </div>
    </article>
  );
}

/**
 * 卡片上面那块：这个方向第 1 镜的示意图（按它自己的风格和画幅）。还在出时按它的颜色写方向名，下面一条光扫过；
 * 示意图有硬伤时写原因。11-11 以前的分镜这里是开头 4 秒的动画小样，照旧能播。
 */
function Opening({ pid, d, sample, sampling }: { pid: string; d: Direction; sample?: DirectionSample; sampling: boolean }) {
  if (sample?.assetId && !sample.still) return <OldOpening pid={pid} d={d} assetId={sample.assetId} seconds={sample.seconds} />;
  return (
    <div className="look" style={styleLook(d.style)}>
      {sample?.assetId
        ? <img src={mediaUrl(pid, sample.assetId)} alt={`「${d.name}」第 1 镜的示意图`} draggable={false} />
        : <span className="hint"><em>{d.name}</em></span>}
      {sample?.assetId && <span className="sbv-play wait">第 1 镜 · 示意图</span>}
      {sample && !sample.assetId && (
        <span className="sbv-wait failed" role="status"><span className="bar" aria-hidden="true"><i /></span><span className="say">示意图没放：{sample.reason ?? "页面出错，画不出来"}</span></span>
      )}
      {!sample && sampling && (
        <span className="sbv-wait working" role="status"><span className="bar" aria-hidden="true"><i /></span><span className="say">正在出示意图</span></span>
      )}
    </div>
  );
}

/** 11-11 以前的分镜：开头 4 秒的动画小样，鼠标移上去从头播 */
function OldOpening({ pid, d, assetId, seconds }: { pid: string; d: Direction; assetId: string; seconds: number }) {
  const play = (e: React.MouseEvent<HTMLElement>) => {
    const v = e.currentTarget.closest(".sbv-dir")?.querySelector("video");
    if (v) { v.currentTime = 0; void v.play().catch(() => {}); }
  };
  return (
    <div className="look" style={styleLook(d.style)} onMouseEnter={play}>
      <video src={mediaUrl(pid, assetId)} muted playsInline preload="auto" aria-label={`「${d.name}」的开头 ${Math.round(seconds)} 秒`} />
      <button className="sbv-play" onClick={play} title="从头播这个方向的开头"><I.play size={10} />开头 {Math.round(seconds)} 秒</button>
    </div>
  );
}
