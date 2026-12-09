import { useEffect, useRef, useState } from "react";
import { isLanding, isTurn, type Shot } from "../../core/storyboard/model.ts";
import { SB, shotRef } from "../../core/storyboard/tasks.ts";
import { useLayer } from "../ui/layers.ts";
import { TaskLine } from "../ui/TaskLine.tsx";
import { useTask } from "../ui/useJobs.ts";
import { ContextMenu } from "../components/ContextMenu.tsx";
import { I } from "../components/icons.tsx";
import { mediaUrl } from "../lib/api.ts";
import { sbApi, type BoardView } from "./api.ts";
import { animatingShot, faceOf, stillReason } from "./face.ts";
import { aspectOf, errText, madeAsset, secs, ShotFace, toast } from "./ui.tsx";
import { aboutText } from "./wait.ts";

/**
 * 点开一镜：大图（动画做好了能播，没做好是示意图）、「先做这一镜的动画」、旁白（直接改，离开时存）、几个顺手的改法
 * （填进左边的对话，你再发）。画面说明、画面上的字、节拍和 AI 自查收在「更多」里。要怎么改这一镜，在左边对话里说。
 */

const QUICK = ["镜头再近一点", "换个机位", "画面再热闹一点", "字再大一点"];

export interface ShotDrawerProps {
  b: BoardView;
  shot: Shot;
  locked: boolean;
  onClose: () => void;
  onStep: (dir: -1 | 1) => void;
  onSay: (text: string) => void;
  reload: () => Promise<void>;
}

export function ShotDrawer({ b, shot, locked, onClose, onStep, onSay, reload }: ShotDrawerProps) {
  const n = b.shots.findIndex((s) => s.id === shot.id) + 1;
  // Esc closes it through the app's layer stack: a menu or dialog opened on top closes first
  const root = useRef<HTMLElement>(null);
  useLayer(true, onClose, root);
  const [narration, setNarration] = useState(shot.narration);
  const [lines, setLines] = useState(shot.lines.join("\n"));
  const [picture, setPicture] = useState(shot.picture);
  useEffect(() => { setNarration(shot.narration); setLines(shot.lines.join("\n")); setPicture(shot.picture); }, [shot.id, shot.narration, shot.lines, shot.picture]);

  const save = async (patch: Parameters<typeof sbApi.shot>[2]) => {
    try {
      await sbApi.shot(b.projectId, shot.id, patch);
      await reload();
      toast(b.film ? `第 ${n} 镜改好了：再出片时只重做这一镜` : `第 ${n} 镜改好了，示意图在后台重出`, "ok");
    } catch (e) {
      toast(errText(e), "error");
    }
  };
  const saveNarration = () => { if (narration.trim() !== shot.narration.trim()) void save({ narration: narration.trim() }); };
  const savePicture = () => { if (picture.trim() && picture.trim() !== shot.picture.trim()) void save({ picture: picture.trim() }); };
  const saveLines = () => {
    const next = lines.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 3);
    if (next.join("\n") !== shot.lines.join("\n")) void save({ lines: next });
  };

  const made = madeAsset(shot);
  const findings = (shot.clip.review?.findings ?? []).filter((f) => f.kind === "observed");
  const mark = isTurn(shot) ? "出意外" : isLanding(shot) ? "揭晓答案" : null;
  return (
    <aside ref={root} className="sbv-drawer" aria-label={`第 ${n} 镜`} data-testid="sbv-drawer">
      <header>
        <b>第 {n} 镜</b>{mark && <span className="sbv-mark">{mark}</span>}<span className="muted mono">{secs(shot.seconds)}</span>
        <span className="spacer" />
        <More b={b} shot={shot} n={n} locked={locked} reload={reload} />
        <button className="icon-btn" aria-label="上一镜" title="上一镜" disabled={n <= 1} onClick={() => onStep(-1)}>↑</button>
        <button className="icon-btn" aria-label="下一镜" title="下一镜" disabled={n >= b.shots.length} onClick={() => onStep(1)}>↓</button>
        <button className="icon-btn" aria-label="关闭" title="关闭（Esc）" onClick={onClose}><I.close size={14} /></button>
      </header>
      <div className="body">
        {made
          ? <video key={made} src={mediaUrl(b.projectId, made)} controls muted playsInline style={{ aspectRatio: aspectOf(b.brief.ratio) }} />
          : <ShotFace board={b} shot={shot} aspect={aspectOf(b.brief.ratio)} face={faceOf(b, shot)} />}
        <Animate b={b} shot={shot} n={n} locked={locked} reload={reload} />
        {shot.clip.status === "failed" && <p className="bad">动画没做成：{shot.clip.error ?? "原因不明"}。</p>}
        {!made && shot.frame.status === "failed" && <p className="muted">{stillReason(shot)}。做动画时会改掉。</p>}
        <label className="sbv-f">
          <span>旁白（也是字幕）</span>
          <textarea rows={3} maxLength={400} value={narration} disabled={locked} onChange={(e) => setNarration(e.target.value)} onBlur={saveNarration} />
        </label>
        <div className="sbv-quick">
          {QUICK.map((q) => <button key={q} className="chip" disabled={locked} onClick={() => onSay(`第 ${n} 镜：${q}`)}><I.sparkle size={11} />{q}</button>)}
        </div>
        <details className="sbv-fold">
          <summary>更多：画面说明、画面上的字、画面怎么动{findings.length ? `、AI 自查（${findings.length}）` : ""}</summary>
          <div className="more">
            <label className="sbv-f"><span>画面说明</span><textarea rows={4} maxLength={1000} value={picture} disabled={locked} onChange={(e) => setPicture(e.target.value)} onBlur={savePicture} /></label>
            <label className="sbv-f"><span>画面上的字（一行一句，最多 3 行）</span><textarea rows={2} value={lines} disabled={locked} onChange={(e) => setLines(e.target.value)} onBlur={saveLines} /></label>
            {shot.moves.length > 0 && <ol className="beats">{shot.moves.map((m, k) => <li key={k}>{m.action}{m.line ? `｜字：${m.line}` : ""}</li>)}</ol>}
            {findings.length > 0 && <ul className="beats">{findings.map((f, k) => <li key={k}>{f.at !== undefined ? `${f.at} 秒：` : ""}{f.what}</li>)}</ul>}
          </div>
        </details>
      </div>
      <footer>要改这一镜，在左边对话里说「第 {n} 镜……」<button className="btn sm ghost" onClick={() => onSay(`第 ${n} 镜：`)}>在对话里说</button></footer>
    </aside>
  );
}

/**
 * 「先做这一镜的动画」：只做这一镜，别的镜头不动；做的时候写第几轮、做了多久，按钮换成「停下这一镜」。
 * 生成成品时这一镜直接用。正在生成成品时不出现（那时它也在做）。
 */
function Animate({ b, shot, n, locked, reload }: { b: BoardView; shot: Shot; n: number; locked: boolean; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  // this shot's own animation, when the app was closed halfway through it: said so (it used to just go back), 重试 makes it
  const { task, retry } = useTask(b.projectId, SB.shot, shotRef(shot.id));
  if (b.running || b.filmJob) return null;
  const go = async (what: () => Promise<unknown>) => {
    setBusy(true);
    try { await what(); } catch (e) { toast(errText(e), "error"); } finally { setBusy(false); await reload(); }
  };
  // the picture above says the round and how long (said once, in one place); here only what can be done
  if (animatingShot(b, shot) || b.animating?.includes(shot.id)) {
    return (
      <div className="sbv-animate" data-testid="sbv-animate">
        <button className="btn sm" disabled={busy} onClick={() => void go(() => sbApi.stop(b.projectId, shot.id))} title="停下这一镜的动画，回到示意图">停下这一镜</button>
        <span className="muted">做好就换成动画，生成成品时直接用</span>
      </div>
    );
  }
  const done = shot.clip.status === "ok" && Boolean(shot.clip.assetId) && !shot.stale.includes("clip");
  if (task?.status === "interrupted" && !done) {
    return <div className="sbv-animate" data-testid="sbv-animate"><TaskLine task={task} bare onRetry={() => go(retry)} /></div>;
  }
  if (done) return null;
  const label = shot.clip.status === "failed" ? "再做这一镜的动画" : shot.clip.assetId ? "重做这一镜的动画" : "先做这一镜的动画";
  return (
    <div className="sbv-animate" data-testid="sbv-animate">
      <button className="btn primary" disabled={locked || busy} onClick={() => void go(() => sbApi.animate(b.projectId, shot.id))}>{label}</button>
      <span className="muted">{aboutText(b.expectShot.low)} · 只花 token · 别的镜头不动</span>
    </div>
  );
}

/**
 * 这一镜的 ⋯：「用更细的再做一次」（单做、重做默认低思考，对结果不满意时能换回默认思考从头做）。
 * 只在这一镜的动画是低思考做的、或没做成时有；在做的时候、生成成品时没有。不铺出来。
 */
function More({ b, shot, n, locked, reload }: { b: BoardView; shot: Shot; n: number; locked: boolean; reload: () => Promise<void> }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const busy = Boolean(b.running || b.filmJob || animatingShot(b, shot) || b.animating?.includes(shot.id));
  const can = shot.clip.status === "failed" || (shot.clip.status === "ok" && shot.clip.effort === "low");
  if (busy || !can) return null;
  const fine = async () => {
    try { await sbApi.animate(b.projectId, shot.id, { fine: true }); } catch (e) { toast(errText(e), "error"); } finally { await reload(); }
  };
  return (
    <>
      <button className="icon-btn" aria-label={`第 ${n} 镜的更多操作`} title="更多" data-testid="sbv-shot-more"
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.right - 240, y: r.bottom + 4 }); }}><I.more size={14} /></button>
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={[
          { label: "用更细的再做一次", hint: `默认思考，${aboutText(b.expectShot.fine)}，画面更满`, disabled: locked, onSelect: () => void fine() },
        ]} />
      )}
    </>
  );
}
