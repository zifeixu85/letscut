import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { versionProgress, type BoardVersion } from "../../core/storyboard/model.ts";
import { Modal } from "../components/Modal.tsx";
import { useLayer } from "../ui/layers.ts";
import type { BoardView } from "./api.ts";
import { faceOf } from "./face.ts";
import { ago, aspectOf, pad, secs, ShotFace } from "./ui.tsx";

/**
 * 之前的分镜（「切换到生成新的分镜，老的分镜应该还可以看吧？它还可以加载回来的嘛」）：名片那行小字后面
 * 一个「之前的分镜 · N 版」，点开是个小弹层，每版一行（什么时候、为什么收起来、哪个方向、几镜、做到哪），能「看看」
 * （那一版的镜头卡，动画做好的鼠标移上去就播）、能「换回这一版」（现在这一版也收进去，一步撤销）。
 */

export interface VersionsProps {
  b: BoardView;
  busy: boolean;
  onRestore: (k: number) => void;
}

/** 名片那行小字后面的入口和弹层 */
export function Versions({ b, busy, onRestore }: VersionsProps) {
  const [open, setOpen] = useState(false);
  const [look, setLook] = useState<number | null>(null);
  const box = useRef<HTMLSpanElement>(null);
  // Esc and a press outside close it (the app's layer stack); Esc used to do nothing here
  useLayer(open, () => setOpen(false), box, { outside: true });
  if (!b.versions.length) return null;
  const shown = look !== null ? b.versions[look] : undefined;
  return (
    <span className="pop-anchor sbv-versions" ref={box}>
      <button className="sbv-link" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="sbv-versions">之前的分镜 · {b.versions.length} 版</button>
      {open && (
        <div className="menu sbv-menu sbv-version-menu" role="dialog" aria-label="之前的分镜">
          {b.versions.map((v, k) => (
            <div key={v.id} className="sbv-version" data-testid={`sbv-version-${k}`}>
              <span className="what">
                <b>{v.chosenName ? `「${v.chosenName}」` : "分镜"}</b>
                <em>{ago(v.at)}{v.why ? ` · ${v.why}前` : ""} · {v.shots.length} 镜 · {versionProgress(v)}</em>
              </span>
              <button className="btn sm ghost" onClick={() => { setLook(k); setOpen(false); }}>看看</button>
              <button className="btn sm" disabled={busy} onClick={() => { setOpen(false); onRestore(k); }} title="现在这一版也收进来，不丢；一步撤销">换回这一版</button>
            </div>
          ))}
          {b.versionsDropped > 0 && <p className="sbv-dropped">更早的 {b.versionsDropped} 版没留（只留最近 {b.versions.length} 版，素材都还在项目里）</p>}
        </div>
      )}
      {/* on the page itself: the 分镜 view is a size container, which would hold a fixed dialog inside it */}
      {shown && createPortal(<VersionView b={b} v={shown} busy={busy} onClose={() => setLook(null)} onRestore={() => { onRestore(look!); setLook(null); }} />, document.body)}
    </span>
  );
}

/** 看看一版：那一版的镜头卡（示意图，做好的动画鼠标移上去就播），和旁白 */
function VersionView({ b, v, busy, onClose, onRestore }: { b: BoardView; v: BoardVersion; busy: boolean; onClose: () => void; onRestore: () => void }) {
  const aspect = aspectOf(v.ratio ?? b.brief.ratio);
  const board = { projectId: b.projectId, style: v.style };
  return (
    <Modal title={`之前的分镜${v.chosenName ? `：「${v.chosenName}」` : ""}`} width={920} onClose={onClose}
      footer={<><span className="muted">{ago(v.at)} · {v.shots.length} 镜 · {versionProgress(v)}</span><span className="spacer" /><button className="btn" onClick={onClose}>关闭</button><button className="btn primary" disabled={busy} onClick={onRestore}>换回这一版</button></>}>
      <div className={`sbv-grid in-modal ${aspect === "9 / 16" ? "tall" : ""}`} data-testid="sbv-version-view">
        {v.shots.map((s, i) => (
          <div key={s.id} className="sbv-card static">
            <ShotFace board={board} shot={s} aspect={aspect} face={faceOf({ running: false }, s)}>
              <span className="sbv-no">{pad(i + 1)}</span>
              <span className="sbv-dur">{secs(s.seconds)}</span>
            </ShotFace>
            <span className="body"><span className="vo">{s.narration}</span></span>
          </div>
        ))}
      </div>
    </Modal>
  );
}
